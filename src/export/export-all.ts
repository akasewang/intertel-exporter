import type { Checkpoint, RawConversation, RunSummary } from '../types.js';
import type { RawStore } from '../storage/raw-store.js';
import { ensureDirectory } from '../utils/files.js';
import { exportCsv } from './csv-exporter.js';
import { exportExcel } from './excel-exporter.js';
import { exportJson } from './json-exporter.js';
import { exportJsonl } from './jsonl-exporter.js';
import { recordsForCheckpoint } from '../scraper/completeness-checker.js';

export async function exportAll(
  outputDirectory: string,
  store: RawStore,
  checkpoint: Checkpoint,
  summary: RunSummary,
  loadedRecords?: RawConversation[],
): Promise<RawConversation[]> {
  await ensureDirectory(outputDirectory);
  const allRecords = loadedRecords ?? (await store.loadRawAll());
  const records = recordsForCheckpoint(checkpoint, allRecords);
  // Each formatter materializes a potentially large output. Running them one
  // at a time keeps peak memory bounded for large inboxes.
  await exportCsv(outputDirectory, records, checkpoint.errors);
  await exportExcel(outputDirectory, records, checkpoint.errors, summary);
  await exportJson(outputDirectory, records, summary);
  await exportJsonl(outputDirectory, records);
  return records;
}
