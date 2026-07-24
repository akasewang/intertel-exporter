import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { CheckpointStore } from '../src/storage/checkpoint-store.js';
import { parseTimestamp } from '../src/utils/time.js';
import { errorRecordSchema } from '../src/types.js';

const temporaryDirectories: string[] = [];
afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

describe('checkpoint resume and timestamps', () => {
  it('keeps every result when parallel workers mark conversations at once', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-parallel-'));
    temporaryDirectories.push(directory);
    const config = { ...loadConfig(), checkpointDirectory: directory };
    const store = await CheckpointStore.open(config, false);
    await store.setDiscovery(
      Array.from({ length: 40 }, (_, index) => ({
        id: `conv-${index}`,
        href: null,
        stableAttributes: {},
        contactName: null,
        previewText: null,
        occurrence: 0,
        channelHint: 'Facebook',
        discoveredAt: new Date().toISOString(),
      })),
      true,
      false,
    );

    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        index % 4 === 0
          ? store.mark(`conv-${index}`, 'failed')
          : store.mark(`conv-${index}`, 'completed'),
      ),
    );

    const snapshot = store.snapshot();
    expect(snapshot.completed).toHaveLength(30);
    expect(snapshot.failed).toHaveLength(10);
    expect(snapshot.pending).toHaveLength(0);

    const onDisk = JSON.parse(
      await fs.readFile(path.join(directory, 'export-checkpoint.json'), 'utf8'),
    );
    expect(onDisk.completed).toHaveLength(30);
    expect(onDisk.failed).toHaveLength(10);
  });

  it('resumes completed and pending IDs from an atomic checkpoint', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-checkpoint-'));
    temporaryDirectories.push(directory);
    const config = { ...loadConfig(), checkpointDirectory: directory };
    const first = await CheckpointStore.open(config, false);
    await first.setDiscovery(
      [
        {
          id: 'one',
          href: null,
          stableAttributes: {},
          contactName: null,
          previewText: null,
          occurrence: 0,
          channelHint: 'Facebook',
          discoveredAt: '2025-01-01T00:00:00.000Z',
        },
        {
          id: 'two',
          href: null,
          stableAttributes: {},
          contactName: null,
          previewText: null,
          occurrence: 0,
          channelHint: 'Facebook',
          discoveredAt: '2025-01-01T00:00:00.000Z',
        },
      ],
      true,
      false,
    );
    await first.mark('one', 'completed');
    const resumed = await CheckpointStore.open(config, true);
    expect(resumed.snapshot().completed).toEqual(['one']);
    expect(resumed.snapshot().pending).toEqual(['two']);
  });

  it('returns null rather than inventing an ISO timestamp', () => {
    expect(parseTimestamp('fecha desconocida', 'America/Mexico_City')).toBeNull();
  });

  it('interprets zone-less timestamps in the configured timezone', () => {
    expect(parseTimestamp('2025-01-15 10:30:00', 'America/Mexico_City')).toBe(
      '2025-01-15T16:30:00.000Z',
    );
  });

  it('clears obsolete errors when a retried conversation completes', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-checkpoint-errors-'));
    temporaryDirectories.push(directory);
    const config = { ...loadConfig(), checkpointDirectory: directory };
    const checkpoint = await CheckpointStore.open(config, false);
    await checkpoint.addError(
      errorRecordSchema.parse({
        conversation_id: 'one',
        stage: 'conversation',
        status: 'failed',
        code: 'CONVERSATION_FAILED',
        message: 'Safe diagnostic',
        occurred_at: '2025-01-01T00:00:00.000Z',
        screenshot: null,
      }),
    );

    await checkpoint.mark('one', 'completed');

    expect(checkpoint.snapshot().errors).toEqual([]);
    expect(checkpoint.snapshot().completed).toEqual(['one']);
  });
});
