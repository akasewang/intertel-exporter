import fs from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import { ensureDirectory, safeFilename } from '../utils/files.js';

export async function downloadAttachments(
  page: Page,
  outputDirectory: string,
  conversationId: string,
  urls: string[],
): Promise<void> {
  const directory = path.join(outputDirectory, 'attachments', safeFilename(conversationId));
  await ensureDirectory(directory);
  for (const [index, url] of [...new Set(urls)].entries()) {
    if (!/^https?:\/\//i.test(url)) continue;
    try {
      const response = await page.request.get(url, { failOnStatusCode: false });
      if (!response.ok()) continue;
      const rawName = decodeURIComponent(
        new URL(url).pathname.split('/').pop() || `attachment-${index + 1}`,
      );
      const filename = `${String(index + 1).padStart(4, '0')}-${safeFilename(rawName)}`;
      await fs.writeFile(path.join(directory, filename), await response.body(), { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') continue;
    }
  }
}
