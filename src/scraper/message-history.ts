import type { Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { MessageRecord, SelectorConfig } from '../types.js';
import { requireLocator } from '../calibration/selector-validator.js';
import { advanceHistoryCycle, isKnownRow } from './dom-extract.js';
import { buildMessageRecord, deduplicateMessages } from './message-parser.js';
import { scrollTo, waitForDomStability } from './scroll-controller.js';

const PROGRESS_SAVE_INTERVAL_MS = 3_000;
/** How long one cycle may wait for the panel to settle before giving up on it. */
const HISTORY_SETTLE_CEILING_MS = 4_000;

const TEMPORARY_ERROR_PATTERN =
  /\b(?:rate limit|too many requests|temporar(?:y|ily)|error temporal|int[eé]ntalo de nuevo|429)\b/i;

function temporaryErrorText(alerts: string[]): boolean {
  return alerts.some((text) => TEMPORARY_ERROR_PATTERN.test(text));
}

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
  /** Fires every cycle with what has been captured so far; used for the live view, never for I/O. */
  onCycle?: (messages: MessageRecord[]) => void,
): Promise<HistoryResult> {
  const history = (await requireLocator(page, selectors.messageHistory, 'message history')).first();
  await requireLocator(history, selectors.messageRow, 'message rows');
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
  let lastSavedSize = 0;
  let lastSavedAt = 0;
  let keepsRenderedRows = true;
  let previousVisibleIds = new Set<string>();
  let positionBeforeJump: number | null = null;

  for (; cycles < maximumScrolls; cycles += 1) {
    // Scroll, settle and read in one round trip. Rows already captured come back as bare ids, so
    // a long history stops re-sending text the scraper already holds.
    const cycle = await advanceHistoryCycle(page, selectors, {
      scroll: scrollMode,
      quietMs: config.DELAY_AFTER_SCROLL_MS,
      maximumWaitMs: HISTORY_SETTLE_CEILING_MS,
      knownIds: [...collected.keys()],
    });
    if (!cycle) break;
    scrollMode = keepsRenderedRows ? 'top' : 'up';

    if (temporaryErrorText(cycle.alerts)) {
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
    for (const [index, row] of cycle.rows.entries()) {
      const message = isKnownRow(row)
        ? collected.get(row.knownId)
        : buildMessageRecord(row, conversationId, channel, config, collected.size + index);
      if (!message) continue;
      visible.push(message);
      if (!collected.has(message.message_id)) collected.set(message.message_id, message);
    }
    const visibleIds = visible.map(({ message_id }) => message_id);
    if (orderedIds.length === 0) {
      orderedIds = visibleIds;
    } else {
      const firstOverlap = visibleIds.findIndex((id) => orderedIds.includes(id));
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
    onCycle?.(orderedIds.map((id) => collected.get(id)!));
    // The crash-safety snapshot is throttled: rewriting the growing record on every cycle cost
    // more than the scrape itself on long histories.
    if (
      onProgress &&
      currentCollectedSize > lastSavedSize &&
      Date.now() - lastSavedAt >= PROGRESS_SAVE_INTERVAL_MS
    ) {
      await onProgress(orderedIds.map((id) => collected.get(id)!));
      lastSavedSize = currentCollectedSize;
      lastSavedAt = Date.now();
    }
    // A list that only appends older messages keeps everything it has already rendered. When that
    // holds, jumping straight to the top triggers the next load immediately instead of spending a
    // cycle per screen re-reading rows we already have. A virtualized list drops rows as it
    // scrolls, and there the conservative step is the only safe option.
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

    // The jump skipped over rows this list does not keep rendered. Go back to where the jump
    // started and walk the rest a screen at a time so nothing between is missed.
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
  return {
    messages,
    complete: reachedTop && !hitMaximum && !stalledBeforeTop,
    notes,
    duplicatesRemoved,
    scrollCycles: cycles,
  };
}
