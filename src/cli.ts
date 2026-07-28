#!/usr/bin/env node
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Command, Option } from 'commander';
import { loadConfig, loadSelectors } from './config.js';
import { createLogger, createLogRelay, type Logger } from './logger.js';
import { openPersistentBrowser } from './browser/browser-manager.js';
import {
  clearExportMark,
  flashCapturedMessages,
  markExportTarget,
  openExportMonitor,
  openPersistentPrompt,
} from './browser/overlay.js';
import { initialMonitorState, RunProgress } from './export/run-progress.js';
import { requireAuthenticatedApp, waitForManualLogin } from './browser/session-manager.js';
import { calibrate } from './calibration/calibrator.js';
import { classifyChannel, readVisibleChannelEvidence } from './calibration/channel-detector.js';
import { requireLocator, validateCriticalSelectors } from './calibration/selector-validator.js';
import {
  errorRecordSchema,
  type DiscoveredConversation,
  type ExportOptions,
  type RawConversation,
  type RunSummary,
} from './types.js';
import { CheckpointStore } from './storage/checkpoint-store.js';
import { RawStore } from './storage/raw-store.js';
import { discoverConversations, openDiscoveredConversation } from './scraper/conversation-list.js';
import { clearConversationRowTarget } from './scraper/dom-extract.js';
import {
  detectOpenConversationChannel,
  refreshConversationSummary,
  scrapeOpenConversation,
} from './scraper/conversation-scraper.js';
import {
  buildRunSummary,
  recordsForCheckpoint,
  validateRecords,
} from './scraper/completeness-checker.js';
import { exportAll } from './export/export-all.js';
import { atomicWriteJson, ensureDirectory, safeIdentifierFilename } from './utils/files.js';
import { nowIso } from './utils/time.js';
import { retry } from './utils/retry.js';
import {
  exportFailureCode,
  isBrowserClosedError,
  shouldRetryBrowserOperation,
} from './utils/playwright-errors.js';

const EXPORT_FLUSH_INTERVAL_MS = 90_000;
const DISCOVERY_CHECKPOINT_INTERVAL_MS = 2_000;
const DISCOVERY_CHECKPOINT_GROWTH = 100;

const MAX_CONCURRENCY = 6;

