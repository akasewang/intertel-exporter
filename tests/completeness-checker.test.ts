import { describe, expect, it } from 'vitest';
import {
  buildRunSummary,
  recordsForCheckpoint,
  validateRecords,
} from '../src/scraper/completeness-checker.js';
import { checkpointSchema, type Checkpoint } from '../src/types.js';
import { fixtureRawConversation } from './fixtures.js';

function completeCheckpoint(): Checkpoint {
  return checkpointSchema.parse({
    version: 1,
    updatedAt: '2025-01-01T12:03:00.000Z',
    runId: 'run-1',
    listStableEndReached: true,
    listMaxScrollReached: false,
    discovered: [
      {
        id: 'conversation-1',
        href: null,
        stableAttributes: {},
        contactName: 'Contact',
        previewText: null,
        occurrence: 0,
        channelHint: 'Facebook',
        discoveredAt: '2025-01-01T12:00:00.000Z',
      },
    ],
    completed: ['conversation-1'],
    partial: [],
    failed: [],
    pending: [],
    errors: [],
    duplicateMessagesRemoved: 0,
  });
}

describe('completeness checks', () => {
  it('cannot report complete when a checkpointed completion has no stored record', () => {
    const checkpoint = completeCheckpoint();

    const summary = buildRunSummary(checkpoint, [], '2025-01-01T12:00:00.000Z', 'facebook');
    expect(summary.completeness_status).toBe('incomplete');
    expect(summary.warnings.join(' ')).toMatch(/no stored conversation/i);
    expect(validateRecords([], checkpoint).join(' ')).toMatch(/no stored conversation record/i);
  });
  it('does not export an older stored record for a conversation that failed in this run', () => {
    const checkpoint = completeCheckpoint();
    checkpoint.completed = [];
    checkpoint.failed = ['conversation-1'];
    expect(recordsForCheckpoint(checkpoint, [fixtureRawConversation()])).toEqual([]);
  });
  it('does not export stale raw records for a new empty checkpoint', () => {
    const checkpoint = completeCheckpoint();
    checkpoint.discovered = [];
    checkpoint.completed = [];

    expect(recordsForCheckpoint(checkpoint, [fixtureRawConversation()])).toEqual([]);
  });
  it('reports partial, failed, and pending checkpoint work during validation', () => {
    const checkpoint = completeCheckpoint();
    checkpoint.completed = [];
    checkpoint.partial = ['conversation-1'];
    checkpoint.failed = ['conversation-2'];
    checkpoint.pending = ['conversation-3'];

    const record = fixtureRawConversation();
    record.conversation.is_complete = false;

    const issues = validateRecords([record], checkpoint).join(' ');
    expect(issues).toMatch(/remain partial/i);
    expect(issues).toMatch(/remain failed/i);
    expect(issues).toMatch(/remain pending/i);
  });
  it('cannot report complete while a newly discovered conversation is pending', () => {
    const checkpoint = completeCheckpoint();
    checkpoint.discovered = [
      {
        ...checkpoint.discovered[0]!,
        id: 'conversation-2',
      },
    ];
    checkpoint.pending = ['conversation-2'];

    const summary = buildRunSummary(
      checkpoint,
      [fixtureRawConversation()],
      '2025-01-01T12:00:00.000Z',
      'facebook',
    );

    expect(summary.completeness_status).toBe('incomplete');
    expect(summary.warnings.join(' ')).toMatch(/pending/i);
  });

  it('uses unique status counts and rejects overlapping checkpoint assignments', () => {
    const checkpoint = completeCheckpoint();
    checkpoint.completed.push('conversation-1');
    checkpoint.pending = ['conversation-1'];

    const records = [fixtureRawConversation()];
    const summary = buildRunSummary(checkpoint, records, '2025-01-01T12:00:00.000Z', 'facebook');

    expect(summary.conversations_completed).toBe(1);
    expect(summary.completeness_status).toBe('incomplete');
    expect(summary.warnings.join(' ')).toMatch(/multiple checkpoint statuses/i);
    expect(validateRecords(records, checkpoint).join(' ')).toMatch(/multiple checkpoint statuses/i);
  });

  it('detects cross-conversation messages and invalid message ordering', () => {
    const checkpoint = completeCheckpoint();
    const record = fixtureRawConversation();
    record.messages[0]!.conversation_id = 'another-conversation';
    record.messages[1]!.message_index = 9;

    const issues = validateRecords([record], checkpoint).join(' ');

    expect(issues).toMatch(/another conversation/i);
    expect(issues).toMatch(/non-sequential message indexes/i);
  });

  it('rejects discovered conversations without exactly one checkpoint status', () => {
    const checkpoint = completeCheckpoint();
    checkpoint.completed = [];

    const issues = validateRecords([], checkpoint).join(' ');

    expect(issues).toMatch(/exactly one checkpoint status/i);
  });

  it('counts named attachments even when the UI exposes no downloadable URL', () => {
    const checkpoint = completeCheckpoint();
    const record = fixtureRawConversation();
    for (const message of record.messages) {
      message.attachment_urls = [];
      message.attachment_names = [];
    }
    record.messages[0]!.attachment_names = ['photo.jpg'];

    const summary = buildRunSummary(checkpoint, [record], '2025-01-01T12:00:00.000Z', 'facebook');

    expect(summary.attachments_found).toBe(1);
  });
});
