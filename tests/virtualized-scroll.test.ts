import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { discoverConversations } from '../src/scraper/conversation-list.js';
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

/**
 * A history that renders only a window of rows around the scroll position and drops the rest —
 * the shape that makes a "jump to the top" strategy lose everything in between.
 */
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

describe('virtualized panels', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => browser.close(), 30_000);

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

    // The fast path jumps to the top; the guard has to notice the unmounting and walk back.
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
            html += '<li class="conversation" data-id="conv-' + index + '" style="position:absolute;height:40px;top:' + (index * 40) + 'px">' +
              '<span class="contact-name">Cliente ' + index + '</span></li>';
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
    expect(result.stableEndReached).toBe(true);
    await page.close();
  }, 60_000);
});
