import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { loadCompleteMessageHistory } from '../src/scraper/message-history.js';
import type { SelectorConfig } from '../src/types.js';

const selectors: SelectorConfig = {
  version: 1,
  calibratedAt: null,
  currentChannel: [],
  conversationList: [],
  conversationCard: [],
  loadMoreConversations: [],
  conversationTitle: [],
  channelIndicator: [],
  messageHistory: ['[data-testid="history"]'],
  messageRow: ['.message'],
  messageText: ['.text'],
  messageTimestamp: [],
  messageSender: [],
  attachment: [],
  conversationStatus: [],
  assignedAgent: [],
  team: [],
  labels: [],
};

describe('message history completeness', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => browser.close());

  it('marks a history incomplete when scrolling stalls before reaching the top', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section data-testid="history" style="height:100px;overflow-y:auto">
        <div style="height:1000px">
          <article class="message" data-message-id="visible" style="position:sticky;top:0">
            <div class="text">Visible message</div>
          </article>
        </div>
      </section>
    `);
    const history = page.locator('[data-testid="history"]');
    await history.evaluate((element) => {
      element.scrollTop = 500;
      element.addEventListener('scroll', () => {
        element.scrollTop = 500;
      });
    });
    const config = {
      ...loadConfig(),
      DELAY_AFTER_SCROLL_MS: 1,
      LOG_LEVEL: 'silent' as const,
    };

    const result = await loadCompleteMessageHistory(
      page,
      'conversation-stalled',
      'facebook',
      selectors,
      config,
      createLogger(config),
      20,
    );

    expect(result.complete).toBe(false);
    expect(result.notes).toContain(
      'Message history stopped changing before the oldest edge was reached.',
    );
    await page.close();
  });

  it('marks a stable history complete after verifying the true top twice', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section data-testid="history" style="height:100px;overflow-y:auto">
        <article class="message" data-message-id="only-message">
          <div class="text">Only message</div>
        </article>
      </section>
    `);
    const config = {
      ...loadConfig(),
      DELAY_AFTER_SCROLL_MS: 1,
      LOG_LEVEL: 'silent' as const,
    };

    const result = await loadCompleteMessageHistory(
      page,
      'conversation-complete',
      'facebook',
      selectors,
      config,
      createLogger(config),
      10,
    );

    expect(result.complete).toBe(true);
    expect(result.notes).toEqual([]);
    expect(result.messages).toHaveLength(1);
    await page.close();
  });
});
