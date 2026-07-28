import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { loadCompleteMessageHistory } from '../src/scraper/message-history.js';
import { downloadAttachments } from '../src/scraper/attachment-parser.js';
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

  it('preserves identical messages when the UI exposes their global positions', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section data-testid="history" style="height:100px;overflow-y:auto">
        <article class="message" aria-posinset="1">
          <div class="text">Repeated message</div>
        </article>
        <article class="message" aria-posinset="2">
          <div class="text">Repeated message</div>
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
      'conversation-identical',
      'facebook',
      selectors,
      config,
      createLogger(config),
      10,
    );

    expect(result.complete).toBe(true);
    expect(result.messages).toHaveLength(2);
    expect(result.messages.map(({ message_id }) => message_id)).toEqual([
      'position:1',
      'position:2',
    ]);
    await page.close();
  });

  it('preserves simultaneously rendered identical fallback messages', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section data-testid="history" style="height:100px;overflow-y:auto">
        <article class="message"><div class="text">Repeated fallback</div></article>
        <article class="message"><div class="text">Repeated fallback</div></article>
      </section>
    `);
    const config = {
      ...loadConfig(),
      DELAY_AFTER_SCROLL_MS: 1,
      LOG_LEVEL: 'silent' as const,
    };

    const result = await loadCompleteMessageHistory(
      page,
      'conversation-fallback-identical',
      'facebook',
      selectors,
      config,
      createLogger(config),
      10,
    );

    expect(result.messages).toHaveLength(2);
    expect(new Set(result.messages.map(({ message_id }) => message_id)).size).toBe(2);
    await page.close();
  });

  it('starts from the newest edge when the panel was left at the top', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section data-testid="history" style="height:120px;overflow-y:auto;position:relative">
        <div id="message-body" style="height:1200px;position:relative"></div>
      </section>
      <script>
        const history = document.querySelector('[data-testid="history"]');
        const body = document.querySelector('#message-body');
        const render = () => {
          const first = Math.max(0, Math.min(24, Math.floor(history.scrollTop / 40) - 2));
          for (const node of body.querySelectorAll('.message')) node.remove();
          let html = '';
          for (let index = first; index < first + 6; index += 1) {
            html += '<article class="message" data-message-id="m-' + index +
              '" style="position:absolute;height:40px;top:' + (index * 40) +
              'px"><div class="text">Message ' + index + '</div></article>';
          }
          body.insertAdjacentHTML('beforeend', html);
        };
        render();
        history.addEventListener('scroll', render);
      </script>
    `);
    const config = {
      ...loadConfig(),
      DELAY_AFTER_SCROLL_MS: 1,
      LOG_LEVEL: 'silent' as const,
    };

    const result = await loadCompleteMessageHistory(
      page,
      'conversation-started-at-top',
      'facebook',
      selectors,
      config,
      createLogger(config),
      100,
    );

    expect(result.complete).toBe(true);
    expect(result.messages).toHaveLength(30);
    expect(result.messages[0]!.message_id).toBe('m-0');
    expect(result.messages.at(-1)!.message_id).toBe('m-29');
    await page.close();
  });

  it('reports attachment URLs that cannot be downloaded instead of silently ignoring them', async () => {
    const page = await browser.newPage();
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-attachments-'));
    try {
      const result = await downloadAttachments(page, directory, 'attachment-failure-test', [
        'blob:unavailable',
      ]);

      expect(result).toEqual({ requested: 1, available: 0, failed: 1 });
    } finally {
      await page.close();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});
