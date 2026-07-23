import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installPicker, showCalibrationDialog, targets } from '../src/calibration/calibrator.js';
import type { SketchNode } from '../src/browser/overlay.js';

function countHighlights(nodes: SketchNode[]): number {
  return nodes.reduce(
    (total, node) => total + (node.target === true ? 1 : 0) + countHighlights(node.children ?? []),
    0,
  );
}

describe('calibration selector picker', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => browser.close(), 30_000);

  it('runs as a self-contained page script under tsx and returns reusable selectors', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <button data-testid="channel-picker" class="channel control">Facebook</button>
    `);

    const resultPromise = installPicker(page, 'Pick the channel', false);
    await page.locator('[data-intertel-calibration-guide="true"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="channel-picker"]').click();
    const result = await resultPromise;

    expect(result.selectors[0]).toBe('button[data-testid="channel-picker"]');
    expect(result.action).toBe('select');
    expect(result.count).toBe(1);
    expect(await page.getByText('Pick the channel').count()).toBe(0);
    await page.close();
  });

  it('uses attribute-existence selectors for repeatable rows', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <article data-id="one" class="conversation-card">One</article>
      <article data-id="two" class="conversation-card">Two</article>
    `);

    const resultPromise = installPicker(page, 'Pick a row', true);
    await page.locator('[data-intertel-calibration-guide="true"]').waitFor({ state: 'visible' });
    await page.locator('[data-id="one"]').click();
    const result = await resultPromise;

    expect(result.selectors[0]).toBe('article[data-id]');
    expect(result.action).toBe('select');
    expect(result.count).toBe(2);
    await page.close();
  });

  it('removes selected/left/right state classes from repeatable row selectors', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <div class="conversation active left">Selected contact</div>
      <div class="conversation right">Other contact</div>
      <div class="conversation unread right">Third contact</div>
    `);

    const resultPromise = installPicker(page, 'Pick a conversation row', true);
    await page.locator('[data-intertel-calibration-guide="true"]').waitFor({ state: 'visible' });
    await page.getByText('Selected contact').click();
    const result = await resultPromise;

    expect(result.selectors[0]).toBe('div.conversation');
    expect(result.count).toBe(3);
    await page.close();
  });

  it('gives every calibration step a diagram with exactly one highlighted target', () => {
    for (const target of targets) {
      expect(target.sketch.length, target.key).toBeGreaterThan(0);
      expect(countHighlights(target.sketch), target.key).toBe(1);
    }
  });

  it('shows step progress, a target diagram, click guidance, and avoid guidance', async () => {
    const page = await browser.newPage();
    await page.setContent('<section data-testid="list-panel">Conversation list</section>');

    const resultPromise = installPicker(page, 'Click the list panel', false, {
      step: 2,
      total: 16,
      title: 'Entire conversation-list panel',
      click: 'Click blank background inside the list.',
      avoid: 'Do not click one conversation row.',
      sketch: [
        {
          kind: 'frame',
          label: 'Conversation list',
          target: true,
          children: [{ kind: 'row', children: [{ kind: 'line', width: 'lg' }] }],
        },
      ],
      optional: false,
    });
    const guide = page.locator('[data-intertel-calibration-guide="true"]');
    await guide.waitFor({ state: 'visible' });
    const guideText = await guide.innerText();
    expect(guideText).toContain('STEP 2 OF 16 · REQUIRED');
    expect(guideText).toContain('Entire conversation-list panel');
    expect(guideText).toContain('✓ CLICK: Click blank background inside the list.');
    expect(guideText).toContain('✕ AVOID: Do not click one conversation row.');

    // The diagram is drawn as real boxes: the frame carries the highlight and the CLICK marker.
    const highlighted = guide.locator('[data-sketch-target="true"]');
    expect(await highlighted.count()).toBe(1);
    expect(await highlighted.getAttribute('class')).toContain('sk-frame');
    expect(await guide.locator('.sk-mark').innerText()).toBe('CLICK');
    expect(await guide.locator('.sk-line').count()).toBe(1);

    await page.locator('[data-testid="list-panel"]').click();
    await resultPromise;
    await page.close();
  });

  it('selects the enclosing scroll panel when a child row is clicked', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <ul data-testid="conversation-list" style="height: 50px; overflow-y: auto; margin-top: 300px">
        <li data-id="one" style="height: 50px">First conversation</li>
        <li data-id="two" style="height: 50px">Second conversation</li>
      </ul>
    `);

    const resultPromise = installPicker(
      page,
      'Click any conversation row',
      false,
      undefined,
      'scroll-container',
    );
    await page.locator('[data-intertel-calibration-guide="true"]').waitFor({ state: 'visible' });
    await page.locator('[data-id="one"]').click();
    const result = await resultPromise;

    expect(result.selectors[0]).toBe('ul[data-testid="conversation-list"]');
    expect(result.count).toBe(1);
    await page.close();
  });

  it('selects the whole Load more control when its nested label is clicked', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <button data-testid="load-more"><span>Load more conversations</span></button>
    `);

    const resultPromise = installPicker(
      page,
      'Click Load more conversations',
      false,
      undefined,
      'interactive-control',
    );
    await page.locator('[data-intertel-calibration-guide="true"]').waitFor({ state: 'visible' });
    await page.getByText('Load more conversations', { exact: true }).click();
    const result = await resultPromise;

    expect(result.selectors[0]).toBe('button[data-testid="load-more"]');
    expect(result.count).toBe(1);
    await page.close();
  });

  it('makes the Load more selector unique when nearby controls share its classes', async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <section>
        <button class="inbox-action"><span>Archive selected</span></button>
        <button class="inbox-action"><span>Load more conversations</span></button>
        <button class="inbox-action"><span>Filter conversations</span></button>
      </section>
    `);

    const resultPromise = installPicker(
      page,
      'Click Load more conversations',
      false,
      undefined,
      'interactive-control',
    );
    await page.locator('[data-intertel-calibration-guide="true"]').waitFor({ state: 'visible' });
    await page.getByText('Load more conversations', { exact: true }).click();
    const result = await resultPromise;

    expect(result.count).toBe(1);
    expect(await page.locator(result.selectors[0]!).innerText()).toContain(
      'Load more conversations',
    );
    expect(await page.locator(result.selectors[0]!).count()).toBe(1);
    await page.close();
  });

  it('supports Back and Skip directly from the browser guide', async () => {
    const page = await browser.newPage();
    await page.setContent('<main>Intertel</main>');
    const backPromise = installPicker(page, 'Pick something', false, {
      step: 2,
      total: 16,
      title: 'A required step',
      click: 'Pick something',
      avoid: 'Avoid something else',
      sketch: [{ kind: 'frame', label: 'Intertel', children: [{ kind: 'line' }] }],
      optional: false,
    });
    await page.getByRole('button', { name: '← Back' }).click();
    expect((await backPromise).action).toBe('back');

    const skipPromise = installPicker(page, 'Optional item', false, {
      step: 10,
      total: 16,
      title: 'An optional step',
      click: 'Pick it if present',
      avoid: 'Do not invent it',
      sketch: [{ kind: 'frame', label: 'Intertel', children: [{ kind: 'line' }] }],
      optional: true,
    });
    await page.getByRole('button', { name: 'Skip this optional step' }).click();
    expect((await skipPromise).action).toBe('skip');
    await page.close();
  });

  it('supports selection-review actions in Chromium', async () => {
    const page = await browser.newPage();
    await page.setContent('<div data-testid="selected">Selected element</div>');
    const confirmationPromise = showCalibrationDialog(page, {
      title: 'Review selection',
      body: 'Check the cyan outline.',
      selector: '[data-testid="selected"]',
      buttons: [
        { label: 'Previous', action: 'back', kind: 'secondary' },
        { label: 'Try again', action: 'retry', kind: 'warning' },
        { label: 'Keep', action: 'accept', kind: 'primary' },
      ],
    });
    expect(
      await page.locator('[data-testid="selected"]').evaluate((element) => element.style.outline),
    ).toContain('dashed');
    await page.getByRole('button', { name: 'Try again' }).click();
    expect(await confirmationPromise).toBe('retry');

    const clearPromise = showCalibrationDialog(page, {
      title: 'Saved selection',
      body: 'Clear only this step.',
      buttons: [
        { label: 'Clear / unselect', action: 'clear', kind: 'warning' },
        { label: 'Next step →', action: 'next', kind: 'primary' },
      ],
    });
    await page.getByRole('button', { name: 'Clear / unselect' }).click();
    expect(await clearPromise).toBe('clear');

    const nextPromise = showCalibrationDialog(page, {
      title: 'Saved selection',
      body: 'Keep this selection.',
      buttons: [{ label: 'Next step →', action: 'next', kind: 'primary' }],
    });
    await page.getByRole('button', { name: 'Next step →' }).click();
    expect(await nextPromise).toBe('next');
    await page.close();
  });
});
