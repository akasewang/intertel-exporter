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
        channelHint: 'Facebook',
        discoveredAt: '2025-01-01T12:00:00.000Z',
      },
    ],
    completed: ['conversation-1'],
    partial: [],
    failed: [],
    skippedWhatsapp: [],
    skippedUnverified: [],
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

  it('treats an unverified skipped conversation as incomplete evidence', () => {
    const checkpoint = completeCheckpoint();
    checkpoint.completed = [];
    checkpoint.skippedUnverified = ['conversation-1'];
    const summary = buildRunSummary(checkpoint, [], '2025-01-01T12:00:00.000Z', 'facebook');

    expect(summary.completeness_status).toBe('incomplete');
    expect(summary.warnings.join(' ')).toMatch(/channel was unverified/i);
  });

  it('does not export an older stored record for a conversation that failed in this run', () => {
    const checkpoint = completeCheckpoint();
    checkpoint.completed = [];
    checkpoint.failed = ['conversation-1'];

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
});