async function wait(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

const program = new Command();
program
  .name('intertel-exporter')
  .description('Read-only local exporter for conversations in Intertel Conversa')
  .version('1.0.0');

program
  .command('login')
  .description('Open Chromium for a manual login and store the local browser profile')
  .action(async () => {
    const config = loadConfig();
    const logger = createLogger(config);
    const browser = await openPersistentBrowser(config, logger, true);
    try {
      await waitForManualLogin(browser.page, config, logger);
    } finally {
      await browser.close();
    }
  });

program
  .command('calibrate')
  .description('Interactively capture and validate Intertel selectors')
  .action(async () => {
    const config = loadConfig();
    const logger = createLogger(config);
    const browser = await openPersistentBrowser(config, logger, true);
    try {
      await requireAuthenticatedApp(browser.page, config, true);
      await calibrate(browser.page, config, logger);
    } finally {
      await browser.close();
    }
  });

function addExportOptions(command: Command): Command {
  return command
    .addOption(new Option('--headed', 'show Chromium').conflicts('headless'))
    .addOption(new Option('--headless', 'hide Chromium').conflicts('headed'))
    .option('--limit <number>', 'maximum conversations to process', (value) => Number(value))
    .option(
      '--concurrency <number>',
      'conversations to scrape at the same time, each in its own tab',
      (value) => Number(value),
    )
    .option('--resume', 'resume the existing checkpoint', false)
    .addOption(
      new Option('--force', 'repeat completed conversations')
        .conflicts('retryFailed')
        .implies({ resume: true }),
    )
    .addOption(
      new Option('--retry-failed', 'only retry previously failed/partial conversations')
        .conflicts('force')
        .implies({ resume: true }),
    )
    .option('--download-attachments', 'download attachments to the output directory', false)
    .option('--max-list-scrolls <number>', 'conversation-list guard', (value) => Number(value))
    .option('--max-message-scrolls <number>', 'per-conversation history guard', (value) =>
      Number(value),
    )
    .option(
      '--delay-between-conversations <milliseconds>',
      'delay between conversations',
      (value) => Number(value),
    )
    .option('--output-directory <path>', 'output directory');
}

function normalizeExportOptions(raw: Record<string, unknown>): ExportOptions {
  const config = loadConfig();
  const numeric = (value: unknown, fallback: number, label: string) => {
    const result = value === undefined ? fallback : Number(value);
    if (!Number.isInteger(result) || result <= 0) {
      throw new Error(`${label} must be a positive integer.`);
    }
    return result;
  };
  const limit = raw.limit === undefined ? undefined : numeric(raw.limit, 1, '--limit');
  const concurrency = numeric(raw.concurrency, config.EXPORT_CONCURRENCY, '--concurrency');
  if (concurrency > MAX_CONCURRENCY) {
    throw new Error(`--concurrency must be ${MAX_CONCURRENCY} or fewer.`);
  }
  return {
    headed: raw.headed === true ? true : raw.headless === true ? false : !config.BROWSER_HEADLESS,
    concurrency,
    ...(limit === undefined ? {} : { limit }),
    resume: raw.resume === true,
    force: raw.force === true,
    retryFailed: raw.retryFailed === true,
    downloadAttachments: raw.downloadAttachments === true,
    maxListScrolls: numeric(raw.maxListScrolls, config.MAX_LIST_SCROLLS, '--max-list-scrolls'),
    maxMessageScrolls: numeric(
      raw.maxMessageScrolls,
      config.MAX_MESSAGE_SCROLLS,
      '--max-message-scrolls',
    ),
    delayBetweenConversations: numeric(
      raw.delayBetweenConversations,
      config.DELAY_BETWEEN_CONVERSATIONS_MS,
      '--delay-between-conversations',
    ),
    outputDirectory: path.resolve(String(raw.outputDirectory ?? config.defaultOutputDirectory)),
  };
}

function partialRaw(
  discovery: DiscoveredConversation,
  channel: string,
  messages: RawConversation['messages'],
): RawConversation {
  return refreshConversationSummary({
    conversation: {
      conversation_id: discovery.id,
      channel,
      contact_id: discovery.stableAttributes['data-contact-id'] ?? null,
      contact_name: discovery.contactName,
      status: null,
      assigned_agent: null,
      team: null,
      labels: [],
      created_at: null,
      last_activity_at: null,
      first_message_at: null,
      last_message_at: null,
      message_count: 0,
      conversation_chat: '',
      is_complete: false,
      completeness_notes: ['Scrape was in progress when this snapshot was written.'],
      scraped_at: nowIso(),
    },
    messages: messages.map((message) => ({ ...message, scrape_status: 'partial' })),
  });
}

async function ensureConversationViewIsReady(
  page: import('playwright').Page,
  selectors: Awaited<ReturnType<typeof loadSelectors>>,
  headed: boolean,
  logger: Logger,
): Promise<Record<string, number>> {
  try {
    return await validateCriticalSelectors(page, selectors);
  } catch (initialError) {
    if (!headed) {
      throw new Error(
        `The calibrated conversation view is not visible in headless mode. Run a headed export first and leave the browser in the desired section. Cause: ${
          initialError instanceof Error ? initialError.message : 'selector validation failed'
        }`,
      );
    }

    logger.warn(
      'The calibrated conversation regions are not visible yet. Browser navigation is required before export.',
    );
    const panel = await openPersistentPrompt<'continue'>(page, {
      badge: 'ACTION NEEDED',
      badgeTone: 'optional',
      title: 'Open the conversation inbox',
      note: '1. Navigate to the desired conversation section.\n2. Open one conversation so its messages are visible.\n3. Click Re-check and start export below.',
      status: 'The calibrated conversation regions are not visible on this screen yet.',
      buttons: [{ label: 'Re-check and start export', action: 'continue', kind: 'primary' }],
    });
    try {
      await panel.action;
    } finally {
      await panel.dismiss();
    }

    try {
      return await validateCriticalSelectors(page, selectors);
    } catch (error) {
      throw new Error(
        `The calibrated selectors still do not match after navigation. Run "npm run calibrate" again while the conversation list and an open conversation are visible. Cause: ${
          error instanceof Error ? error.message : 'selector validation failed'
        }`,
      );
    }
  }
}

async function openWorkerTabs(
  context: import('playwright').BrowserContext,
  primary: import('playwright').Page,
  wanted: number,
  selectors: Awaited<ReturnType<typeof loadSelectors>>,
  config: ReturnType<typeof loadConfig>,
  logger: Logger,
): Promise<import('playwright').Page[]> {
  const pages = [primary];
  if (wanted <= 1) return pages;
  const url = primary.url();
  for (let index = 1; index < wanted; index += 1) {
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(config.DELAY_AFTER_NAVIGATION_MS);
      await requireLocator(page, selectors.conversationList, 'conversation list');
      await requireLocator(page, selectors.conversationCard, 'conversation cards');
      pages.push(page);
    } catch (error) {
      await page.close().catch(() => undefined);
      logger.warn(
        { tab: index + 1, reason: error instanceof Error ? error.message : 'unknown' },
        'A parallel tab could not reach the calibrated inbox; continuing with fewer tabs',
      );
      break;
    }
  }
  return pages;
}

