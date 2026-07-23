import type { Locator, Page } from 'playwright';

export type ChannelClassification = 'facebook' | 'messenger' | 'whatsapp' | 'unverified';

const blocked = ['whatsapp', 'wa.me'];
const allowed: Array<[string, ChannelClassification]> = [
  ['facebook messenger', 'messenger'],
  ['messenger', 'messenger'],
  ['facebook', 'facebook'],
];

export function classifyChannel(
  ...values: Array<string | null | undefined>
): ChannelClassification {
  const normalized = values.filter(Boolean).join(' ').toLocaleLowerCase();
  if (blocked.some((marker) => normalized.includes(marker))) return 'whatsapp';
  for (const [marker, channel] of allowed) {
    if (normalized.includes(marker)) return channel;
  }
  return 'unverified';
}

export function assertFacebookSection(...values: string[]): ChannelClassification {
  const channel = classifyChannel(...values);
  if (channel === 'whatsapp') {
    throw new Error('The selected section is WhatsApp. Export aborted before scraping.');
  }
  if (channel === 'unverified') {
    throw new Error(
      'The selected section could not be verified as Facebook/Messenger. Navigate there and recalibrate.',
    );
  }
  return channel;
}

export async function readVisibleChannelEvidence(
  scope: Page | Locator,
  selectors: string[],
): Promise<string[]> {
  for (const selector of selectors) {
    const locator = scope.locator(selector);
    if ((await locator.count()) === 0) continue;
    const evidence: string[] = [];
    for (let index = 0; index < (await locator.count()); index += 1) {
      const item = locator.nth(index);
      if (!(await item.isVisible().catch(() => false))) continue;
      evidence.push(
        await item.evaluate((element) =>
          [
            (element as HTMLElement).innerText,
            element.getAttribute('aria-label'),
            element.getAttribute('title'),
            element.getAttribute('data-channel'),
            element.getAttribute('data-platform'),
            element.getAttribute('href'),
            element.getAttribute('class'),
          ]
            .filter(Boolean)
            .join(' ')
            .slice(0, 500),
        ),
      );
    }
    if (evidence.length) return evidence;
  }
  return [];
}
