import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { advanceHistoryCycle, isFreshRow, isKnownRow } from '../src/scraper/dom-extract.js';
import { buildMessageRecord, inferSenderRole } from '../src/scraper/message-parser.js';
import type { MessageRecord, SelectorConfig } from '../src/types.js';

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
  messageTimestamp: ['.timestamp'],
  messageSender: ['.sender'],
  attachment: ['.attachment'],
  conversationStatus: [],
  assignedAgent: [],
  team: [],
  labels: [],
};

/** Drives the real scraping path: one batched cycle, then pure record building. */
async function readMessages(page: Page, conversationId: string): Promise<MessageRecord[]> {
  const cycle = await advanceHistoryCycle(page, selectors, {
    scroll: 'none',
    quietMs: 60,
    maximumWaitMs: 1_000,
    knownIds: [],
  });
  const rows = (cycle?.rows ?? []).filter(isFreshRow);
  return rows.map((row, index) =>
    buildMessageRecord(row, conversationId, 'facebook', loadConfig(), index),
  );
}

describe('message parser fixture', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => browser.close());

  it('preserves chat text, line breaks, emoji, attachments, roles, and timestamp fallback', async () => {
    const page = await browser.newPage();
    await page.setContent(
      await fs.readFile(path.join(process.cwd(), 'tests', 'fixtures', 'messages.html'), 'utf8'),
    );
    const [first, second] = await readMessages(page, 'conversation-1');

    expect(first?.chat).toBe('Hola, ¿cómo están?\nNecesito ayuda 😊');
    expect(first?.sender_role).toBe('customer');
    expect(first?.timestamp_iso).toBe('2025-01-15T16:30:00.000Z');
    expect(first?.message_id).toBe('m-1');
    expect(second?.sender_role).toBe('agent');
    expect(second?.timestamp_raw).toBe('fecha no interpretable');
    expect(second?.timestamp_iso).toBeNull();
    expect(second?.attachment_names).toEqual(['guia.pdf']);
    expect(second?.attachment_urls).toEqual(['https://example.test/guia.pdf']);
    expect(second?.message_type).toBe('mixed');
    await page.close();
  });

  it('uses left/right bubble position when sender metadata is absent', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(`
      <section data-testid="history" style="position:relative;width:600px;height:240px">
        <article class="message" style="width:100%">
          <div class="text" style="width:160px">Message from contact</div>
        </article>
        <article class="message" style="width:100%">
          <div class="text" style="width:160px;margin-left:440px">Reply from agent</div>
        </article>
      </section>
    `);
    const [contactMessage, agentMessage] = await readMessages(page, 'conversation-geometry');

    expect(contactMessage?.sender_role).toBe('customer');
    expect(agentMessage?.sender_role).toBe('agent');
    await page.close();
  });

  it('returns already-captured rows as bare ids so long histories are not re-sent', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section data-testid="history">
        <article class="message" data-message-id="m-1"><div class="text">Primero</div></article>
        <article class="message" data-message-id="m-2"><div class="text">Segundo</div></article>
        <article class="message"><div class="text">Sin identificador</div></article>
      </section>
    `);

    const first = await advanceHistoryCycle(page, selectors, {
      scroll: 'none',
      quietMs: 60,
      maximumWaitMs: 1_000,
      knownIds: [],
    });
    expect(first?.rows).toHaveLength(3);
    expect(first?.rows.every(isFreshRow)).toBe(true);

    const second = await advanceHistoryCycle(page, selectors, {
      scroll: 'none',
      quietMs: 60,
      maximumWaitMs: 1_000,
      knownIds: ['m-1', 'm-2'],
    });
    expect(second?.rows).toHaveLength(3);
    // The two known rows collapse to ids; the row without a stable id still carries its text,
    // because only the page can tell which rows the scraper already holds by identity.
    expect(second?.rows.filter(isKnownRow).map((row) => row.knownId)).toEqual(['m-1', 'm-2']);
    const fresh = second?.rows.filter(isFreshRow) ?? [];
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.text).toBe('Sin identificador');
    // The whole point: the reply shrinks when nothing new has loaded.
    expect(JSON.stringify(second?.rows).length).toBeLessThan(
      JSON.stringify(first?.rows).length / 2,
    );
    await page.close();
  });

  it('does not mistake a customer name containing “Agent” for an agent role', () => {
    expect(inferSenderRole('', 'Agent Smith', 0.2)).toBe('customer');
    expect(inferSenderRole('', 'Agent', null)).toBe('agent');
  });

  it('prefers semantic timestamps and resolves relative attachment URLs', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <base href="https://example.test/cases/42/">
      <section data-testid="history">
        <article class="message" data-direction="incoming">
          <div class="text">See the attached file</div>
          <time class="timestamp" datetime="2025-02-03T04:05:06Z">04:05</time>
          <a class="attachment" href="files/guide.pdf">Download</a>
        </article>
      </section>
    `);
    const [message] = await readMessages(page, 'conversation-semantic');

    expect(message?.timestamp_raw).toBe('2025-02-03T04:05:06Z');
    expect(message?.timestamp_iso).toBe('2025-02-03T04:05:06.000Z');
    expect(message?.attachment_urls).toEqual(['https://example.test/cases/42/files/guide.pdf']);
    expect(message?.attachment_names).toEqual(['guide.pdf']);
    await page.close();
  });

  it('skips rows that are hidden and joins every visible text node in a row', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section data-testid="history">
        <article class="message" data-message-id="visible">
          <div class="text">First line</div>
          <div class="text">Second line</div>
          <div class="text" style="display:none">Hidden draft</div>
        </article>
        <article class="message" data-message-id="hidden" style="display:none">
          <div class="text">Should not be scraped</div>
        </article>
      </section>
    `);
    const messages = await readMessages(page, 'conversation-visibility');

    expect(messages).toHaveLength(1);
    expect(messages[0]?.message_id).toBe('visible');
    expect(messages[0]?.chat).toBe('First line\nSecond line');
    await page.close();
  });
});
