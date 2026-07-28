import type { Locator, Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { DiscoveredConversation, SelectorConfig } from '../types.js';
import { firstWorkingLocator, requireLocator } from '../calibration/selector-validator.js';
import {
  extractConversationCards,
  findConversationRow,
  ROW_TARGET_SELECTOR,
  type ConversationRowMatch,
} from './dom-extract.js';
import { fallbackConversationId, sha256 } from '../utils/hash.js';
import { nowIso } from '../utils/time.js';
import {
  pauseForTemporaryApplicationError,
  scrollDown,
  scrollMetrics,
  scrollTo,
  waitForContentChange,
  waitForDomStability,
  waitForScrollHeightChange,
  type ScrollMetrics,
} from './scroll-controller.js';

async function visibleCards(
  page: Page,
  selectors: SelectorConfig,
): Promise<{
  conversations: DiscoveredConversation[];
  reportedTotal: number | null;
  reportedTotalIsAuthoritative: boolean;
  likelyVirtualized: boolean;
}> {
  const {
    selector,
    cards,
    reportedTotal,
    reportedTotalIsAuthoritative,
    renderedCardHeight,
    listScrollHeight,
  } = await extractConversationCards(page, selectors);
  if (!selector) {
    throw new Error(
      'No calibrated selector matched "conversation cards". Run "npm run calibrate".',
    );
  }
  const conversations = cards.map((card) => {
    const candidate = {
      href: card.href,
      stableAttributes: {
        ...card.attributes,
        'visible-metadata-hash': sha256(card.visibleMetadata),
      },
      contactName: card.contactName,
      previewText: card.previewText,
      occurrence: card.occurrence,
      channelHint: card.channelHint,
    };
    const strongId =
      card.attributes['data-conversation-id'] ??
      card.attributes['data-chat-id'] ??
      card.attributes['data-thread-id'] ??
      card.attributes['data-ticket-id'] ??
      card.attributes['data-id'] ??
      card.attributes['data-key'] ??
      card.attributes['data-uuid'] ??
      card.attributes.id ??
      card.href;
    const stableId = strongId ?? fallbackConversationId(candidate);
    return {
      id: stableId,
      ...candidate,
      discoveredAt: nowIso(),
    };
  });
  return {
    conversations,
    reportedTotal,
    reportedTotalIsAuthoritative,
    likelyVirtualized: cards.length > 0 && listScrollHeight > Math.max(renderedCardHeight * 1.5, 1),
  };
}

type LoadMoreControl = { state: 'enabled' | 'disabled'; locator: Locator } | { state: 'absent' };

async function findLoadMoreControl(
  page: Page,
  list: Locator,
  selectors: SelectorConfig,
): Promise<LoadMoreControl> {
  if (selectors.loadMoreConversations.length === 0) return { state: 'absent' };
  let disabledControl: Locator | null = null;
  for (const scope of [list, page]) {
    for (const selector of selectors.loadMoreConversations) {
      const matches = scope.locator(selector);
      for (let index = 0; index < (await matches.count()); index += 1) {
        const control = matches.nth(index);
        if (!(await control.isVisible().catch(() => false))) continue;
        if (await control.isEnabled().catch(() => false)) {
          return { state: 'enabled', locator: control };
        }
        disabledControl ??= control;
      }
    }
  }
  return disabledControl ? { state: 'disabled', locator: disabledControl } : { state: 'absent' };
}

const SCROLL_EPSILON = 4;
const PAGINATION_NO_GROWTH_LIMIT = 2;
const LOAD_MORE_WAIT_CEILING_MS = 5_000;
const PAGINATION_CONFIRMATION_WAIT_MS = 1_500;

interface LoadMoreResult {
  controlState: 'activated' | 'disabled' | 'absent';
  controlPresentAfter: boolean;
  before: ScrollMetrics;
  after: ScrollMetrics;
}

async function requestMoreConversations(
  page: Page,
  list: Locator,
  selectors: SelectorConfig,
  config: AppConfig,
  logger?: Logger,
  maximumWaitMs = LOAD_MORE_WAIT_CEILING_MS,
): Promise<LoadMoreResult> {
  const before = await scrollMetrics(list);
  const control = await findLoadMoreControl(page, list, selectors);
  if (control.state === 'absent') {
    return { controlState: 'absent', controlPresentAfter: false, before, after: before };
  }
  if (control.state === 'enabled') await control.locator.click();

  await waitForScrollHeightChange(
    list,
    before.scrollHeight,
    control.state === 'disabled' ? LOAD_MORE_WAIT_CEILING_MS : maximumWaitMs,
  );
  await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
  if (logger) await pauseForTemporaryApplicationError(list, logger);
  const controlAfter = await findLoadMoreControl(page, list, selectors);
  return {
    controlState: control.state === 'enabled' ? 'activated' : 'disabled',
    controlPresentAfter: controlAfter.state !== 'absent',
    before,
    after: await scrollMetrics(list),
  };
}

export interface DiscoveryResult {
  conversations: DiscoveredConversation[];
  reportedTotal: number | null;
  reportedTotalIsAuthoritative: boolean;
  stableEndReached: boolean;
  maximumReached: boolean;
  lastScrollTop: number;
}

export async function discoverConversations(
  page: Page,
  selectors: SelectorConfig,
  config: AppConfig,
  logger: Logger,
  maximumScrolls: number,
  onCycle: (result: DiscoveryResult) => Promise<void>,
): Promise<DiscoveryResult> {
  const list = (
    await requireLocator(page, selectors.conversationList, 'conversation list')
  ).first();
  await scrollTo(list, 0);
  await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
  const discovered = new Map<string, DiscoveredConversation>();
  let keepsRenderedRows = true;
  let previousVisibleIds = new Set<string>();
  let positionBeforeJump: number | null = null;
  let stableCycles = 0;
  let lastScrollTop = 0;
  let paginationNoGrowthCycles = 0;
  let paginationExhausted = selectors.loadMoreConversations.length === 0;
  let authoritativeReportedTotal: number | null = null;
  let candidateReportedTotal: number | null = null;
  let acceptsAuthoritativeTotal = true;
  let acceptsCandidateTotal = true;
  let cycle = 0;

  const currentReportedTotal = (): {
    total: number | null;
    authoritative: boolean;
  } =>
    authoritativeReportedTotal !== null
      ? { total: authoritativeReportedTotal, authoritative: true }
      : { total: candidateReportedTotal, authoritative: false };

  const readVisible = async (): Promise<DiscoveredConversation[]> => {
    const visible = await visibleCards(page, selectors);
    if (visible.reportedTotal !== null) {
      if (visible.reportedTotalIsAuthoritative && acceptsAuthoritativeTotal) {
        authoritativeReportedTotal = Math.max(
          authoritativeReportedTotal ?? 0,
          visible.reportedTotal,
        );
      } else if (!visible.reportedTotalIsAuthoritative && acceptsCandidateTotal) {
        candidateReportedTotal = Math.max(candidateReportedTotal ?? 0, visible.reportedTotal);
      }
    }
    if (keepsRenderedRows && visible.likelyVirtualized) {
      keepsRenderedRows = false;
      logger.debug(
        'Conversation list uses a virtualized scroll range; using conservative scrolling',
      );
    }
    for (const record of visible.conversations) {
      discovered.set(record.id, record);
    }
    return visible.conversations;
  };
  const result = (stableEndReached: boolean, maximumReached: boolean): DiscoveryResult => {
    const reported = currentReportedTotal();
    return {
      conversations: [...discovered.values()],
      reportedTotal: reported.total,
      reportedTotalIsAuthoritative: reported.authoritative,
      stableEndReached,
      maximumReached,
      lastScrollTop,
    };
  };
  const publish = async (
    stableEndReached: boolean,
    maximumReached: boolean,
  ): Promise<DiscoveryResult> => {
    const snapshot = result(stableEndReached, maximumReached);
    await onCycle(snapshot);
    return snapshot;
  };

  for (; cycle < maximumScrolls; cycle += 1) {
    const before = discovered.size;
    const currentIds = new Set((await readVisible()).map(({ id }) => id));
    if (keepsRenderedRows && previousVisibleIds.size > 0) {
      for (const id of previousVisibleIds) {
        if (!currentIds.has(id)) {
          keepsRenderedRows = false;
          logger.debug('Conversation list unmounts rows; using conservative scrolling');
          break;
        }
      }
    }
    previousVisibleIds = currentIds;
    if (!keepsRenderedRows && positionBeforeJump !== null) {
      await scrollTo(list, positionBeforeJump);
      await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
      positionBeforeJump = null;
      previousVisibleIds = new Set();
      continue;
    }
    stableCycles = discovered.size === before ? stableCycles + 1 : 0;
    const metrics = await scrollMetrics(list);
    lastScrollTop = metrics.scrollTop;
    const atBottom =
      metrics.scrollTop + metrics.clientHeight >= metrics.scrollHeight - SCROLL_EPSILON;
    let reported = currentReportedTotal();

    if (reported.authoritative && reported.total !== null && discovered.size === reported.total) {
      const snapshot = await publish(true, false);
      logger.info(
        {
          cycle: cycle + 1,
          conversationsDiscovered: discovered.size,
          reportedTotal: reported.total,
        },
        'Conversation discovery reached the total reported by the list',
      );
      return snapshot;
    }

    if (reported.total !== null && discovered.size > reported.total) {
      logger.warn(
        { conversationsDiscovered: discovered.size, reportedTotal: reported.total },
        'Discovered conversation identities exceed the total reported by the list; ignoring the reported total as stale',
      );
      if (reported.authoritative) {
        acceptsAuthoritativeTotal = false;
        authoritativeReportedTotal = null;
      } else {
        acceptsCandidateTotal = false;
        candidateReportedTotal = null;
      }
      reported = currentReportedTotal();
    }

    if (atBottom) {
      if (!paginationExhausted) {
        const sizeBefore = discovered.size;
        const loadMore = await requestMoreConversations(
          page,
          list,
          selectors,
          config,
          logger,
          paginationNoGrowthCycles > 0
            ? PAGINATION_CONFIRMATION_WAIT_MS
            : LOAD_MORE_WAIT_CEILING_MS,
        );
        if (loadMore.controlState === 'absent') {
          paginationExhausted = true;
        } else {
          await readVisible();
          const productive =
            loadMore.after.scrollHeight > loadMore.before.scrollHeight + SCROLL_EPSILON ||
            discovered.size > sizeBefore;
          paginationNoGrowthCycles = productive ? 0 : paginationNoGrowthCycles + 1;
          paginationExhausted =
            !loadMore.controlPresentAfter || paginationNoGrowthCycles >= PAGINATION_NO_GROWTH_LIMIT;
          if (productive) stableCycles = 0;
          await publish(false, false);
          logger.info(
            {
              cycle: cycle + 1,
              conversationsDiscovered: discovered.size,
              reportedTotal: reported.total,
              paginationControlState: loadMore.controlState,
              paginationProductive: productive,
              paginationNoGrowthCycles,
            },
            productive
              ? 'Loaded another page of conversations'
              : 'The pagination control produced no new conversations',
          );
          // Confirm an unproductive persistent control in place. Scrolling an
          // already-bottomed list cannot reveal anything and only delays exit.
          if (!paginationExhausted || productive) continue;
        }
      }

      if (stableCycles < 1) {
        await publish(false, false);
        continue;
      }
      reported = currentReportedTotal();
      const matchesReportedTotal = reported.total === null || discovered.size === reported.total;
      const snapshot = await publish(matchesReportedTotal, false);
      if (!matchesReportedTotal) {
        logger.warn(
          {
            conversationsDiscovered: discovered.size,
            reportedTotal: reported.total,
          },
          'Pagination ended before the list-reported conversation total was reached',
        );
      }
      return snapshot;
    }

    await publish(false, false);
    logger.info(
      {
        cycle: cycle + 1,
        conversationsDiscovered: discovered.size,
        reportedTotal: reported.total,
        stableCycles,
        atBottom,
      },
      'Conversation discovery progress',
    );
    if (keepsRenderedRows) {
      positionBeforeJump = metrics.scrollTop;
      await scrollTo(list, metrics.scrollHeight);
    } else {
      await scrollDown(list);
    }
    await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
    await pauseForTemporaryApplicationError(list, logger);
  }

  return publish(false, true);
}

async function settleAfterOpening(
  page: Page,
  selectors: SelectorConfig,
  config: AppConfig,
): Promise<void> {
  const history = await firstWorkingLocator(page, selectors.messageHistory);
  if (!history) {
    await page.waitForTimeout(config.DELAY_AFTER_NAVIGATION_MS);
    return;
  }
  await waitForContentChange(
    history.locator.first(),
    config.DELAY_AFTER_SCROLL_MS,
    config.DELAY_AFTER_NAVIGATION_MS,
  );
}

export async function openDiscoveredConversation(
  page: Page,
  target: DiscoveredConversation,
  selectors: SelectorConfig,
  config: AppConfig,
  maximumScrolls: number,
  logger?: Logger,
): Promise<Locator> {
  if (target.href) {
    const direct = page
      .locator(`a[href=${JSON.stringify(target.href)}]`)
      .filter({ visible: true })
      .first();
    if ((await direct.count()) > 0) {
      await direct.click();
      await settleAfterOpening(page, selectors, config);
      return direct;
    }
  }
  const list = (
    await requireLocator(page, selectors.conversationList, 'conversation list')
  ).first();

  const openMatchedRow = async (match: ConversationRowMatch): Promise<Locator> => {
    if (match.score < 100) {
      logger?.debug(
        { conversationId: target.id, matchedBy: match.basis, confidence: match.score },
        'Relocated the conversation row without a stable identifier',
      );
    }
    // findConversationRow(..., true) already clicked the row in-page. Wait for
    // the conversation view to change, then hand back a stable handle to it.
    await settleAfterOpening(page, selectors, config);
    return page.locator(ROW_TARGET_SELECTOR).first();
  };

  const rendered = await findConversationRow(page, selectors, target, true);
  if (rendered) return openMatchedRow(rendered);

  await scrollTo(list, 0);
  await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
  let loadMoreDeadCycles = 0;
  for (let cycle = 0; cycle < maximumScrolls; cycle += 1) {
    const match = await findConversationRow(page, selectors, target, true);
    if (match) return openMatchedRow(match);
    const before = await scrollMetrics(list);
    await scrollDown(list);
    await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
    const after = await scrollMetrics(list);
    if (after.scrollTop === before.scrollTop) {
      const loadMore = await requestMoreConversations(
        page,
        list,
        selectors,
        config,
        logger,
        loadMoreDeadCycles > 0 ? PAGINATION_CONFIRMATION_WAIT_MS : LOAD_MORE_WAIT_CEILING_MS,
      );
      if (loadMore.controlState === 'absent') break;
      const loadedMatch = await findConversationRow(page, selectors, target, true);
      if (loadedMatch) return openMatchedRow(loadedMatch);
      if (!loadMore.controlPresentAfter) break;
      loadMoreDeadCycles =
        loadMore.after.scrollHeight > loadMore.before.scrollHeight + SCROLL_EPSILON
          ? 0
          : loadMoreDeadCycles + 1;
      if (loadMoreDeadCycles >= PAGINATION_NO_GROWTH_LIMIT) break;
    }
  }
  throw new Error(
    `Could not relocate conversation ${target.id}${
      target.contactName ? ` (${target.contactName})` : ''
    } in the conversation list. It may have moved out of the list or been reassigned while the export was running.`,
  );
}
