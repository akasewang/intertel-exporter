import type { Locator, Page } from 'playwright';
import type { SelectorConfig, SelectorKey } from '../types.js';

export async function firstWorkingLocator(
  scope: Page | Locator,
  selectors: string[],
): Promise<{ locator: Locator; selector: string } | null> {
  for (const selector of selectors) {
    const locator = scope.locator(selector).filter({ visible: true });
    if ((await locator.count()) > 0) return { locator, selector };
  }
  return null;
}

export async function requireLocator(
  scope: Page | Locator,
  selectors: string[],
  label: string,
): Promise<Locator> {
  const result = await firstWorkingLocator(scope, selectors);
  if (!result) {
    throw new Error(`No calibrated selector matched "${label}". Run "npm run calibrate".`);
  }
  return result.locator;
}

async function requireVisibleCriticalLocator(
  scope: Page | Locator,
  selectors: SelectorConfig,
  key: SelectorKey,
): Promise<{ locator: Locator; count: number }> {
  if (selectors[key].length === 0) throw new Error(`Missing critical selector: ${key}`);
  for (const selector of selectors[key]) {
    const locator = scope.locator(selector).filter({ visible: true });
    const count = await locator.count();
    if (count > 0) return { locator, count };
  }
  throw new Error(`Critical selector no longer matches a visible element: ${key}`);
}

export async function validateCriticalSelectors(
  page: Page,
  selectors: SelectorConfig,
): Promise<Record<string, number>> {
  const results: Record<string, number> = {};
  const currentChannel = await requireVisibleCriticalLocator(page, selectors, 'currentChannel');
  results.currentChannel = currentChannel.count;

  const conversationList = await requireVisibleCriticalLocator(page, selectors, 'conversationList');
  results.conversationList = conversationList.count;
  const conversationCard = await requireVisibleCriticalLocator(
    conversationList.locator.first(),
    selectors,
    'conversationCard',
  );
  results.conversationCard = conversationCard.count;

  const conversationTitle = await requireVisibleCriticalLocator(
    page,
    selectors,
    'conversationTitle',
  );
  results.conversationTitle = conversationTitle.count;

  const messageHistory = await requireVisibleCriticalLocator(page, selectors, 'messageHistory');
  results.messageHistory = messageHistory.count;
  const messageRow = await requireVisibleCriticalLocator(
    messageHistory.locator.first(),
    selectors,
    'messageRow',
  );
  results.messageRow = messageRow.count;
  const messageText = await requireVisibleCriticalLocator(
    messageRow.locator,
    selectors,
    'messageText',
  );
  results.messageText = messageText.count;

  return results;
}
