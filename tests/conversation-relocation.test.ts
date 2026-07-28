import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import {
  discoverConversations,
  openDiscoveredConversation,
} from '../src/scraper/conversation-list.js';
import type { SelectorConfig } from '../src/types.js';

const selectors: SelectorConfig = {
  version: 1,
  calibratedAt: null,
  currentChannel: ['.channel'],
  conversationList: ['[data-testid="list"]'],
  conversationCard: ['li.conversation'],
  loadMoreConversations: [],
  conversationTitle: ['.conversation-header__title'],
  channelIndicator: ['.channel-pill'],
  messageHistory: ['[data-testid="history"]'],
  messageRow: ['.message'],
  messageText: ['.text'],
  messageTimestamp: ['.timestamp'],
  messageSender: ['.sender'],
  attachment: [],
  conversationStatus: [],
  assignedAgent: [],
  team: [],
  labels: [],
};

const config = loadConfig();
const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

const inbox = (rows: number) => `
<div data-testid="history"></div>
<ul data-testid="list" style="height:300px;overflow-y:auto;list-style:none;margin:0;padding:0"></ul>
<script>
  const list = document.querySelector('[data-testid="list"]');
  globalThis.state = {
    minutes: 2,
    order: Array.from({ length: ${rows} }, (unused, index) => index),
    preview: Array.from({ length: ${rows} }, () => 'Hola necesito ayuda'),
    names: Array.from({ length: ${rows} }, (unused, index) => 'Cliente ' + index)
  };
  globalThis.render = () => {
    let html = '';
    for (const index of globalThis.state.order) {
      html +=
        '<li class="conversation" style="height:40px">' +
        '<span class="row-name">' + globalThis.state.names[index] + '</span>' +
        '<span class="preview">' + globalThis.state.preview[index] + '</span>' +
        '<span class="when">hace ' + (globalThis.state.minutes + index) + ' min</span>' +
        '<span class="badge">' + (index % 4) + '</span>' +
        '</li>';
    }
    list.innerHTML = html;
  };
  globalThis.render();
</script>`;

async function discover(page: Page) {
  const result = await discoverConversations(page, selectors, config, logger, 200, async () => {});
  return result.conversations;
}

async function relocatedName(page: Page, target: Parameters<typeof openDiscoveredConversation>[1]) {
  const row = await openDiscoveredConversation(page, target, selectors, config, 40, logger);
  return (await row!.locator('.row-name').innerText()).trim();
}

describe('relocating a conversation in a live inbox', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => browser.close());

  it('reads the contact name from a row even when the title selector only matches the header', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(inbox(60));
    const conversations = await discover(page);

    expect(conversations).toHaveLength(60);
    expect(conversations.map(({ contactName }) => contactName).filter(Boolean)).toHaveLength(60);
    expect(conversations[0]!.contactName).toBe('Cliente 0');
    await page.close();
  });

  it('still finds the row after relative timestamps and unread badges drift', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(inbox(60));
    const conversations = await discover(page);
    const target = conversations[34]!;

    await page.evaluate('globalThis.state.minutes = 47; globalThis.render();');

    expect(await relocatedName(page, target)).toBe('Cliente 34');
    await page.close();
  });

  it('still finds the row after a new message rewrites the preview and reorders the list', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(inbox(60));
    const conversations = await discover(page);
    const target = conversations[34]!;

    await page.evaluate(`
      globalThis.state.preview[34] = 'Gracias, ya quedo resuelto';
      globalThis.state.order = [34].concat(globalThis.state.order.filter((index) => index !== 34));
      globalThis.render();
    `);

    expect(await relocatedName(page, target)).toBe('Cliente 34');
    await page.close();
  });

  it('activates the matched row while it is still attached to a virtualized list', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(inbox(6));
    const conversations = await discover(page);
    const target = conversations[3]!;
    await page.evaluate(`
      document.querySelector('[data-testid="list"]').addEventListener('click', (event) => {
        const row = event.target.closest('.conversation');
        if (!row) return;
        document.querySelector('[data-testid="history"]').textContent =
          row.querySelector('.row-name').textContent;
      });
    `);

    await openDiscoveredConversation(page, target, selectors, config, 5, logger);

    expect(await page.locator('[data-testid="history"]').innerText()).toBe('Cliente 3');
    await page.close();
  });

  it('keeps two conversations with the same contact name apart', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(inbox(6));
    await page.evaluate(`
      globalThis.state.names[1] = 'Cliente 4';
      globalThis.render();
    `);
    const conversations = await discover(page);

    expect(new Set(conversations.map(({ id }) => id)).size).toBe(6);
    const duplicates = conversations.filter(({ contactName }) => contactName === 'Cliente 4');
    expect(duplicates).toHaveLength(2);
    expect(duplicates[0]!.id).not.toBe(duplicates[1]!.id);
    await page.close();
  });

  it('reports the contact name when a conversation genuinely leaves the list', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(inbox(6));
    const conversations = await discover(page);
    const target = conversations[3]!;

    await page.evaluate(`
      globalThis.state.order = globalThis.state.order.filter((index) => index !== 3);
      globalThis.render();
    `);

    await expect(
      openDiscoveredConversation(page, target, selectors, config, 5, logger),
    ).rejects.toThrow(/Cliente 3/);
    await page.close();
  });
});
