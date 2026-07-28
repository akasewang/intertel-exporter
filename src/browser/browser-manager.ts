import fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { ensureDirectory } from '../utils/files.js';
import { enforceSessionPolicy } from './session-policy.js';

export interface ManagedBrowser {
  context: BrowserContext;
  page: Page;
  close: () => Promise<void>;
}

type PersistentContextOptions = NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]>;

const SENSITIVE_PROFILE_FILES = [
  'Login Data',
  'Login Data-journal',
  'Login Data For Account',
  'Login Data For Account-journal',
  'Web Data',
  'Web Data-journal',
] as const;

export async function purgeStoredCredentials(profileDirectory: string): Promise<number> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(profileDirectory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
  const profileDirectories = entries
    .filter(
      (entry) =>
        entry.isDirectory() && (entry.name === 'Default' || /^Profile \d+$/.test(entry.name)),
    )
    .map((entry) => path.join(profileDirectory, entry.name));
  let removed = 0;
  for (const directory of profileDirectories) {
    for (const filename of SENSITIVE_PROFILE_FILES) {
      try {
        await fs.rm(path.join(directory, filename));
        removed += 1;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  return removed;
}

function persistentContextOptions(headed: boolean): PersistentContextOptions {
  const args = [
    '--disable-save-password-bubble',
    '--disable-features=PasswordManagerOnboarding,PasswordLeakDetection',
    ...(headed ? ['--start-maximized'] : []),
  ];
  return {
    headless: !headed,
    viewport: headed ? null : { width: 1440, height: 1000 },
    args,
    acceptDownloads: false,
    locale: 'es-MX',
  };
}

export async function openPersistentBrowser(
  config: AppConfig,
  logger: Logger,
  headed: boolean,
): Promise<ManagedBrowser> {
  const sessionPolicy = await enforceSessionPolicy(config);
  if (sessionPolicy.expired) {
    logger.info(
      { reason: sessionPolicy.reason, maximumAgeHours: config.SESSION_MAX_AGE_HOURS },
      'Expired the dedicated browser session; manual login is required',
    );
  }
  await ensureDirectory(config.profileDirectory);
  const removedCredentialFiles = await purgeStoredCredentials(config.profileDirectory);
  if (removedCredentialFiles > 0) {
    logger.info(
      { removedCredentialFiles },
      'Removed saved browser credentials and autofill data from the dedicated profile',
    );
  }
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
    close: async () => {
      try {
        await context.close();
      } finally {
        await purgeStoredCredentials(config.profileDirectory);
      }
    },
  };
}
