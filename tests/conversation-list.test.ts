import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import {
  clickLoadMoreConversations,
  discoverConversations,
  openDiscoveredConversation,
} from '../src/scraper/conversation-list.js';
import type { SelectorConfig } from '../src/types.js';

const selectors: SelectorConfig = {
  version: 1,
  calibratedAt: null,
  currentChannel: [],
  conversationList: ['[data-testid="conversation-list"]'],
  conversationCard: ['.conversation-card'],
  loadMoreConversations: ['[data-testid="load-more"]'],
  conversationTitle: ['.conversation-title'],
  channelIndicator: [],
  messageHistory: [],
  messageRow: [],
  messageText: [],
  messageTimestamp: [],
  messageSender: [],
  attachment: [],
  conversationStatus: [],
  assignedAgent: [],
  team: [],
  labels: [],
};

describe('conversation discovery', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => browser.close());

  it('clicks the calibrated Load more control and discovers the appended rows', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <div data-testid="conversation-list" style="height:100px;overflow-y:auto">
        <article class="conversation-card" data-id="one">
          <span class="conversation-title">One</span>
        </article>
        <button data-testid="load-more" onclick="
          this.insertAdjacentHTML(
            'beforebegin',
            '<article class=&quot;conversation-card&quot; data-id=&quot;two&quot;><span class=&quot;conversation-title&quot;>Two</span></article>' +
            '<article class=&quot;conversation-card&quot; data-id=&quot;three&quot;><span class=&quot;conversation-title&quot;>Three</span></article>'
          );
          this.remove();
        ">Load more conversations</button>
      </div>
    `);
    const config = {
      ...loadConfig(),
      DELAY_AFTER_NAVIGATION_MS: 1,
      DELAY_AFTER_SCROLL_MS: 1,
      LOG_LEVEL: 'silent' as const,
    };
    const list = page.locator('[data-testid="conversation-list"]');

    expect(await clickLoadMoreConversations(page, list, selectors, config)).toBe(true);
    expect(await list.locator('.conversation-card').count()).toBe(3);

    // Restore the initial state so the complete discovery path is exercised too.
    await page.setContent(`
      <div data-testid="conversation-list" style="height:100px;overflow-y:auto">
        <article class="conversation-card" data-id="one">
          <span class="conversation-title">One</span>
        </article>
        <button data-testid="load-more" onclick="
          this.insertAdjacentHTML(
            'beforebegin',
            '<article class=&quot;conversation-card&quot; data-id=&quot;two&quot;><span class=&quot;conversation-title&quot;>Two</span></article>' +
            '<article class=&quot;conversation-card&quot; data-id=&quot;three&quot;><span class=&quot;conversation-title&quot;>Three</span></article>'
          );
          this.remove();
        ">Load more conversations</button>
      </div>
    `);
    const snapshots: number[] = [];
    const result = await discoverConversations(
      page,
      selectors,
      config,
      createLogger(config),
      20,
      async (snapshot) => {
        snapshots.push(snapshot.conversations.length);
      },
    );

    expect(result.conversations.map(({ id }) => id)).toEqual(['one', 'two', 'three']);
    expect(result.stableEndReached).toBe(true);
    expect(snapshots).toContain(1);
    expect(snapshots).toContain(3);
    await page.close();
  });

  it('marks discovery incomplete when Load more repeatedly produces no rows', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <div data-testid="conversation-list">
        <article class="conversation-card" data-id="one">
          <span class="conversation-title">One</span>
        </article>
        <button data-testid="load-more">Load more conversations</button>
      </div>
    `);
    const config = {
      ...loadConfig(),
      DELAY_AFTER_NAVIGATION_MS: 1,
      DELAY_AFTER_SCROLL_MS: 1,
      LOG_LEVEL: 'silent' as const,
    };

    const result = await discoverConversations(
      page,
      selectors,
      config,
      createLogger(config),
      20,
      async () => undefined,
    );

    expect(result.conversations).toHaveLength(1);
    expect(result.stableEndReached).toBe(false);
    expect(result.maximumReached).toBe(true);
    await page.close();
  });

  it('stops relocation when a stale Load more control repeatedly produces no rows', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <div data-testid="conversation-list">
        <article class="conversation-card" data-id="one">
          <span class="conversation-title">One</span>
        </article>
        <button
          data-testid="load-more"
          onclick="globalThis.loadMoreClicks = (globalThis.loadMoreClicks || 0) + 1"
        >
          Load more conversations
        </button>
      </div>
    `);
    const config = {
      ...loadConfig(),
      DELAY_AFTER_NAVIGATION_MS: 1,
      DELAY_AFTER_SCROLL_MS: 1,
      LOG_LEVEL: 'silent' as const,
    };

    await expect(
      openDiscoveredConversation(
        page,
        {
          id: 'missing',
          href: null,
          stableAttributes: {},
          contactName: null,
          channelHint: null,
          discoveredAt: new Date(0).toISOString(),
        },
        selectors,
        config,
        10_000,
      ),
    ).rejects.toThrow(/Could not relocate discovered conversation/);
    expect(
      await page.evaluate(() => (globalThis as { loadMoreClicks?: number }).loadMoreClicks),
    ).toBe(3);
    await page.close();
  });
});
