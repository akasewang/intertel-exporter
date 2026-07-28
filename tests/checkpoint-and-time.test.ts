import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { CheckpointStore } from '../src/storage/checkpoint-store.js';
import { parseTimestamp } from '../src/utils/time.js';
import { retry } from '../src/utils/retry.js';
import { safeIdentifierFilename } from '../src/utils/files.js';
import { errorRecordSchema } from '../src/types.js';
import { exportFailureCode, shouldRetryBrowserOperation } from '../src/utils/playwright-errors.js';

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
    const beforeResume = first.snapshot();
    const resumed = await CheckpointStore.open(config, true);
    expect(resumed.snapshot().completed).toEqual(['one']);
    expect(resumed.snapshot().pending).toEqual(['two']);
    expect(resumed.snapshot().startedAt).toBe(beforeResume.startedAt);
    expect(resumed.snapshot().updatedAt).toBe(beforeResume.updatedAt);
  });

  it('deduplicates discovered conversations before calculating checkpoint totals', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-checkpoint-dedup-'));
    temporaryDirectories.push(directory);
    const config = { ...loadConfig(), checkpointDirectory: directory };
    const checkpoint = await CheckpointStore.open(config, false);
    const conversation = {
      id: 'one',
      href: null,
      stableAttributes: {},
      contactName: 'Contact',
      previewText: null,
      occurrence: 0,
      channelHint: 'Facebook',
      discoveredAt: '2025-01-01T00:00:00.000Z',
    };

    await checkpoint.setDiscovery([conversation, { ...conversation }], true, false);

    expect(checkpoint.snapshot().discovered).toHaveLength(1);
    expect(checkpoint.snapshot().pending).toEqual(['one']);
  });

  it('returns null rather than inventing an ISO timestamp', () => {
    expect(parseTimestamp('fecha desconocida', 'America/Mexico_City')).toBeNull();
  });

  it('interprets zone-less timestamps in the configured timezone', () => {
    expect(parseTimestamp('2025-01-15 10:30:00', 'America/Mexico_City')).toBe(
      '2025-01-15T16:30:00.000Z',
    );
  });

  it('rejects invalid calendar dates instead of normalizing them into another month', () => {
    expect(parseTimestamp('2025-02-31 10:30:00', 'America/Mexico_City')).toBeNull();
    expect(parseTimestamp('2025-04-31T10:30:00Z', 'America/Mexico_City')).toBeNull();
  });

  it('rejects local times that do not exist during a daylight-saving transition', () => {
    expect(parseTimestamp('2025-03-09 02:30:00', 'America/New_York')).toBeNull();
  });

  it('rejects invalid retry policies before invoking the operation', async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls += 1;
        },
        { attempts: 0 },
      ),
    ).rejects.toThrow(/positive integer/i);
    expect(calls).toBe(0);
  });

  it('keeps retry delays within the configured bounds', async () => {
    const delays: number[] = [];
    await retry(
      async (attempt) => {
        if (attempt === 1) throw new Error('retry once');
      },
      {
        attempts: 2,
        minimumDelayMs: 1,
        maximumDelayMs: 1,
        onRetry: (_error, _attempt, delay) => {
          delays.push(delay);
        },
      },
    );
    expect(delays).toEqual([1]);
  });

  it('does not retry a conversation that is definitively absent from the live list', () => {
    const error = new Error('Could not relocate conversation conversation-1 (Contact).');
    expect(shouldRetryBrowserOperation(error)).toBe(false);
    expect(exportFailureCode(error)).toBe('SELECTOR_OR_CONVERSATION_NOT_FOUND');
  });

  it('keeps different unsafe conversation IDs in different storage files', () => {
    expect(safeIdentifierFilename('conversation/a')).not.toBe(
      safeIdentifierFilename('conversation?a'),
    );
    expect(safeIdentifierFilename('Conversation')).not.toBe(safeIdentifierFilename('conversation'));
    expect(safeIdentifierFilename('conversation-safe')).toBe('conversation-safe');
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

  it('replaces duplicate-removal totals when the same conversation is retried', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-duplicate-total-'));
    temporaryDirectories.push(directory);
    const config = { ...loadConfig(), checkpointDirectory: directory };
    const checkpoint = await CheckpointStore.open(config, false);

    await checkpoint.setDuplicateMessagesRemoved('one', 3);
    await checkpoint.setDuplicateMessagesRemoved('two', 2);
    await checkpoint.setDuplicateMessagesRemoved('one', 4);

    expect(checkpoint.snapshot().duplicateMessagesRemoved).toBe(6);
    expect(checkpoint.snapshot().duplicateMessagesRemovedByConversation).toEqual({
      one: 4,
      two: 2,
    });
  });

  it('reconciles old statuses when a stable rediscovery replaces the live scope', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-reconcile-'));
    temporaryDirectories.push(directory);
    const config = { ...loadConfig(), checkpointDirectory: directory };
    const checkpoint = await CheckpointStore.open(config, false);
    const conversations = ['one', 'two'].map((id) => ({
      id,
      href: null,
      stableAttributes: {},
      contactName: id,
      previewText: null,
      occurrence: 0,
      channelHint: 'Facebook',
      discoveredAt: '2025-01-01T00:00:00.000Z',
    }));
    await checkpoint.setDiscovery(conversations, true, false);
    await checkpoint.mark('one', 'completed');
    await checkpoint.setDuplicateMessagesRemoved('one', 3);
    await checkpoint.setDuplicateMessagesRemoved('two', 2);

    await checkpoint.setDiscovery([conversations[1]!], true, false, true);

    expect(checkpoint.snapshot().discovered.map(({ id }) => id)).toEqual(['two']);
    expect(checkpoint.snapshot().completed).toEqual([]);
    expect(checkpoint.snapshot().pending).toEqual(['two']);
    expect(checkpoint.snapshot().duplicateMessagesRemoved).toBe(2);
    expect(checkpoint.snapshot().duplicateMessagesRemovedByConversation).toEqual({ two: 2 });
  });
});
