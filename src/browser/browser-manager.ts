import { chromium, type BrowserContext, type Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { ensureDirectory } from '../utils/files.js';

export interface ManagedBrowser {
  context: BrowserContext;
  page: Page;
  close: () => Promise<void>;
}

type PersistentContextOptions = NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]>;

export function persistentContextOptions(headed: boolean): PersistentContextOptions {
  return {
    headless: !headed,
    viewport: headed ? null : { width: 1440, height: 1000 },
    ...(headed ? { args: ['--start-maximized'] } : {}),
    acceptDownloads: false,
    locale: 'es-MX',
  };
}

export async function openPersistentBrowser(
  config: AppConfig,
  logger: Logger,
  headed: boolean,
): Promise<ManagedBrowser> {
  await ensureDirectory(config.profileDirectory);
  logger.info({ headed }, 'Opening the dedicated local browser profile');
  const context = await chromium.launchPersistentContext(
    config.profileDirectory,
    persistentContextOptions(headed),
  );
  const pages = context.pages();
  const page = pages[0] ?? (await context.newPage());
  page.setDefaultTimeout(20_000);

  return {
    context,
    page,
    close: () => context.close(),
  };
}
