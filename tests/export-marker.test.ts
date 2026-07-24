import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearExportMark, markExportTarget } from '../src/browser/overlay.js';
import type { DiscoveredConversation, SelectorConfig } from '../src/types.js';

const selectors = {
  conversationList: ['[data-testid="list"]'],
  conversationCard: ['li.conversation'],
  conversationTitle: ['.row-name'],
} as unknown as SelectorConfig;

const target = (contactName: string, occurrence = 0): DiscoveredConversation =>
  ({
    id: contactName,
    href: null,
    stableAttributes: {},
    contactName,
    previewText: null,
    occurrence,
    channelHint: null,
    discoveredAt: '2025-01-01T00:00:00.000Z',
  }) as DiscoveredConversation;

const inbox = `
<ul data-testid="list" style="width:320px;list-style:none;margin:0;padding:0"></ul>
<script>
  const list = document.querySelector('[data-testid="list"]');
  globalThis.order = [0, 1, 2, 3, 4, 5];
  globalThis.render = () => {
    list.innerHTML = globalThis.order
      .map(
        (i) =>
          '<li class="conversation" style="height:48px"><span class="row-name">Cliente ' +
          i +
          '</span></li>',
      )
      .join('');
  };
  globalThis.render();
</script>`;

const readMark = (page: Page) =>
  page.evaluate(() => {
    const marked = document.querySelector('[data-intertel-exporting] .row-name') as
      HTMLElement | undefined;
    const host = document.querySelector('[data-intertel-export-frame]');
    const caption = host?.shadowRoot?.querySelector('.tag span:last-child') as
      HTMLElement | undefined;
    return {
      markedName: marked ? marked.innerText : null,
      caption: caption ? caption.innerText : null,
    };
  });

describe('export target marker', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => browser.close());

  it('draws a labelled frame over the conversation being exported', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(inbox);

    await markExportTarget(page, target('Cliente 3'), selectors, 'EXPORTING 4/6 · Cliente 3');
    const mark = await readMark(page);
    expect(mark.markedName).toBe('Cliente 3');
    expect(mark.caption).toBe('EXPORTING 4/6 · CLIENTE 3');
    await page.close();
  });

  it('re-attaches to the same conversation after the list re-renders', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(inbox);
    await markExportTarget(page, target('Cliente 3'), selectors, 'Cliente 3');

    for (let i = 0; i < 5; i += 1) {
      await page.evaluate('globalThis.order.unshift(globalThis.order.pop()); globalThis.render();');
      await expect.poll(async () => (await readMark(page)).markedName).toBe('Cliente 3');
    }
    await page.close();
  });

  it('marks exactly one row and clears everything on demand', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(inbox);
    await markExportTarget(page, target('Cliente 2'), selectors, 'Cliente 2');
    await markExportTarget(page, target('Cliente 4'), selectors, 'Cliente 4');

    expect(await page.locator('[data-intertel-exporting]').count()).toBe(1);
    expect(await readMark(page).then((m) => m.markedName)).toBe('Cliente 4');

    await clearExportMark(page);
    const after = await page.evaluate(() => [
      document.querySelectorAll('[data-intertel-export-frame]').length,
      document.querySelectorAll('[data-intertel-exporting]').length,
      Boolean((globalThis as Record<string, unknown>).__intertelExportMark),
    ]);
    expect(after).toEqual([0, 0, false]);
    await page.close();
  });
});
