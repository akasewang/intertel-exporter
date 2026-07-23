import type { AppConfig } from '../config.js';
import { messageRecordSchema, type MessageRecord, type senderRoleSchema } from '../types.js';
import { messageFingerprint } from '../utils/hash.js';
import { nowIso, parseTimestamp } from '../utils/time.js';
import type { RawMessageRow } from './dom-extract.js';

type SenderRole = typeof senderRoleSchema._type;

export function inferSenderRole(
  rowMetadata: string,
  senderName: string | null,
  horizontalRatio: number | null = null,
): SenderRole {
  const metadata = rowMetadata.toLocaleLowerCase();
  if (/\b(system|sistema|event|evento)\b/.test(metadata)) return 'system';
  if (/\b(outgoing|outbound|sent|agent|asesor|operador)\b/.test(metadata)) return 'agent';
  if (/\b(incoming|inbound|received|customer|cliente)\b/.test(metadata)) return 'customer';
  const senderLabel = senderName?.trim().toLocaleLowerCase() ?? '';
  if (/^(system|sistema)$/.test(senderLabel)) return 'system';
  if (/^(agent|agente|asesor|operador)$/.test(senderLabel)) return 'agent';
  if (/^(customer|contact|cliente)$/.test(senderLabel)) return 'customer';
  if (horizontalRatio !== null) {
    if (horizontalRatio <= 0.45) return 'customer';
    if (horizontalRatio >= 0.55) return 'agent';
  }
  return 'unknown';
}

function inferMessageType(
  text: string,
  attachmentTypes: string[],
  role: SenderRole,
): MessageRecord['message_type'] {
  if (role === 'system') return 'system_event';
  const types = new Set(attachmentTypes);
  if (types.size === 0) return text ? 'text' : 'unknown';
  if (text) return 'mixed';
  if (types.has('img')) return 'image';
  if (types.has('video')) return 'video';
  if (types.has('audio')) return 'audio';
  if (types.has('file') || types.has('a')) return 'file';
  return 'unknown';
}

/** Turns one extracted row into a validated record. Pure: the DOM work already happened. */
export function buildMessageRecord(
  row: RawMessageRow,
  conversationId: string,
  channel: string,
  config: AppConfig,
  approximateIndex: number,
): MessageRecord {
  const senderRole = inferSenderRole(row.metadata, row.senderName, row.horizontalRatio);
  const partial = {
    conversation_id: conversationId,
    sender_role: senderRole,
    sender_name: row.senderName,
    timestamp_raw: row.timestampRaw,
    chat: row.text,
    attachment_urls: row.attachmentUrls,
    attachment_names: row.attachmentNames,
  };
  const fallbackId = messageFingerprint(partial);
  return messageRecordSchema.parse({
    ...partial,
    message_id: row.stableId || `fallback-${fallbackId.slice(0, 24)}`,
    message_index: approximateIndex,
    channel,
    timestamp_iso: parseTimestamp(row.timestampRaw, config.TIMEZONE),
    message_type: inferMessageType(row.text, row.attachmentTypes, senderRole),
    is_internal_note: /\b(internal|interno|nota)\b/i.test(row.metadata) || null,
    scraped_at: nowIso(),
    scrape_status: 'completed',
  });
}

export function deduplicateMessages(messages: MessageRecord[]): {
  messages: MessageRecord[];
  duplicatesRemoved: number;
} {
  const byStableIdentity = new Map<string, MessageRecord>();
  for (const message of messages) {
    const key = message.message_id.startsWith('fallback-')
      ? messageFingerprint(message)
      : message.message_id;
    if (!byStableIdentity.has(key)) byStableIdentity.set(key, message);
  }
  const deduplicated = [...byStableIdentity.values()].map((message, index) => ({
    ...message,
    message_index: index,
  }));
  return {
    messages: deduplicated,
    duplicatesRemoved: messages.length - deduplicated.length,
  };
}
