import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateCriticalSelectors } from '../src/calibration/selector-validator.js';
import {
  classifyChannel,
  readVisibleChannelEvidence,
} from '../src/calibration/channel-detector.js';
import type { SelectorConfig } from '../src/types.js';

const selectors: SelectorConfig = {
  version: 1,
  calibratedAt: null,
  currentChannel: ['[data-testid="current-channel"]'],
  conversationList: ['ul.conversation-panel'],
  conversationCard: ['li.conversation-card'],
  loadMoreConversations: [],
  conversationTitle: ['h1.conversation-title'],
  channelIndicator: ['[data-testid="channel-indicator"]'],
  messageHistory: ['section.message-history'],
  messageRow: ['article.message-row'],
  messageText: ['div.message-text'],
  messageTimestamp: [],
  messageSender: [],
  attachment: [],
  conversationStatus: [],
  assignedAgent: [],
  team: [],
  labels: [],
};

describe('Facebook view readiness', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => browser.close());

  it('fails on the base app view and succeeds after Facebook navigation', async () => {
    const page = await browser.newPage();
    await page.setContent('<main>Application home</main>');
    await expect(validateCriticalSelectors(page, selectors)).rejects.toThrow(/currentChannel/);

    await page.setContent(`
      <nav data-testid="current-channel">Facebook</nav>
      <ul class="conversation-panel">
        <li class="conversation-card">Conversation</li>
      </ul>
      <h1 class="conversation-title">Open conversation</h1>
      <span data-testid="channel-indicator">Messenger</span>
      <section class="message-history">
        <article class="message-row"><div class="message-text">Message</div></article>
      </section>
    `);

    await expect(validateCriticalSelectors(page, selectors)).resolves.toMatchObject({
      conversationList: 1,
      messageHistory: 1,
    });
    await page.close();
  });

  it('reads every visible match instead of trusting the first generic match', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <span class="badge">3</span>
      <span class="badge" style="display:none">WhatsApp</span>
      <span class="badge" aria-label="Facebook Messenger">7</span>
    `);
    const evidence = await readVisibleChannelEvidence(page, ['span.badge']);
    expect(classifyChannel(...evidence)).toBe('messenger');
    await page.close();
  });

  it('ignores hidden stale matches and uses a visible fallback selector', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <nav data-testid="current-channel">Facebook</nav>
      <ul class="stale-list" style="display:none">
        <li class="stale-card">Hidden conversation</li>
      </ul>
      <ul class="conversation-panel">
        <li class="conversation-card">Visible conversation</li>
      </ul>
      <h1 class="conversation-title">Open conversation</h1>
      <section class="message-history">
        <article class="message-row"><div class="message-text">Visible message</div></article>
      </section>
    `);
    const withStaleFallbacks: SelectorConfig = {
      ...selectors,
      conversationList: ['.stale-list', '.conversation-panel'],
      conversationCard: ['.stale-card', '.conversation-card'],
    };

    await expect(validateCriticalSelectors(page, withStaleFallbacks)).resolves.toMatchObject({
      conversationList: 1,
      conversationCard: 1,
    });
    await page.close();
  });

  it('rejects lookalike conversation rows that are outside the calibrated list', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <nav data-testid="current-channel">Facebook</nav>
      <article class="conversation-card">Unrelated card outside the inbox</article>
      <ul class="conversation-panel"><li class="placeholder">No matching row</li></ul>
      <h1 class="conversation-title">Open conversation</h1>
      <section class="message-history">
        <article class="message-row"><div class="message-text">Message</div></article>
      </section>
    `);

    await expect(
      validateCriticalSelectors(page, {
        ...selectors,
        conversationCard: ['.conversation-card'],
      }),
    ).rejects.toThrow(/conversationCard/);
    await page.close();
  });
});
