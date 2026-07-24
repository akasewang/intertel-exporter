import type { Locator, Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { DiscoveredConversation, SelectorConfig } from '../types.js';
import { firstWorkingLocator, requireLocator } from '../calibration/selector-validator.js';
import {
  clearConversationRowTarget,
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
} from './scroll-controller.js';

async function visibleCards(
  page: Page,
  list: Locator,
  selectors: SelectorConfig,
): Promise<Array<{ locator: Locator; record: DiscoveredConversation }>> {
  const { selector, cards } = await extractConversationCards(page, selectors);
  if (!selector) {
    throw new Error(
      'No calibrated selector matched "conversation cards". Run "npm run calibrate".',
    );
  }
  const rows = list.locator(selector).filter({ visible: true });
  return cards.map((card) => {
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
    const stableId =
      card.attributes['data-conversation-id'] ??
      card.attributes['data-id'] ??
      card.attributes.id ??
      card.href ??
      fallbackConversationId(candidate);
    return {
      locator: rows.nth(card.index),
      record: {
        id: stableId,
        ...candidate,
        discoveredAt: nowIso(),
      },
    };
  });
}

async function clickLoadMoreConversations(
  page: Page,
  list: Locator,
  selectors: SelectorConfig,
  config: AppConfig,
): Promise<boolean> {
  if (selectors.loadMoreConversations.length === 0) return false;
  for (const scope of [list, page]) {
    for (const selector of selectors.loadMoreConversations) {
      const matches = scope.locator(selector);
      for (let index = 0; index < (await matches.count()); index += 1) {
        const control = matches.nth(index);
        if (
          (await control.isVisible().catch(() => false)) &&
          (await control.isEnabled().catch(() => false))
        ) {
          await control.click();
          await page.waitForTimeout(config.DELAY_AFTER_NAVIGATION_MS);
          return true;
        }
      }
    }
  }
  return false;
}

export interface DiscoveryResult {
  conversations: DiscoveredConversation[];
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
  const discovered = new Map<string, DiscoveredConversation>();
  let keepsRenderedRows = true;
  let previousVisibleIds = new Set<string>();
  let positionBeforeJump: number | null = null;
  let stableCycles = 0;
  let previousScrollTop = -1;
  let lastScrollTop = 0;
  let loadMoreClickedLastCycle = false;
  let loadMoreNoGrowthCycles = 0;
  let cycle = 0;

  for (; cycle < maximumScrolls; cycle += 1) {
    const before = discovered.size;
    const currentIds = new Set<string>();
    for (const { record } of await visibleCards(page, list, selectors)) {
      discovered.set(record.id, record);
      currentIds.add(record.id);
    }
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
    const newlyDiscovered = discovered.size - before;
    if (loadMoreClickedLastCycle) {
      loadMoreNoGrowthCycles = newlyDiscovered === 0 ? loadMoreNoGrowthCycles + 1 : 0;
    }
    stableCycles = discovered.size === before ? stableCycles + 1 : 0;
    const metrics = await scrollMetrics(list);
    lastScrollTop = metrics.scrollTop;
    if (loadMoreNoGrowthCycles >= 3) {
      const stalledResult = {
        conversations: [...discovered.values()],
        stableEndReached: false,
        maximumReached: true,
        lastScrollTop,
      };
      await onCycle(stalledResult);
      logger.warn(
        { cycle: cycle + 1, conversationsDiscovered: discovered.size },
        'Load more conversations remained available but three clicks produced no new rows; discovery is marked incomplete',
      );
      return stalledResult;
    }
    const positionStopped = metrics.scrollTop === previousScrollTop;
    const loadMoreClicked =
      loadMoreNoGrowthCycles < 3 &&
      (await clickLoadMoreConversations(page, list, selectors, config));
    if (loadMoreClicked) {
      loadMoreClickedLastCycle = true;
      stableCycles = 0;
      await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
      await pauseForTemporaryApplicationError(list, logger);
      const snapshot = {
        conversations: [...discovered.values()],
        stableEndReached: false,
        maximumReached: false,
        lastScrollTop,
      };
      await onCycle(snapshot);
      logger.info(
        { cycle: cycle + 1, conversationsDiscovered: discovered.size },
        'Clicked the calibrated Load more conversations control',
      );
      continue;
    }
    loadMoreClickedLastCycle = false;
    const stableEndReached = stableCycles >= 5 || (positionStopped && stableCycles >= 2);
    const snapshot = {
      conversations: [...discovered.values()],
      stableEndReached,
      maximumReached: false,
      lastScrollTop,
    };
    await onCycle(snapshot);
    logger.info(
      { cycle: cycle + 1, conversationsDiscovered: discovered.size, stableCycles },
      'Conversation discovery progress',
    );
    if (stableEndReached) return snapshot;
    previousScrollTop = metrics.scrollTop;
    if (keepsRenderedRows) {
      positionBeforeJump = metrics.scrollTop;
      await scrollTo(list, metrics.scrollHeight);
    } else {
      await scrollDown(list);
    }
    await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
    await pauseForTemporaryApplicationError(list, logger);
  }

  const result = {
    conversations: [...discovered.values()],
    stableEndReached: false,
    maximumReached: true,
    lastScrollTop,
  };
  await onCycle(result);
  return result;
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
): Promise<Locator | null> {
  if (target.href) {
    const direct = page.locator(`a[href=${JSON.stringify(target.href)}]`).first();
    if ((await direct.count()) > 0) {
      await direct.click();
      await settleAfterOpening(page, selectors, config);
      return direct;
    }
  }
  const list = (
    await requireLocator(page, selectors.conversationList, 'conversation list')
  ).first();

  const openMatchedRow = async (match: ConversationRowMatch): Promise<Locator | null> => {
    if (match.score < 100) {
      logger?.debug(
        { conversationId: target.id, matchedBy: match.basis, confidence: match.score },
        'Relocated the conversation row without a stable identifier',
      );
    }
    const row = page.locator(ROW_TARGET_SELECTOR).first();
    try {
      await row.click({ timeout: config.DELAY_AFTER_NAVIGATION_MS + 2_000 });
    } catch {
      await clearConversationRowTarget(page);
      return null;
    }
    await settleAfterOpening(page, selectors, config);
    return row;
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const rendered = await findConversationRow(page, selectors, target);
    if (!rendered) break;
    const opened = await openMatchedRow(rendered);
    if (opened) return opened;
    logger?.debug(
      { conversationId: target.id, attempt: attempt + 1 },
      'The conversation row was re-rendered before it could be opened; locating it again',
    );
  }

  await scrollTo(list, 0);
  await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
  let loadMoreNoGrowthCycles = 0;
  for (let cycle = 0; cycle < maximumScrolls; cycle += 1) {
    const match = await findConversationRow(page, selectors, target);
    if (match) {
      const opened = await openMatchedRow(match);
      if (opened) return opened;
    }
    const before = await scrollMetrics(list);
    await scrollDown(list);
    await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
    const after = await scrollMetrics(list);
    if (after.scrollTop === before.scrollTop) {
      const loadedMore = await clickLoadMoreConversations(page, list, selectors, config);
      if (!loadedMore) break;
      await waitForDomStability(list, config.DELAY_AFTER_SCROLL_MS);
      const afterLoad = await scrollMetrics(list);
      loadMoreNoGrowthCycles =
        afterLoad.scrollHeight > after.scrollHeight + 1 ? 0 : loadMoreNoGrowthCycles + 1;
      if (loadMoreNoGrowthCycles >= 3) break;
    }
  }
  throw new Error(
    `Could not relocate conversation ${target.id}${
      target.contactName ? ` (${target.contactName})` : ''
    } in the conversation list. It may have moved out of the list or been reassigned while the export was running.`,
  );
}
