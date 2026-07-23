import fs from 'node:fs/promises';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import type { SelectorConfig } from '../types.js';
import { firstWorkingLocator } from '../calibration/selector-validator.js';
import { ensureDirectory, safeFilename } from '../utils/files.js';

export interface ParsedAttachments {
  urls: string[];
  names: string[];
  inferredTypes: string[];
}

export async function parseAttachments(
  row: Locator,
  selectors: SelectorConfig,
): Promise<ParsedAttachments> {
  const match = await firstWorkingLocator(row, selectors.attachment);
  if (!match) return { urls: [], names: [], inferredTypes: [] };
  const entries = await match.locator.evaluateAll((elements) =>
    elements.map((element) => {
      const html = element as HTMLElement;
      const anchor = html.closest('a') ?? html.querySelector('a');
      const media = html.matches('img,video,audio') ? html : html.querySelector('img,video,audio');
      const rawUrl =
        anchor?.getAttribute('href') ??
        media?.getAttribute('src') ??
        html.getAttribute('data-url') ??
        '';
      let url = rawUrl;
      try {
        if (rawUrl) url = new URL(rawUrl, document.baseURI).href;
      } catch {
        // Preserve an unusual source value rather than dropping the attachment.
      }
      let urlName = '';
      try {
        urlName = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
      } catch {
        // The calibrated element may contain a non-URL data attribute.
      }
      return {
        url,
        name:
          anchor?.getAttribute('download') ??
          media?.getAttribute('alt') ??
          html.getAttribute('aria-label') ??
          urlName,
        type: media?.tagName.toLowerCase() ?? (anchor ? 'file' : 'unknown'),
      };
    }),
  );
  return {
    urls: [...new Set(entries.map(({ url }) => url).filter(Boolean))],
    names: [...new Set(entries.map(({ name }) => name).filter(Boolean))],
    inferredTypes: entries.map(({ type }) => type),
  };
}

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
