import { z } from 'zod';

export const senderRoleSchema = z.enum(['customer', 'agent', 'system', 'unknown']);
const messageTypeSchema = z.enum([
  'text',
  'image',
  'video',
  'audio',
  'file',
  'location',
  'system_event',
  'mixed',
  'unknown',
]);

export const messageRecordSchema = z.preprocess(
  (input) => {
    if (!input || typeof input !== 'object') return input;
    const legacy = input as Record<string, unknown>;
    return {
      ...legacy,
      chat: legacy.chat ?? legacy.original_text_spanish ?? '',
    };
  },
  z.object({
    conversation_id: z.string().min(1),
    message_id: z.string().min(1),
    message_index: z.number().int().nonnegative(),
    channel: z.string(),
    sender_role: senderRoleSchema,
    sender_name: z.string().nullable(),
    timestamp_raw: z.string().nullable(),
    timestamp_iso: z.string().datetime().nullable(),
    chat: z.string(),
    message_type: messageTypeSchema,
    attachment_urls: z.array(z.string()),
    attachment_names: z.array(z.string()),
    is_internal_note: z.boolean().nullable(),
    scraped_at: z.string().datetime(),
    scrape_status: z.enum(['completed', 'partial', 'failed']),
  }),
);

export type MessageRecord = z.infer<typeof messageRecordSchema>;

const conversationRecordSchema = z.preprocess(
  (input) => {
    if (!input || typeof input !== 'object') return input;
    const legacy = input as Record<string, unknown>;
    return {
      ...legacy,
      conversation_chat: legacy.conversation_chat ?? legacy.original_transcript_spanish ?? '',
    };
  },
  z.object({
    conversation_id: z.string().min(1),
    channel: z.string(),
    contact_id: z.string().nullable(),
    contact_name: z.string().nullable(),
    status: z.string().nullable(),
    assigned_agent: z.string().nullable(),
    team: z.string().nullable(),
    labels: z.array(z.string()),
    created_at: z.string().nullable(),
    last_activity_at: z.string().nullable(),
    first_message_at: z.string().nullable(),
    last_message_at: z.string().nullable(),
    message_count: z.number().int().nonnegative(),
    conversation_chat: z.string(),
    is_complete: z.boolean(),
    completeness_notes: z.array(z.string()),
    scraped_at: z.string().datetime(),
  }),
);

export const rawConversationSchema = z.object({
  conversation: conversationRecordSchema,
  messages: z.array(messageRecordSchema),
});

export type RawConversation = z.infer<typeof rawConversationSchema>;

export const selectorConfigSchema = z.object({
  version: z.literal(1),
  calibratedAt: z.string().datetime().nullable(),
  currentChannel: z.array(z.string()),
  conversationList: z.array(z.string()),
  conversationCard: z.array(z.string()),
  loadMoreConversations: z.array(z.string()),
  conversationTitle: z.array(z.string()),
  channelIndicator: z.array(z.string()),
  messageHistory: z.array(z.string()),
  messageRow: z.array(z.string()),
  messageText: z.array(z.string()),
  messageTimestamp: z.array(z.string()),
  messageSender: z.array(z.string()),
  attachment: z.array(z.string()),
  conversationStatus: z.array(z.string()),
  assignedAgent: z.array(z.string()),
  team: z.array(z.string()),
  labels: z.array(z.string()),
});

export type SelectorConfig = z.infer<typeof selectorConfigSchema>;
export type SelectorKey = Exclude<keyof SelectorConfig, 'version' | 'calibratedAt'>;

const discoveredConversationSchema = z.object({
  id: z.string().min(1),
  href: z.string().nullable(),
  stableAttributes: z.record(z.string()),
  contactName: z.string().nullable(),
  previewText: z.string().nullable().default(null),
  occurrence: z.number().int().nonnegative().default(0),
  channelHint: z.string().nullable(),
  discoveredAt: z.string().datetime(),
});

export type DiscoveredConversation = z.infer<typeof discoveredConversationSchema>;

export const errorRecordSchema = z.object({
  conversation_id: z.string().nullable(),
  stage: z.string(),
  status: z.enum(['failed', 'partial', 'warning']),
  code: z.string(),
  message: z.string(),
  occurred_at: z.string().datetime(),
  screenshot: z.string().nullable(),
});

export type ErrorRecord = z.infer<typeof errorRecordSchema>;

export const checkpointSchema = z.preprocess(
  (input) => {
    if (!input || typeof input !== 'object') return input;
    const checkpoint = input as Record<string, unknown>;
    return {
      ...checkpoint,
      startedAt: checkpoint.startedAt ?? checkpoint.updatedAt,
    };
  },
  z.object({
    version: z.literal(1),
    startedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    runId: z.string(),
    listStableEndReached: z.boolean(),
    listMaxScrollReached: z.boolean(),
    discovered: z.array(discoveredConversationSchema),
    completed: z.array(z.string()),
    partial: z.array(z.string()),
    failed: z.array(z.string()),
    pending: z.array(z.string()),
    errors: z.array(errorRecordSchema),
    duplicateMessagesRemoved: z.number().int().nonnegative(),
    duplicateMessagesRemovedByConversation: z.record(z.number().int().nonnegative()).default({}),
  }),
);

export type Checkpoint = z.infer<typeof checkpointSchema>;

export const runSummarySchema = z.object({
  run_id: z.string(),
  started_at: z.string().datetime(),
  finished_at: z.string().datetime(),
  duration_seconds: z.number().nonnegative(),
  detected_channel: z.string(),
  conversations_discovered: z.number().int().nonnegative(),
  conversations_completed: z.number().int().nonnegative(),
  conversations_partial: z.number().int().nonnegative(),
  conversations_failed: z.number().int().nonnegative(),
  messages_exported: z.number().int().nonnegative(),
  duplicate_messages_removed: z.number().int().nonnegative(),
  attachments_found: z.number().int().nonnegative(),
  completeness_status: z.enum(['complete', 'incomplete']),
  warnings: z.array(z.string()),
});

export type RunSummary = z.infer<typeof runSummarySchema>;

export interface ExportOptions {
  headed: boolean;
  concurrency: number;
  limit?: number;
  resume: boolean;
  force: boolean;
  retryFailed: boolean;
  downloadAttachments: boolean;
  maxListScrolls: number;
  maxMessageScrolls: number;
  delayBetweenConversations: number;
  outputDirectory: string;
}
