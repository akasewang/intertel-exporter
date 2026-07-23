import type { Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { openPersistentPrompt } from './overlay.js';

async function navigateToIntertel(page: Page, config: AppConfig): Promise<void> {
  await page.goto(config.INTERTEL_URL, { waitUntil: 'domcontentloaded' });
}

export async function waitForManualLogin(
  page: Page,
  config: AppConfig,
  logger: Logger,
): Promise<void> {
  await navigateToIntertel(page, config);
  logger.info(
    'Log in manually in the Chromium window. The terminal will never ask for your password.',
  );
  const panel = await openPersistentPrompt<'continue'>(page, {
    badge: 'SIGN IN',
    title: 'Sign in to Intertel',
    note: '1. Complete the login in this window.\n2. Wait until the authenticated application is fully visible.\n3. Click Save session and continue below.',
    status: 'Your password is never typed into, read by, or stored by this tool.',
    buttons: [{ label: 'Save session and continue', action: 'continue', kind: 'primary' }],
  });
  try {
    await panel.action;
  } finally {
    await panel.dismiss();
  }
  if (!page.url().startsWith(new URL(config.INTERTEL_URL).origin)) {
    throw new Error('The browser is not on the configured Intertel origin.');
  }
  logger.info('Authenticated browser profile is stored locally.');
}

export async function requireAuthenticatedApp(
  page: Page,
  config: AppConfig,
  headed: boolean,
): Promise<void> {
  await navigateToIntertel(page, config);
  await page.waitForTimeout(1_500);
  const url = page.url().toLowerCase();
  const appearsLoggedOut =
    url.includes('login') ||
    (await page
      .locator('input[type="password"]')
      .first()
      .isVisible()
      .catch(() => false));
  if (appearsLoggedOut) {
    throw new Error(
      headed
        ? 'The session appears expired. Run "npm run login" and log in manually.'
        : 'The session appears expired. Run "npm run login" in headed mode.',
    );
  }
}
