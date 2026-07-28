import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import {
  discoverConversations,
  openDiscoveredConversation,
} from '../src/scraper/conversation-list.js';
import { validateCriticalSelectors } from '../src/calibration/selector-validator.js';
import { loadCompleteMessageHistory } from '../src/scraper/message-history.js';
import type { SelectorConfig } from '../src/types.js';

const selectors: SelectorConfig = {
  version: 1,
  calibratedAt: null,
  currentChannel: ['.channel'],
  conversationList: ['[data-testid="list"]'],
  conversationCard: ['li.conversation'],
  loadMoreConversations: [],
  conversationTitle: ['.contact-name'],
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

const TOTAL_MESSAGES = 90;
const WINDOW = 15;

const virtualizedHistory = `
<section data-testid="history" style="height:200px;overflow-y:auto;position:relative">
  <div id="spacer" style="height:${TOTAL_MESSAGES * 40}px;position:relative"></div>
</section>
<script>
  const history = document.querySelector('[data-testid="history"]');
  const spacer = document.querySelector('#spacer');
  const render = () => {
    const first = Math.max(0, Math.min(${TOTAL_MESSAGES - WINDOW}, Math.floor(history.scrollTop / 40) - 2));
    for (const node of spacer.querySelectorAll('.message')) node.remove();
    let html = '';
    for (let index = first; index < Math.min(${TOTAL_MESSAGES}, first + ${WINDOW}); index += 1) {
      html += '<article class="message" data-message-id="m-' + index + '" style="position:absolute;height:40px;top:' + (index * 40) + 'px">' +
        '<span class="sender">Cliente</span><div class="text">Mensaje ' + index + '</div></article>';
    }
    spacer.insertAdjacentHTML('beforeend', html);
  };
  render();
  history.scrollTop = history.scrollHeight;
  render();
  history.addEventListener('scroll', render);
</script>`;

const paginatedConversationList = (reportsTotal: boolean) => `
  <div style="height:240px;display:flex;flex-direction:column">
    <div data-testid="list" ${
      reportsTotal ? 'aria-rowcount="150"' : ''
    } style="flex:1;overflow-y:auto;position:relative">
      <div id="body" style="position:relative"></div>
    </div>
    <button class="load-more">Load more conversations</button>
  </div>
  <script>
    const list = document.querySelector('[data-testid="list"]');
    const body = document.querySelector('#body');
    let loaded = 30;
    globalThis.paginationStats = {
      clicks: 0,
      scrolls: 0,
      deadScrollTops: [],
      deadScrollCounts: []
    };
    const render = () => {
      body.style.height = (loaded * 40) + 'px';
      const visible = Math.ceil(list.clientHeight / 40);
      const first = Math.max(0, Math.floor(list.scrollTop / 40) - 5);
      const last = Math.min(loaded, first + visible + 10);
      for (const node of body.querySelectorAll('.conversation')) node.remove();
      let html = '';
      for (let index = first; index < last; index += 1) {
        html += '<li class="conversation" data-id="conv-' + index + '" style="position:absolute;height:40px;top:' + (index * 40) + 'px">' +
          '<span class="contact-name">Cliente ' + index + '</span></li>';
      }
      body.insertAdjacentHTML('beforeend', html);
    };
    document.querySelector('.load-more').addEventListener('click', () => {
      globalThis.paginationStats.clicks += 1;
      if (loaded === 150) {
        globalThis.paginationStats.deadScrollTops.push(list.scrollTop);
        globalThis.paginationStats.deadScrollCounts.push(globalThis.paginationStats.scrolls);
      }
      loaded = Math.min(150, loaded + 30);
      render();
    });
    render();
    list.addEventListener('scroll', () => {
      globalThis.paginationStats.scrolls += 1;
      render();
    });
  </script>
`;

describe('virtualized panels', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => browser.close());

  it('collects every message when the history unmounts rows as it scrolls', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(virtualizedHistory);
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    const result = await loadCompleteMessageHistory(
      page,
      'conv-virtual',
      'facebook',
      selectors,
      config,
      logger,
      200,
    );

    expect(result.messages).toHaveLength(TOTAL_MESSAGES);
    const ids = result.messages.map(({ message_id }) => message_id);
    expect(ids[0]).toBe('m-0');
    expect(ids.at(-1)).toBe(`m-${TOTAL_MESSAGES - 1}`);
    expect(new Set(ids).size).toBe(TOTAL_MESSAGES);
    await page.close();
  }, 60_000);

  it('discovers every conversation when the list unmounts rows as it scrolls', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(`
      <ul data-testid="list" style="height:200px;overflow-y:auto;list-style:none;margin:0;padding:0">
        <div id="body" style="height:${60 * 40}px;position:relative"></div>
      </ul>
      <script>
        const list = document.querySelector('[data-testid="list"]');
        const body = document.querySelector('#body');
        const render = () => {
          const first = Math.max(0, Math.min(48, Math.floor(list.scrollTop / 40) - 2));
          for (const node of body.querySelectorAll('.conversation')) node.remove();
          let html = '';
          for (let index = first; index < Math.min(60, first + 12); index += 1) {
            html += '<li class="conversation" aria-posinset="' + (index + 1) + '" aria-setsize="60" style="position:absolute;height:40px;top:' + (index * 40) + 'px">' +
              '<span class="contact-name">Cliente repetido</span></li>';
          }
          body.insertAdjacentHTML('beforeend', html);
        };
        render();
        list.addEventListener('scroll', render);
      </script>
    `);
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    const result = await discoverConversations(
      page,
      selectors,
      config,
      logger,
      200,
      async () => {},
    );

    expect(result.conversations).toHaveLength(60);
    expect(new Set(result.conversations.map(({ id }) => id)).size).toBe(60);
    expect(result.reportedTotal).toBe(60);
    expect(result.stableEndReached).toBe(true);
    const target = result.conversations.find(
      ({ stableAttributes }) => stableAttributes['aria-posinset'] === '46',
    )!;
    const row = await openDiscoveredConversation(page, target, selectors, config, 200, logger);
    expect(await row.getAttribute('aria-posinset')).toBe('46');
    await page.close();
  }, 60_000);

  it('counts identical virtualized rows by their stable list-relative positions', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(`
      <ul data-testid="list" style="height:200px;overflow-y:auto">
        <div id="body" style="height:${30 * 40}px;position:relative"></div>
      </ul>
      <script>
        const list = document.querySelector('[data-testid="list"]');
        const body = document.querySelector('#body');
        const render = () => {
          const first = Math.max(0, Math.min(20, Math.floor(list.scrollTop / 40) - 2));
          for (const node of body.querySelectorAll('.conversation')) node.remove();
          let html = '';
          for (let index = first; index < Math.min(30, first + 10); index += 1) {
            html += '<li class="conversation" style="position:absolute;height:40px;top:' + (index * 40) + 'px">' +
              '<span class="contact-name">Same contact</span></li>';
          }
          body.insertAdjacentHTML('beforeend', html);
        };
        render();
        list.addEventListener('scroll', render);
      </script>
    `);
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    const result = await discoverConversations(
      page,
      selectors,
      config,
      logger,
      100,
      async () => {},
    );

    expect(result.conversations).toHaveLength(30);
    expect(new Set(result.conversations.map(({ id }) => id)).size).toBe(30);
    expect(result.stableEndReached).toBe(true);
    await page.close();
  }, 30_000);

  it('finishes a list whose "load more" button never disappears once everything is loaded', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    const loadMoreSelectors: SelectorConfig = {
      ...selectors,
      loadMoreConversations: ['button.load-more'],
    };
    await page.setContent(paginatedConversationList(false));
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    let cycles = 0;
    const result = await discoverConversations(
      page,
      loadMoreSelectors,
      config,
      logger,
      400,
      async () => {
        cycles += 1;
      },
    );

    expect(result.conversations).toHaveLength(150);
    expect(result.stableEndReached).toBe(true);
    expect(result.maximumReached).toBe(false);
    expect(cycles).toBeLessThan(400);
    const stats = await page.evaluate(
      () =>
        (
          globalThis as unknown as {
            paginationStats: {
              clicks: number;
              scrolls: number;
              deadScrollTops: number[];
              deadScrollCounts: number[];
            };
          }
        ).paginationStats,
    );
    expect(stats.clicks).toBe(6);
    expect(stats.deadScrollTops).toHaveLength(2);
    expect(new Set(stats.deadScrollTops).size).toBe(1);
    expect(new Set(stats.deadScrollCounts).size).toBe(1);
    await page.close();
  }, 90_000);

  it('stops at the exact reported total without probing an exhausted load-more control', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    const loadMoreSelectors: SelectorConfig = {
      ...selectors,
      loadMoreConversations: ['button.load-more'],
    };
    await page.setContent(paginatedConversationList(true));
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    const result = await discoverConversations(
      page,
      loadMoreSelectors,
      config,
      logger,
      400,
      async () => {},
    );
    const stats = await page.evaluate(
      () =>
        (
          globalThis as unknown as {
            paginationStats: {
              clicks: number;
              scrolls: number;
              deadScrollTops: number[];
              deadScrollCounts: number[];
            };
          }
        ).paginationStats,
    );

    expect(result.conversations).toHaveLength(150);
    expect(result.reportedTotal).toBe(150);
    expect(result.reportedTotalIsAuthoritative).toBe(true);
    expect(result.stableEndReached).toBe(true);
    expect(stats.clicks).toBe(4);
    expect(stats.deadScrollTops).toEqual([]);
    await page.close();
  }, 60_000);

  it('waits for a disabled pagination control that is still loading conversations', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    const loadMoreSelectors: SelectorConfig = {
      ...selectors,
      loadMoreConversations: ['button.load-more'],
    };
    await page.setContent(`
      <ul data-testid="list" aria-rowcount="40" style="height:200px;overflow-y:auto">
        <div id="rows"></div>
      </ul>
      <button class="load-more" disabled>Loading</button>
      <script>
        const rows = document.querySelector('#rows');
        const button = document.querySelector('.load-more');
        const render = (count) => {
          let html = '';
          for (let index = 0; index < count; index += 1) {
            html += '<li class="conversation" data-id="conv-' + index + '" style="height:40px">' +
              '<span class="contact-name">Cliente ' + index + '</span></li>';
          }
          rows.innerHTML = html;
        };
        render(20);
        setTimeout(() => {
          render(40);
          button.remove();
        }, 750);
      </script>
    `);
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    const result = await discoverConversations(
      page,
      loadMoreSelectors,
      config,
      logger,
      100,
      async () => {},
    );

    expect(result.conversations).toHaveLength(40);
    expect(result.reportedTotal).toBe(40);
    expect(result.stableEndReached).toBe(true);
    await page.close();
  }, 30_000);

  it('treats an explicitly reported empty inbox as a complete zero-conversation result', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(
      '<nav class="channel">Facebook</nav>' +
        '<ul data-testid="list" aria-rowcount="0" style="height:200px;overflow-y:auto"></ul>',
    );
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });
    const selectorCounts = await validateCriticalSelectors(page, selectors);

    const result = await discoverConversations(page, selectors, config, logger, 20, async () => {});

    expect(selectorCounts.conversationCard).toBe(0);
    expect(result.conversations).toEqual([]);
    expect(result.reportedTotal).toBe(0);
    expect(result.reportedTotalIsAuthoritative).toBe(true);
    expect(result.stableEndReached).toBe(true);
    expect(result.maximumReached).toBe(false);
    await page.close();
  });

  it('uses layout positions to count identical virtualized rows without DOM identifiers', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(`
      <ul data-testid="list" style="height:200px;overflow-y:auto">
        <div id="body" style="height:800px;position:relative"></div>
      </ul>
      <script>
        const list = document.querySelector('[data-testid="list"]');
        const body = document.querySelector('#body');
        const render = () => {
          const first = Math.max(0, Math.min(12, Math.floor(list.scrollTop / 40) - 2));
          for (const node of body.querySelectorAll('.conversation')) node.remove();
          let html = '';
          for (let index = first; index < first + 8; index += 1) {
            html += '<li class="conversation" style="height:40px;position:absolute;top:' +
              (index * 40) + 'px"><span class="contact-name">Same contact</span></li>';
          }
          body.insertAdjacentHTML('beforeend', html);
        };
        render();
        list.addEventListener('scroll', render);
      </script>
    `);
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    const result = await discoverConversations(
      page,
      selectors,
      config,
      logger,
      100,
      async () => {},
    );

    expect(result.conversations).toHaveLength(20);
    expect(new Set(result.conversations.map(({ id }) => id)).size).toBe(20);
    expect(result.stableEndReached).toBe(true);
    expect(result.maximumReached).toBe(false);
    await page.close();
  });

  it('resets a previously scrolled virtualized list before discovery', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(`
      <ul data-testid="list" style="height:200px;overflow-y:auto">
        <div id="body" style="height:1600px;position:relative"></div>
      </ul>
      <script>
        const list = document.querySelector('[data-testid="list"]');
        const body = document.querySelector('#body');
        const render = () => {
          const first = Math.max(0, Math.min(32, Math.floor(list.scrollTop / 40) - 2));
          for (const node of body.querySelectorAll('.conversation')) node.remove();
          let html = '';
          for (let index = first; index < first + 8; index += 1) {
            html += '<li class="conversation" data-id="conv-' + index +
              '" style="height:40px;position:absolute;top:' + (index * 40) +
              'px"><span class="contact-name">Contact ' + index + '</span></li>';
          }
          body.insertAdjacentHTML('beforeend', html);
        };
        list.addEventListener('scroll', render);
        list.scrollTop = 800;
        render();
      </script>
    `);
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    const result = await discoverConversations(
      page,
      selectors,
      config,
      logger,
      100,
      async () => {},
    );

    expect(result.conversations).toHaveLength(40);
    expect(result.stableEndReached).toBe(true);
    await page.close();
  });

  it('prefers a later authoritative total over an earlier provisional total', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(`
      <ul data-testid="list" data-total="999" style="height:200px;overflow-y:auto">
        ${Array.from(
          { length: 30 },
          (_, index) =>
            `<li class="conversation" data-id="conv-${index}" style="height:40px"><span class="contact-name">Contact ${index}</span></li>`,
        ).join('')}
      </ul>
      <script>
        const list = document.querySelector('[data-testid="list"]');
        list.addEventListener('scroll', () => list.setAttribute('aria-rowcount', '30'));
      </script>
    `);
    const config = loadConfig();
    const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });

    const result = await discoverConversations(
      page,
      selectors,
      config,
      logger,
      100,
      async () => {},
    );

    expect(result.conversations).toHaveLength(30);
    expect(result.reportedTotal).toBe(30);
    expect(result.reportedTotalIsAuthoritative).toBe(true);
    expect(result.stableEndReached).toBe(true);
    await page.close();
  });
});
