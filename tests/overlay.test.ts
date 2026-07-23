import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  clearExportMark,
  flashCapturedMessages,
  markExportTarget,
  openExportMonitor,
  openPersistentPrompt,
  showOverlayDialog,
} from '../src/browser/overlay.js';
import { initialMonitorState, RunProgress } from '../src/export/run-progress.js';

const dialogPanel = '[data-intertel-calibration-dialog="true"]';
const promptPanel = '[data-intertel-prompt="true"]';
const monitorPanel = '[data-intertel-export-monitor="true"]';
const overlayHost = '[data-intertel-overlay]';

function openDialog(page: Page, title: string): Promise<'start'> {
  return showOverlayDialog<'start'>(page, {
    title,
    note: 'Open one conversation so its messages are visible.',
    badge: 'SETUP',
    buttons: [{ label: 'Start calibration', action: 'start', kind: 'primary' }],
  });
}

async function dragPanelTo(page: Page, x: number, y: number): Promise<void> {
  const head = page.locator(`${overlayHost} [data-role="head"]`);
  const box = await head.boundingBox();
  if (!box) throw new Error('The panel header is not visible.');
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.up();
}

describe('browser overlay panel', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => browser.close());

  it('minimizes to its header and expands again without losing the actions', async () => {
    const page = await browser.newPage();
    await page.setContent('<main>Intertel</main>');
    const action = openDialog(page, 'Prepare Intertel for calibration');
    const panel = page.locator(dialogPanel);
    await panel.waitFor({ state: 'visible' });
    const startButton = page.getByRole('button', { name: 'Start calibration' });
    expect(await panel.getAttribute('data-minimized')).toBe('false');

    await page.getByRole('button', { name: 'Minimize panel' }).click();
    expect(await panel.getAttribute('data-minimized')).toBe('true');
    expect(await startButton.isVisible()).toBe(false);

    await page.getByRole('button', { name: 'Expand panel' }).click();
    expect(await panel.getAttribute('data-minimized')).toBe('false');
    expect(await startButton.isVisible()).toBe(true);

    await startButton.click();
    expect(await action).toBe('start');
    expect(await page.locator(overlayHost).count()).toBe(0);
    await page.close();
  });

  it('keeps the position the operator dragged the panel to for the next panel', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent('<main>Intertel</main>');
    const first = openDialog(page, 'Prepare Intertel for calibration');
    await page.locator(dialogPanel).waitFor({ state: 'visible' });
    await dragPanelTo(page, 240, 360);
    const moved = await page.locator(overlayHost).boundingBox();
    expect(moved?.x).toBeGreaterThan(0);
    expect(moved?.x).toBeLessThan(640);
    await page.getByRole('button', { name: 'Start calibration' }).click();
    await first;

    const second = openDialog(page, 'Review: selected element');
    await page.locator(dialogPanel).waitFor({ state: 'visible' });
    const reopened = await page.locator(overlayHost).boundingBox();
    expect(reopened?.x).toBeCloseTo(moved?.x ?? -1, 0);
    expect(reopened?.y).toBeCloseTo(moved?.y ?? -1, 0);
    await page.getByRole('button', { name: 'Start calibration' }).click();
    await second;
    await page.close();
  });

  it('re-mounts the persistent prompt after navigation and resolves the clicked action', async () => {
    const page = await browser.newPage();
    await page.setContent('<main>Login</main>');
    const prompt = await openPersistentPrompt<'continue'>(page, {
      badge: 'SIGN IN',
      title: 'Sign in to Intertel',
      note: 'Complete the login in this window.',
      buttons: [{ label: 'Save session and continue', action: 'continue', kind: 'primary' }],
    });
    await page.locator(promptPanel).waitFor({ state: 'visible' });

    await page.setContent('<main>Authenticated application</main>');
    await page.locator(promptPanel).waitFor({ state: 'visible', timeout: 5_000 });

    await page.getByRole('button', { name: 'Save session and continue' }).click();
    expect(await prompt.action).toBe('continue');
    await prompt.dismiss();
    expect(await page.locator(overlayHost).count()).toBe(0);
    await page.close();
  });

  it('stops re-mounting a dismissed prompt on later navigations', async () => {
    const page = await browser.newPage();
    await page.setContent('<main>Login</main>');
    const prompt = await openPersistentPrompt<'continue'>(page, {
      title: 'Sign in to Intertel',
      buttons: [{ label: 'Save session and continue', action: 'continue', kind: 'primary' }],
    });
    await page.locator(promptPanel).waitFor({ state: 'visible' });
    await prompt.dismiss();
    await page.setContent('<main>Authenticated application</main>');
    expect(await page.locator(overlayHost).count()).toBe(0);
    await page.close();
  });

  it('keeps a tall guidance card inside a short viewport with scrollable content', async () => {
    const page = await browser.newPage({ viewport: { width: 500, height: 280 } });
    await page.setContent('<main>Intertel</main>');
    const action = showOverlayDialog<'done'>(page, {
      title: 'Long calibration guidance',
      note: Array.from({ length: 20 }, (_, index) => `Instruction ${index + 1}`).join('\n'),
      buttons: [{ label: 'Done', action: 'done', kind: 'primary' }],
    });
    const host = page.locator(overlayHost);
    await host.waitFor({ state: 'visible' });
    const box = await host.boundingBox();

    expect((box?.y ?? 999) + (box?.height ?? 999)).toBeLessThanOrEqual(280);
    const content = host.locator('[data-role="content"]');
    expect(await content.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
      true,
    );

    await page.getByRole('button', { name: 'Done' }).click();
    await action;
    await page.close();
  });

  it('clears and restores the dashed selection outlines on request', async () => {
    const page = await browser.newPage();
    await page.setContent('<div data-testid="row" style="outline: 1px solid red">Row</div>');
    const target = page.locator('[data-testid="row"]');
    const action = showOverlayDialog<'accept'>(page, {
      title: 'Review: one complete row',
      selector: '[data-testid="row"]',
      buttons: [{ label: 'Keep selection', action: 'accept', kind: 'primary' }],
    });
    await page.locator(dialogPanel).waitFor({ state: 'visible' });
    const outline = () => target.evaluate((element) => element.style.outline);
    expect(await outline()).toContain('dashed');

    await page.getByRole('button', { name: 'Unselect highlight' }).click();
    expect(await outline()).toBe('red solid 1px');
    expect(await page.locator(dialogPanel).innerText()).toContain('Outlines cleared');

    await page.getByRole('button', { name: 'Show highlight again' }).click();
    expect(await outline()).toContain('dashed');

    // Whatever the toggle state, resolving the dialog restores the page's own styles.
    await page.getByRole('button', { name: 'Keep selection' }).click();
    expect(await action).toBe('accept');
    expect(await outline()).toBe('red solid 1px');
    expect(await page.locator(overlayHost).count()).toBe(0);
    await page.close();
  });

  it('mirrors export progress, counters and logs, and survives a navigation', async () => {
    const page = await browser.newPage();
    await page.setContent('<main>Intertel</main>');
    const progress = new RunProgress();
    const monitor = await openExportMonitor(page, initialMonitorState());
    progress.attach(monitor);

    await progress.planned(4);
    await progress.startConversation(0, 'Juan Pérez', 'conv-0');
    progress.log({ time: '2025-01-03T14:00:05.000Z', level: 'warn', message: 'Retrying scrape' });
    await progress.finishConversation('completed', 12);
    await progress.wroteWorkbook(1, 12);

    const panel = page.locator(monitorPanel);
    await panel.waitFor({ state: 'visible' });
    await expectEventually(async () => (await panel.innerText()).includes('1 / 4 conversations'));
    const text = await panel.innerText();
    expect(text).toContain('Juan Pérez');
    expect(text).toContain('12 msgs');
    expect(text).toContain('intertel-facebook-export.xlsx');
    expect(text).toContain('Retrying scrape');
    expect(await panel.locator('.tile').count()).toBe(4);
    expect(await panel.locator('.log-line[data-level="warn"]').count()).toBe(1);

    // The meter is a row of discrete cells; a quarter of them are lit at 1 of 4.
    const cells = await panel.locator('.meter i').count();
    const lit = await panel.locator('.meter i[data-on="true"]').count();
    expect(cells).toBeGreaterThan(20);
    expect(lit).toBe(Math.round(cells / 4));
    // Exactly one leading cell carries the pulse.
    expect(await panel.locator('.meter i[data-head="true"]').count()).toBe(1);

    await page.setContent('<main>Reloaded</main>');
    await page.locator(monitorPanel).waitFor({ state: 'visible', timeout: 5_000 });
    expect(await page.locator(monitorPanel).innerText()).toContain('Juan Pérez');

    await monitor.dismiss();
    expect(await page.locator(overlayHost).count()).toBe(0);
    await page.close();
  });

  it('streams the messages being captured, newest last, with their speaker role', async () => {
    const page = await browser.newPage();
    await page.setContent('<main>Intertel</main>');
    const progress = new RunProgress();
    const monitor = await openExportMonitor(page, initialMonitorState());
    progress.attach(monitor);
    await progress.planned(2);
    await progress.startConversation(0, 'Juan Pérez', 'conv-0');

    const messages = [
      { role: 'customer' as const, chat: 'Hola 😊 buenos días' },
      { role: 'agent' as const, chat: 'Claro que sí, tenemos espacio' },
    ].map((entry, index) => ({
      conversation_id: 'conv-0',
      message_id: `m-${index}`,
      message_index: index,
      channel: 'facebook',
      sender_role: entry.role,
      sender_name: null,
      timestamp_raw: null,
      timestamp_iso: new Date(Date.UTC(2025, 0, 3, 14, index)).toISOString(),
      chat: entry.chat,
      message_type: 'text' as const,
      attachment_urls: [],
      attachment_names: [],
      is_internal_note: false,
      scraped_at: '2025-01-03T15:00:00.000Z',
      scrape_status: 'completed' as const,
    }));
    await progress.capturing(messages);

    const panel = page.locator(monitorPanel);
    await panel.waitFor({ state: 'visible' });
    await expectEventually(async () => (await panel.locator('.stream-row').count()) === 2);
    const rows = panel.locator('.stream-row');
    expect(await rows.nth(0).getAttribute('data-role')).toBe('customer');
    expect(await rows.nth(1).getAttribute('data-role')).toBe('agent');
    expect(await rows.nth(0).innerText()).toContain('Hola 😊 buenos días');
    // The caption is uppercased by the stylesheet, so compare case-insensitively.
    expect((await panel.innerText()).toLowerCase()).toContain('2 messages in this chat');

    // Opening the next conversation clears the previous chat's stream.
    await progress.startConversation(1, 'Ana López', 'conv-1');
    await expectEventually(async () => (await panel.locator('.stream-row').count()) === 0);
    await monitor.dismiss();
    await page.close();
  });

  it('lays the footer out as whole rows instead of scattering the buttons', async () => {
    const page = await browser.newPage({ viewport: { width: 420, height: 700 } });
    await page.setContent('<main>Intertel</main>');
    const action = showOverlayDialog<'accept'>(page, {
      title: 'Review: one complete row',
      selector: 'main',
      buttons: [
        { label: '← Previous step', action: 'accept', kind: 'secondary' },
        { label: 'Clear / unselect', action: 'accept', kind: 'warning' },
        { label: 'Discard and retry', action: 'accept', kind: 'warning' },
        { label: 'Keep and go next →', action: 'accept', kind: 'primary' },
      ],
    });
    const panel = page.locator(dialogPanel);
    await panel.waitFor({ state: 'visible' });

    // The highlight toggle is a tool, not a decision, so it never sits in the action row.
    expect(await panel.locator('[data-role="tools"] .btn').count()).toBe(1);
    expect(await panel.locator('[data-role="actions"] .btn').count()).toBe(4);

    const boxes = await panel.locator('[data-role="actions"] .btn').evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
          width: Math.round(rect.width),
        };
      }),
    );
    // Two tidy rows of two, every button the same width, left edges shared down each column.
    expect(new Set(boxes.map(({ width }) => width)).size).toBe(1);
    expect(new Set(boxes.map(({ top }) => top)).size).toBe(2);
    expect(boxes[0]?.left).toBe(boxes[2]?.left);
    expect(boxes[1]?.left).toBe(boxes[3]?.left);

    await page.getByRole('button', { name: 'Keep and go next →' }).click();
    await action;
    await page.close();
  });

  it('outlines the row being exported and restores the page styles afterwards', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <li data-id="a" style="background-color: rgb(255, 255, 255)">First</li>
      <li data-id="b">Second</li>
    `);
    const first = page.locator('[data-id="a"]');
    const second = page.locator('[data-id="b"]');

    await markExportTarget(page, first);
    expect(await first.evaluate((element) => element.style.outline)).toContain('rgb(79, 141, 247)');
    expect(await first.getAttribute('data-intertel-exporting')).toBe('true');

    // Moving to the next conversation releases the previous row.
    await markExportTarget(page, second);
    expect(await first.evaluate((element) => element.style.outline)).toBe('');
    expect(await first.evaluate((element) => element.style.backgroundColor)).toBe(
      'rgb(255, 255, 255)',
    );
    expect(await second.getAttribute('data-intertel-exporting')).toBe('true');

    await clearExportMark(page);
    expect(await page.locator('[data-intertel-exporting]').count()).toBe(0);
    await page.close();
  });

  it('washes the message rows as they are captured and cleans up afterwards', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section data-testid="history">
        <article class="message">One</article>
        <article class="message">Two</article>
      </section>
    `);
    const selectors = {
      messageHistory: ['[data-testid="history"]'],
      messageRow: ['.message'],
    } as unknown as Parameters<typeof flashCapturedMessages>[1];

    await flashCapturedMessages(page, selectors);
    expect(await page.locator('[data-intertel-captured]').count()).toBe(2);
    expect(await page.locator('#intertel-capture-style').count()).toBe(1);

    await clearExportMark(page);
    expect(await page.locator('[data-intertel-captured]').count()).toBe(0);
    expect(await page.locator('#intertel-capture-style').count()).toBe(0);
    await page.close();
  });
});

async function expectEventually(check: () => Promise<boolean>, timeout = 3_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Condition was not met before the timeout.');
}
