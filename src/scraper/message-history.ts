import type { Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { MessageRecord, SelectorConfig } from '../types.js';
import { requireLocator } from '../calibration/selector-validator.js';
import { advanceHistoryCycle, isKnownRow } from './dom-extract.js';
import { buildMessageRecord, deduplicateMessages } from './message-parser.js';
import {
  containsTemporaryApplicationError,
  scrollTo,
  waitForDomStability,
} from './scroll-controller.js';

const PROGRESS_SAVE_INTERVAL_MS = 3_000;
const HISTORY_SETTLE_CEILING_MS = 4_000;

export interface HistoryResult {
  messages: MessageRecord[];
  complete: boolean;
  notes: string[];
  duplicatesRemoved: number;
  scrollCycles: number;
}

export async function loadCompleteMessageHistory(
  page: Page,
  conversationId: string,
  channel: string,
  selectors: SelectorConfig,
  config: AppConfig,
  logger: Logger,
  maximumScrolls: number,
  onProgress?: (messages: MessageRecord[]) => Promise<void>,
  onCycle?: (messages: MessageRecord[]) => void,
): Promise<HistoryResult> {
  const history = (await requireLocator(page, selectors.messageHistory, 'message history')).first();
  await requireLocator(history, selectors.messageRow, 'message rows');
  // A retry or a restored browser session can leave the panel at any point in
  // the transcript. Establish the newest edge first, then walk backwards.
  await scrollTo(history, Number.MAX_SAFE_INTEGER);
  await waitForDomStability(history, config.DELAY_AFTER_SCROLL_MS);
  const collected = new Map<string, MessageRecord>();
  let orderedIds: string[] = [];
  let stableCycles = 0;
  let previousOldest = '';
  let previousMetrics = { scrollTop: -1, scrollHeight: -1, clientHeight: -1 };
  let previousCollectedSize = -1;
  let scrollMode: 'none' | 'top' | 'up' = 'none';
  let temporaryErrorPauses = 0;
  let cycles = 0;
  let reachedTop = false;
  let stalledBeforeTop = false;
  let historyUnavailable = false;
  let lastSavedSize = 0;
  let lastSavedAt = 0;
  let keepsRenderedRows = true;
  let previousVisibleIds = new Set<string>();
  let positionBeforeJump: number | null = null;

  for (; cycles < maximumScrolls; cycles += 1) {
    const cycle = await advanceHistoryCycle(page, selectors, {
      scroll: scrollMode,
      quietMs: config.DELAY_AFTER_SCROLL_MS,
      maximumWaitMs: HISTORY_SETTLE_CEILING_MS,
      knownIds: [...previousVisibleIds],
    });
    if (!cycle) {
      historyUnavailable = true;
      break;
    }
    scrollMode = keepsRenderedRows ? 'top' : 'up';

    if (containsTemporaryApplicationError(cycle.alerts)) {
      temporaryErrorPauses += 1;
      if (temporaryErrorPauses > 4) {
        throw new Error('The application temporary-error notice did not clear after 60 seconds.');
      }
      logger.warn(
        { conversationId, pauseSeconds: 15, attempt: temporaryErrorPauses },
        'Application reported a temporary error or rate limit; pausing',
      );
      await page.waitForTimeout(15_000);
      scrollMode = 'none';
      continue;
    }
    temporaryErrorPauses = 0;

    const visible: MessageRecord[] = [];
    const fallbackOccurrences = new Map<string, number>();
    for (const [index, row] of cycle.rows.entries()) {
      let message = isKnownRow(row)
        ? collected.get(row.knownId)
        : buildMessageRecord(row, conversationId, channel, config, collected.size + index);
      if (!message) continue;
      if (!isKnownRow(row) && message.message_id.startsWith('fallback-')) {
        const occurrence = fallbackOccurrences.get(message.message_id) ?? 0;
        fallbackOccurrences.set(message.message_id, occurrence + 1);
        if (occurrence > 0) {
          message = { ...message, message_id: `${message.message_id}-${occurrence}` };
        }
      }
      visible.push(message);
      if (!collected.has(message.message_id)) collected.set(message.message_id, message);
    }
    const visibleIds = visible.map(({ message_id }) => message_id);
    if (orderedIds.length === 0) {
      orderedIds = visibleIds;
    } else {
      const orderedIdSet = new Set(orderedIds);
      const firstOverlap = visibleIds.findIndex((id) => orderedIdSet.has(id));
      if (firstOverlap === -1) {
        orderedIds = [...visibleIds, ...orderedIds];
      } else {
        const existingOverlap = orderedIds.indexOf(visibleIds[firstOverlap]!);
        orderedIds.splice(existingOverlap, 0, ...visibleIds.slice(0, firstOverlap));
        let insertionPoint = existingOverlap + firstOverlap;
        for (const id of visibleIds.slice(firstOverlap)) {
          const existing = orderedIds.indexOf(id);
          if (existing >= 0) {
            insertionPoint = existing + 1;
          } else {
            orderedIds.splice(insertionPoint, 0, id);
            insertionPoint += 1;
          }
        }
      }
    }
    const oldest = visible[0]?.message_id ?? '';
    const currentCollectedSize = collected.size;
    const orderedMessages = orderedIds.map((id) => collected.get(id)!);
    onCycle?.(orderedMessages);
    if (
      onProgress &&
      currentCollectedSize > lastSavedSize &&
      Date.now() - lastSavedAt >= PROGRESS_SAVE_INTERVAL_MS
    ) {
      await onProgress(orderedMessages);
      lastSavedSize = currentCollectedSize;
      lastSavedAt = Date.now();
    }
    const currentIds = new Set(visible.map(({ message_id }) => message_id));
    if (keepsRenderedRows && previousVisibleIds.size > 0) {
      for (const id of previousVisibleIds) {
        if (!currentIds.has(id)) {
          keepsRenderedRows = false;
          logger.debug({ conversationId }, 'History unmounts rows; using conservative scrolling');
          break;
        }
      }
    }
    previousVisibleIds = currentIds;

    if (!keepsRenderedRows && positionBeforeJump !== null) {
      await scrollTo(history, positionBeforeJump);
      await waitForDomStability(history, config.DELAY_AFTER_SCROLL_MS);
      positionBeforeJump = null;
      previousVisibleIds = new Set();
      scrollMode = 'none';
      continue;
    }
    if (keepsRenderedRows) positionBeforeJump = cycle.after.scrollTop;

    const unchanged =
      oldest === previousOldest &&
      currentCollectedSize === previousCollectedSize &&
      cycle.after.scrollTop === previousMetrics.scrollTop &&
      cycle.after.scrollHeight === previousMetrics.scrollHeight;
    stableCycles = unchanged ? stableCycles + 1 : 0;
    previousOldest = oldest;
    previousMetrics = cycle.after;
    previousCollectedSize = currentCollectedSize;

    if (cycle.after.scrollTop === 0 && stableCycles >= 1) {
      reachedTop = true;
      break;
    }
    if (stableCycles >= 4) {
      stalledBeforeTop = true;
      break;
    }
    if (cycle.before.scrollTop === cycle.after.scrollTop && cycle.after.scrollTop !== 0) {
      logger.debug({ conversationId, cycle: cycles + 1 }, 'History scroll position did not change');
    }
  }

  const { messages, duplicatesRemoved } = deduplicateMessages(
    orderedIds.map((id) => collected.get(id)!),
  );
  const hitMaximum = cycles >= maximumScrolls;
  const notes: string[] = [];
  if (hitMaximum) notes.push(`Reached maximum message scroll limit (${maximumScrolls}).`);
  if (stalledBeforeTop) {
    notes.push('Message history stopped changing before the oldest edge was reached.');
  }
  if (historyUnavailable) {
    notes.push('Message history became unavailable before its oldest edge was verified.');
  }
  return {
    messages,
    complete: reachedTop && !hitMaximum && !stalledBeforeTop,
    notes,
    duplicatesRemoved,
    scrollCycles: cycles,
  };
}
