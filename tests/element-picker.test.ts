import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickerScript } from '../src/calibration/calibrator.js';

const inbox = `
<body style="margin:0;font:14px system-ui">
<ul id="list" style="width:320px;height:400px;overflow-y:auto;list-style:none;margin:0;padding:0">
</ul>
<p id="navigated">no</p>
<script>
  const list = document.getElementById('list');
  let html = '';
  for (let index = 0; index < 8; index += 1) {
    html +=
      '<li class="conv-row" style="height:56px;padding:8px;border-bottom:1px solid #eee">' +
      '<span class="conv-name">Cliente ' + index + '</span>' +
      '<span class="conv-preview">Hola</span></li>';
  }
  list.innerHTML = html;
  for (const row of list.querySelectorAll('.conv-row')) {
    row.addEventListener('mousedown', () => {
      document.getElementById('navigated').textContent = 'yes';
    });
    row.addEventListener('click', () => {
      document.getElementById('navigated').textContent = 'yes';
    });
  }
</script>
</body>`;

const guide = {
  step: 2,
  total: 16,
  title: 'Click one conversation row',
  click: 'Click a whole conversation row',
  avoid: 'Do not click the name on its own',
  sketch: [],
  optional: false,
};

async function install(page: Page, repeatableTarget: boolean) {
  const spec = JSON.stringify({
    promptText: 'Click one conversation row',
    repeatableTarget,
    selectionMode: 'direct',
    guide,
    testAttribute: 'data-intertel-picker',
  });
  return page.evaluate(`(${pickerScript})(${spec})`) as Promise<{
    action: string;
    selectors: string[];
    count: number;
  }>;
}

const chipText = (page: Page) =>
  page.evaluate(
    "document.querySelectorAll('div').length && Array.from(document.querySelectorAll('div')).filter((node) => node.shadowRoot && node.shadowRoot.querySelector('.chip')).map((node) => node.shadowRoot.querySelector('.chip').textContent)[0]",
  ) as Promise<string>;

const siblingCount = (page: Page) =>
  page.evaluate(
    "Array.from(document.querySelectorAll('div')).filter((node) => node.shadowRoot && node.shadowRoot.querySelector('.chip')).map((node) => node.shadowRoot.querySelectorAll('.sibling').length)[0]",
  ) as Promise<number>;

describe('calibration element picker', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => browser.close());

  it('previews how many elements the hovered selector would match', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(inbox);
    const picked = install(page, true);

    await page.locator('.conv-row').nth(2).hover();
    await expect.poll(() => chipText(page)).toContain('8 matches');
    expect(await siblingCount(page)).toBe(7);

    await page.keyboard.press('Enter');
    const result = await picked;
    expect(result.action).toBe('select');
    expect(result.count).toBe(8);
    expect(await page.locator(result.selectors[0]!).count()).toBe(8);
    await page.close();
  });

  it('widens to the parent and narrows back with the keyboard', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(inbox);
    const picked = install(page, true);

    await page.locator('.conv-name').first().hover();
    await expect.poll(() => chipText(page)).toContain('span.conv-name');

    await page.keyboard.press('ArrowUp');
    await expect.poll(() => chipText(page)).toContain('li.conv-row');

    await page.keyboard.press('ArrowDown');
    await expect.poll(() => chipText(page)).toContain('span.conv-name');

    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    const result = await picked;
    expect(await page.locator(result.selectors[0]!).count()).toBe(8);
    await page.close();
  });

  it('does not let the application react to the picking click', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(inbox);
    const picked = install(page, true);

    await page.locator('.conv-row').nth(1).click();
    await picked;

    expect(await page.locator('#navigated').innerText()).toBe('no');
    await page.close();
  });

  it('only offers selectors that actually match the chosen element', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(inbox);
    const picked = install(page, true);

    await page.locator('.conv-row').nth(4).hover();
    await page.keyboard.press('Enter');
    const result = await picked;

    for (const selector of result.selectors) {
      const matchesTarget = await page.evaluate(
        `document.querySelectorAll('.conv-row')[4].matches(${JSON.stringify(selector)})`,
      );
      expect(matchesTarget, `${selector} should match the element that was clicked`).toBe(true);
    }
    await page.close();
  });

  it('leaves nothing behind on the page once a step finishes', async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(inbox);
    const picked = install(page, true);
    await page.locator('.conv-row').nth(0).hover();
    await page.keyboard.press('Enter');
    await picked;

    const leftovers = await page.evaluate(
      "[Array.from(document.querySelectorAll('div')).filter((node) => node.shadowRoot).length, Boolean(globalThis.__intertelPickerCleanup)]",
    );
    expect(leftovers).toEqual([0, false]);
    await page.close();
  });
});
