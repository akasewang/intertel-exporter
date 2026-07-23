import path from 'node:path';
import { stringify } from 'csv-stringify/sync';
import type { ErrorRecord, RawConversation } from '../types.js';
import { atomicWrite } from '../utils/files.js';

export const conversationColumns = [
  'conversation_id',
  'channel',
  'contact_id',
  'contact_name',
  'status',
  'assigned_agent',
  'team',
  'labels',
  'created_at',
  'last_activity_at',
  'first_message_at',
  'last_message_at',
  'message_count',
  'conversation_chat',
  'is_complete',
  'completeness_notes',
  'scraped_at',
] as const;

export const messageColumns = [
  'conversation_id',
  'message_id',
  'message_index',
  'channel',
  'sender_role',
  'sender_name',
  'timestamp_raw',
  'timestamp_iso',
  'chat',
  'message_type',
  'attachment_urls',
  'attachment_names',
  'is_internal_note',
  'scraped_at',
  'scrape_status',
] as const;

function tabular(value: unknown): unknown {
  return Array.isArray(value) ? JSON.stringify(value) : value;
}

function outputColumns(columns: readonly string[]) {
  return columns.map((key) => ({ key, header: key }));
}

export async function exportCsv(
  outputDirectory: string,
  records: RawConversation[],
  errors: ErrorRecord[],
): Promise<void> {
  const conversations = records.map(({ conversation }) =>
    Object.fromEntries(
      conversationColumns.map((column) => [column, tabular(conversation[column])]),
    ),
  );
  const messages = records.flatMap(({ messages: values }) =>
    values.map((message) =>
      Object.fromEntries(messageColumns.map((column) => [column, tabular(message[column])])),
    ),
  );
  const errorColumns = [
    'conversation_id',
    'stage',
    'status',
    'code',
    'message',
    'occurred_at',
    'screenshot',
  ];
  await Promise.all([
    atomicWrite(
      path.join(outputDirectory, 'intertel-facebook-conversations.csv'),
      stringify(conversations, { header: true, columns: outputColumns(conversationColumns) }),
      false,
      true,
    ),
    atomicWrite(
      path.join(outputDirectory, 'intertel-facebook-messages.csv'),
      stringify(messages, { header: true, columns: outputColumns(messageColumns) }),
      false,
      true,
    ),
    atomicWrite(
      path.join(outputDirectory, 'intertel-facebook-errors.csv'),
      stringify(errors, { header: true, columns: errorColumns }),
      false,
      true,
    ),
  ]);
}