async function saveFailure(
  conversationId: string | null,
  stage: string,
  status: 'failed' | 'partial',
  code: string,
  logger: Logger,
  checkpoint: CheckpointStore,
  config: ReturnType<typeof loadConfig>,
  page?: import('playwright').Page,
): Promise<void> {
  let screenshot: string | null = null;
  if (page && conversationId) {
    await ensureDirectory(path.join(config.screenshotDirectory, 'errors'));
    screenshot = path.join(
      config.screenshotDirectory,
      'errors',
      `${safeIdentifierFilename(conversationId)}-${Date.now()}.png`,
    );
    await page.screenshot({ path: screenshot, fullPage: false }).catch(() => {
      screenshot = null;
    });
  }
  const record = errorRecordSchema.parse({
    conversation_id: conversationId,
    stage,
    status,
    code,
    message:
      'The operation failed after controlled retries; customer message content was not logged.',
    occurred_at: nowIso(),
    screenshot,
  });
  await checkpoint.addError(record);
  await ensureDirectory(config.errorDirectory);
  await atomicWriteJson(
    path.join(config.errorDirectory, `${Date.now()}-${randomUUID()}.json`),
    record,
  );
  logger.warn({ conversationId, stage, status, code }, record.message);
}

async function runExport(options: ExportOptions): Promise<void> {
  const config = loadConfig();
  const relay = options.headed ? createLogRelay() : null;
  const logger = createLogger(config, relay?.stream);
  const progress = new RunProgress();
  relay?.listen((entry) => progress.log(entry));
  const selectors = await loadSelectors(config);
  const checkpoint = await CheckpointStore.open(config, options.resume);
  const startedAt = checkpoint.snapshot().startedAt;
  const rawStore = new RawStore(config);
  const browser = await openPersistentBrowser(config, logger, options.headed);
  let detectedChannel = 'unknown';
  let lastFlushedAt = Date.now();
  let flushInFlight: Promise<RunSummary> | null = null;

  const writeCurrentExports = async (): Promise<RunSummary> => {
    if (flushInFlight) return flushInFlight;
    flushInFlight = writeExportsNow().finally(() => {
      flushInFlight = null;
    });
    return flushInFlight;
  };

  const writeExportsNow = async (): Promise<RunSummary> => {
    lastFlushedAt = Date.now();
    const records = await rawStore.loadRawAll();
    const summary = buildRunSummary(checkpoint.snapshot(), records, startedAt, detectedChannel);
    const written = await exportAll(
      options.outputDirectory,
      rawStore,
      checkpoint.snapshot(),
      summary,
      records,
    );
    await progress.wroteWorkbook(
      written.length,
      written.reduce((total, record) => total + record.messages.length, 0),
    );
    return summary;
  };

  try {
    await requireAuthenticatedApp(browser.page, config, options.headed);
    const selectorCounts = await ensureConversationViewIsReady(
      browser.page,
      selectors,
      options.headed,
      logger,
    );
    logger.info({ selectorCounts }, 'Calibrated selectors validated');
    await requireLocator(browser.page, selectors.currentChannel, 'current channel');
    const sectionEvidence = await readVisibleChannelEvidence(
      browser.page,
      selectors.currentChannel,
    );
    detectedChannel = classifyChannel(...sectionEvidence);
    if (detectedChannel === 'unknown') {
      logger.warn(
        { matches: selectorCounts.currentChannel ?? 0 },
        'The calibrated channel element does not identify a known channel; the export is recorded as unknown',
      );
    }

    if (options.headed) {
      progress.attach(await openExportMonitor(browser.page, initialMonitorState()));
    }

    const discoveredById = new Map(
      checkpoint.snapshot().discovered.map((conversation) => [conversation.id, conversation]),
    );
    const mergeDiscovery = (conversations: DiscoveredConversation[]) => {
      for (const conversation of conversations) {
        discoveredById.set(conversation.id, conversation);
      }
      return [...discoveredById.values()];
    };
    let lastDiscoveryCheckpointAt = 0;
    let lastDiscoveryCheckpointSize = -1;

    // Re-read the live list on resume without losing conversations preserved by
    // the checkpoint if the inbox changes while an export is interrupted.
    const result = await discoverConversations(
      browser.page,
      selectors,
      config,
      logger,
      options.maxListScrolls,
      async (cycle) => {
        const replaceScope = cycle.stableEndReached;
        const conversations = replaceScope
          ? cycle.conversations
          : mergeDiscovery(cycle.conversations);
        await progress.discovering(
          conversations.length,
          cycle.reportedTotalIsAuthoritative ? cycle.reportedTotal : null,
        );
        const now = Date.now();
        const terminalCycle = cycle.stableEndReached || cycle.maximumReached;
        const shouldCheckpoint =
          terminalCycle ||
          lastDiscoveryCheckpointSize < 0 ||
          conversations.length - lastDiscoveryCheckpointSize >= DISCOVERY_CHECKPOINT_GROWTH ||
          now - lastDiscoveryCheckpointAt >= DISCOVERY_CHECKPOINT_INTERVAL_MS;
        if (shouldCheckpoint) {
          await checkpoint.setDiscovery(
            conversations,
            cycle.stableEndReached,
            cycle.maximumReached,
            replaceScope,
          );
          lastDiscoveryCheckpointAt = now;
          lastDiscoveryCheckpointSize = conversations.length;
        }
      },
    );
    const discovery = result.stableEndReached
      ? result.conversations
      : mergeDiscovery(result.conversations);

    const snapshot = checkpoint.snapshot();
    let selected = discovery;
    if (options.retryFailed) {
      const retryIds = new Set([...snapshot.failed, ...snapshot.partial]);
      selected = selected.filter(({ id }) => retryIds.has(id));
    } else if (!options.force) {
      const terminal = new Set([...snapshot.completed]);
      selected = selected.filter(({ id }) => !terminal.has(id));
    }
    if (options.limit !== undefined) selected = selected.slice(0, options.limit);
    await progress.planned(selected.length);

    const workerPages = await openWorkerTabs(
      browser.context,
      browser.page,
      Math.min(options.concurrency, selected.length),
      selectors,
      config,
      logger,
    );
    if (workerPages.length > 1) {
      logger.info({ tabs: workerPages.length }, 'Scraping conversations in parallel tabs');
      await progress.parallel(workerPages.length);
    }

    let cursor = 0;
    const takeNext = (): number => (cursor < selected.length ? cursor++ : -1);

    const runWorker = async (page: import('playwright').Page): Promise<void> => {
      const narrates = page === browser.page;
      for (let index = takeNext(); index !== -1; index = takeNext()) {
        const conversation = selected[index]!;
        logger.info(
          { conversationId: conversation.id, index: index + 1, total: selected.length },
          'Processing conversation',
        );
        if (narrates) {
          await progress.startConversation(
            index,
            conversation.contactName ?? 'Unnamed conversation',
            conversation.id,
          );
        }
        try {
          await retry(
            async () =>
              openDiscoveredConversation(
                page,
                conversation,
                selectors,
                config,
                options.maxListScrolls,
                logger,
              ),
            {
              attempts: 2,
              shouldRetry: shouldRetryBrowserOperation,
              onRetry: async (_error, attempt, delayMs) => {
                logger.warn(
                  { conversationId: conversation.id, attempt, delayMs },
                  'Retrying conversation navigation',
                );
              },
            },
          );
          if (narrates && options.headed) {
            await markExportTarget(
              page,
              conversation,
              selectors,
              `EXPORTING ${index + 1}/${selected.length} · ${conversation.contactName ?? conversation.id}`,
            );
          }
          const channel = await detectOpenConversationChannel(page, conversation, selectors);
          const { raw, duplicatesRemoved } = await retry(
            async () =>
              scrapeOpenConversation(
                page,
                conversation,
                channel,
                selectors,
                config,
                logger,
                options.maxMessageScrolls,
                options.downloadAttachments,
                options.outputDirectory,
                async (messages) => rawStore.save(partialRaw(conversation, channel, messages)),
                options.headed
                  ? (messages) => {
                      if (narrates) void progress.capturing(messages);
                      void flashCapturedMessages(page, selectors);
                    }
                  : undefined,
              ),
            {
              attempts: 2,
              shouldRetry: shouldRetryBrowserOperation,
              onRetry: async (_error, attempt, delayMs) => {
                logger.warn(
                  { conversationId: conversation.id, attempt, delayMs },
                  'Retrying conversation scrape',
                );
              },
            },
          );
          await rawStore.save(raw);
          await checkpoint.setDuplicateMessagesRemoved(conversation.id, duplicatesRemoved);
          await checkpoint.mark(
            conversation.id,
            raw.conversation.is_complete ? 'completed' : 'partial',
          );
          if (!raw.conversation.is_complete) {
            const attachmentFailureNote = 'attachment(s) could not be downloaded';
            const attachmentFailure = raw.conversation.completeness_notes.some((note) =>
              note.includes(attachmentFailureNote),
            );
            const messageHistoryFailure = raw.conversation.completeness_notes.some(
              (note) => !note.includes(attachmentFailureNote),
            );
            await saveFailure(
              conversation.id,
              attachmentFailure && messageHistoryFailure
                ? 'conversation'
                : attachmentFailure
                  ? 'attachments'
                  : 'message-history',
              'partial',
              attachmentFailure && messageHistoryFailure
                ? 'MESSAGE_HISTORY_AND_ATTACHMENT_INCOMPLETE'
                : attachmentFailure
                  ? 'ATTACHMENT_DOWNLOAD_INCOMPLETE'
                  : 'MESSAGE_HISTORY_INCOMPLETE',
              logger,
              checkpoint,
              config,
              page,
            );
          }
          await progress.finishConversation(
            raw.conversation.is_complete ? 'completed' : 'partial',
            raw.messages.length,
          );
          if (Date.now() - lastFlushedAt >= EXPORT_FLUSH_INTERVAL_MS) await writeCurrentExports();
        } catch (error) {
          const browserClosed = page.isClosed() || isBrowserClosedError(error);
          const failureCode = browserClosed ? 'BROWSER_CLOSED' : exportFailureCode(error);
          await saveFailure(
            conversation.id,
            'conversation',
            'failed',
            failureCode,
            logger,
            checkpoint,
            config,
            page.isClosed() ? undefined : page,
          );
          await checkpoint.mark(conversation.id, 'failed');
          await progress.finishConversation('failed', 0);
          if (browserClosed || Date.now() - lastFlushedAt >= EXPORT_FLUSH_INTERVAL_MS) {
            await writeCurrentExports();
          }
          if (browserClosed) {
            await progress.failed('The Intertel browser was closed during the run.');
            throw new Error(
              'The Intertel browser was closed while the export was running. Progress was saved; keep the browser open and run "npm run export" to resume.',
            );
          }
        } finally {
          if (cursor < selected.length && !page.isClosed()) {
            await wait(options.delayBetweenConversations);
          }
        }
      }
    };

    const results = await Promise.allSettled(workerPages.map((page) => runWorker(page)));
    for (const page of workerPages.slice(1)) await page.close().catch(() => undefined);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure && failure.status === 'rejected') throw failure.reason;

    if (options.headed && !browser.page.isClosed()) {
      await clearExportMark(browser.page);
      await clearConversationRowTarget(browser.page);
    }
    const summary = await writeCurrentExports();
    await progress.finished(summary.completeness_status);
    logger.info(
      {
        outputDirectory: options.outputDirectory,
        completenessStatus: summary.completeness_status,
        discovered: summary.conversations_discovered,
        completed: summary.conversations_completed,
        partial: summary.conversations_partial,
        failed: summary.conversations_failed,
        messages: summary.messages_exported,
      },
      summary.completeness_status === 'complete'
        ? 'Export completed and passed completeness checks'
        : 'Export files were generated but completeness checks report an incomplete export',
    );
    if (options.headed && !browser.page.isClosed()) await wait(2_500);
  } catch (error) {
    await progress.failed(error instanceof Error ? error.message : 'The export stopped early.');
    if (options.headed && !browser.page.isClosed()) await wait(1_500);
    throw error;
  } finally {
    await browser.close();
  }
}

