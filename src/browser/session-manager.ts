import type { Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { openPersistentPrompt } from './overlay.js';
import { recordAuthenticatedSession } from './session-policy.js';

async function navigateToIntertel(page: Page, config: AppConfig): Promise<void> {
  await page.goto(config.INTERTEL_URL, { waitUntil: 'domcontentloaded' });
}

async function appearsLoggedOut(page: Page): Promise<boolean> {
  return (
    page.url().toLowerCase().includes('login') ||
    (await page
      .locator('input[type="password"]')
      .first()
      .isVisible()
      .catch(() => false))
  );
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
  let currentOrigin: string | null = null;
  try {
    currentOrigin = new URL(page.url()).origin;
  } catch {
    currentOrigin = null;
  }
  if (currentOrigin !== new URL(config.INTERTEL_URL).origin) {
    throw new Error('The browser is not on the configured Intertel origin.');
  }
  if (await appearsLoggedOut(page)) {
    throw new Error('Intertel still appears to be signed out. Complete the login before saving.');
  }
  await recordAuthenticatedSession(config);
  logger.info(
    { maximumAgeHours: config.SESSION_MAX_AGE_HOURS },
    config.SESSION_MAX_AGE_HOURS === null
      ? 'Authenticated browser session stored locally without a local expiry'
      : 'Authenticated browser session stored locally with a local expiry',
  );
}

export async function requireAuthenticatedApp(
  page: Page,
  config: AppConfig,
  headed: boolean,
): Promise<void> {
  await navigateToIntertel(page, config);
  await page.waitForTimeout(1_500);
  if (await appearsLoggedOut(page)) {
    throw new Error(
      headed
        ? 'The session appears expired. Run "npm run login" and log in manually.'
        : 'The session appears expired. Run "npm run login" in headed mode.',
    );
  }
}
