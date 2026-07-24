import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyChannel } from '../src/calibration/channel-detector.js';
import { deduplicateMessages } from '../src/scraper/message-parser.js';
import { detectOpenConversationChannel } from '../src/scraper/conversation-scraper.js';
import type { DiscoveredConversation, SelectorConfig } from '../src/types.js';
import { fixtureRawConversation } from './fixtures.js';

const channelSelectors = {
  currentChannel: ['.channel-tab'],
  channelIndicator: ['.channel-pill'],
} as unknown as SelectorConfig;

const discovered = (channelHint: string | null): DiscoveredConversation => ({
  id: 'conversation-1',
  href: null,
  stableAttributes: {},
  contactName: 'Contact',
  previewText: null,
  occurrence: 0,
  channelHint,
  discoveredAt: '2025-01-01T00:00:00.000Z',
});

describe('deduplication and channel safeguards', () => {
  it('deduplicates messages without losing their chat text', () => {
    const message = fixtureRawConversation().messages[0]!;

    const result = deduplicateMessages([message, { ...message }]);
    expect(result.messages).toHaveLength(1);
    expect(result.duplicatesRemoved).toBe(1);
    expect(result.messages[0]!.chat).toBe(message.chat);
  });
  it('classifies every supported channel, not only Facebook', () => {
    expect(classifyChannel('Facebook')).toBe('facebook');
    expect(classifyChannel('Facebook Messenger')).toBe('messenger');
    expect(classifyChannel('Messenger')).toBe('messenger');
    expect(classifyChannel('WhatsApp')).toBe('whatsapp');
    expect(classifyChannel('https://wa.me/521555')).toBe('whatsapp');
    expect(classifyChannel('Instagram')).toBe('instagram');
    expect(classifyChannel('Telegram')).toBe('telegram');
    expect(classifyChannel('SMS')).toBe('sms');
    expect(classifyChannel('Correo')).toBe('email');
    expect(classifyChannel('Live chat')).toBe('webchat');
    expect(classifyChannel('Unknown inbox')).toBe('unknown');
  });

  it('does not read a channel out of surrounding markup', () => {
    for (const noise of [
      'config sidebar-right',
      'Original message',
      'signal strength',
      'badge badge-primary 3',
    ]) {
      expect(classifyChannel(noise)).toBe('unknown');
    }
  });

  describe('per-conversation channel in a unified inbox', () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch({ headless: true });
    });
    afterAll(async () => browser.close());

    it("trusts the conversation's own badge over the section tab", async () => {
      const page = await browser.newPage();
      await page.setContent(
        '<nav class="channel-tab">Facebook</nav><span class="channel-pill">WhatsApp</span>',
      );
      expect(await detectOpenConversationChannel(page, discovered(null), channelSelectors)).toBe(
        'whatsapp',
      );
      await page.close();
    });

    it('falls back to the discovery hint, then to the section tab', async () => {
      const page = await browser.newPage();
      await page.setContent('<nav class="channel-tab">Facebook</nav>');
      expect(
        await detectOpenConversationChannel(page, discovered('Telegram'), channelSelectors),
      ).toBe('telegram');
      expect(await detectOpenConversationChannel(page, discovered(null), channelSelectors)).toBe(
        'facebook',
      );
      await page.close();
    });

    it('ignores channel badges that live inside the conversation list', async () => {
      const page = await browser.newPage();
      const listSelectors = {
        currentChannel: ['.channel-tab'],
        channelIndicator: ['.channel-pill'],
        conversationList: ['[data-testid="list"]'],
      } as unknown as SelectorConfig;
      await page.setContent(
        '<ul data-testid="list"><li><span class="channel-pill">WhatsApp</span></li></ul>' +
          '<nav class="channel-tab">Facebook</nav>',
      );
      expect(await detectOpenConversationChannel(page, discovered('Telegram'), listSelectors)).toBe(
        'telegram',
      );
      await page.close();
    });

    it('reads a stable channel even while the list re-renders on a timer', async () => {
      const page = await browser.newPage();
      const listSelectors = {
        currentChannel: ['.channel-tab'],
        channelIndicator: ['.channel-pill'],
        conversationList: ['[data-testid="list"]'],
      } as unknown as SelectorConfig;
      await page.setContent(`
        <ul data-testid="list"></ul>
        <nav class="channel-tab">Todos</nav>
        <script>
          const list = document.querySelector('[data-testid="list"]');
          const channels = ['WhatsApp', 'Facebook', 'Telegram', 'Instagram'];
          let tick = 0;
          const render = () => {
            let html = '';
            for (let i = 0; i < 30; i += 1) {
              const c = channels[(i + tick) % 4];
              html += '<li><span class="channel-pill">' + c + '</span></li>';
            }
            list.innerHTML = html;
            tick += 1;
          };
          render();
          setInterval(render, 5);
        </script>
      `);
      // The section tab is "Todos" (unknown) and the only badges are inside the
      // list, so the correct answer is always the discovery hint, never a badge
      // grabbed mid-re-render.
      for (let i = 0; i < 25; i += 1) {
        expect(
          await detectOpenConversationChannel(page, discovered('Instagram'), listSelectors),
        ).toBe('instagram');
      }
      await page.close();
    });
  });
});