addExportOptions(
  program.command('export').description('Discover, scrape, and export conversations'),
).action(async (raw) => runExport(normalizeExportOptions(raw)));

program
  .command('validate')
  .description('Validate checkpoints, records, and completeness')
  .option('--output-directory <path>', 'output directory')
  .action(async (options) => {
    const config = loadConfig();
    const logger = createLogger(config);
    const checkpoint = await CheckpointStore.open(config, true);
    const store = new RawStore(config);
    const records = await store.loadRawAll();
    const currentRecords = recordsForCheckpoint(checkpoint.snapshot(), records);
    const channels = new Set(currentRecords.map(({ conversation }) => conversation.channel));
    const issues = validateRecords(records, checkpoint.snapshot());
    const summary = buildRunSummary(
      checkpoint.snapshot(),
      records,
      checkpoint.snapshot().startedAt,
      channels.size === 1 ? [...channels][0]! : channels.size > 1 ? 'mixed' : 'unknown',
    );
    const output = path.resolve(String(options.outputDirectory ?? config.defaultOutputDirectory));
    await exportAll(output, store, checkpoint.snapshot(), summary, records);
    if (issues.length) {
      logger.warn({ issueCount: issues.length, issues }, 'Validation found an incomplete export');
      process.exitCode = 2;
    } else {
      logger.info({ conversations: currentRecords.length }, 'Validation passed');
    }
  });

await program.parseAsync(process.argv);
