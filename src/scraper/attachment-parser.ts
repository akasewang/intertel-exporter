import fs from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import { ensureDirectory, safeFilename, safeIdentifierFilename } from '../utils/files.js';
import { sha256 } from '../utils/hash.js';

export interface AttachmentDownloadResult {
  requested: number;
  available: number;
  failed: number;
}

export async function downloadAttachments(
  page: Page,
  outputDirectory: string,
  conversationId: string,
  urls: string[],
): Promise<AttachmentDownloadResult> {
  const uniqueUrls = [...new Set(urls)];
  if (uniqueUrls.length === 0) return { requested: 0, available: 0, failed: 0 };
  const directory = path.join(
    outputDirectory,
    'attachments',
    safeIdentifierFilename(conversationId),
  );
  await ensureDirectory(directory);
  let available = 0;
  let failed = 0;
  for (const [index, url] of uniqueUrls.entries()) {
    if (!/^https?:\/\//i.test(url)) {
      failed += 1;
      continue;
    }
    try {
      const response = await page.request.get(url, { failOnStatusCode: false });
      if (!response.ok()) {
        failed += 1;
        continue;
      }
      const rawName = decodeURIComponent(
        new URL(url).pathname.split('/').pop() || `attachment-${index + 1}`,
      );
      const safeName = safeFilename(rawName);
      const extension = path.extname(safeName).slice(0, 16);
      const stem = extension ? safeName.slice(0, -extension.length) : safeName;
      const suffix = `-${sha256(url).slice(0, 12)}`;
      const filename = `${stem.slice(0, 120 - extension.length - suffix.length)}${suffix}${extension}`;
      await fs.writeFile(path.join(directory, filename), await response.body(), { flag: 'wx' });
      available += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') available += 1;
      else failed += 1;
    }
  }
  return { requested: uniqueUrls.length, available, failed };
}
