import path from 'node:path';
import type { RawConversation, RunSummary } from '../types.js';
import { atomicWriteJson } from '../utils/files.js';

export async function exportJson(
  outputDirectory: string,
  rawRecords: RawConversation[],
  summary: RunSummary,
): Promise<void> {
  await Promise.all([
    atomicWriteJson(
      path.join(outputDirectory, 'intertel-facebook-raw.json'),
      {
        exported_at: new Date().toISOString(),
        conversations: rawRecords,
      },
      false,
      true,
    ),
    atomicWriteJson(
      path.join(outputDirectory, 'intertel-facebook-run-summary.json'),
      summary,
      false,
      true,
    ),
  ]);
}
