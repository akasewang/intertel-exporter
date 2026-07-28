import { createHash } from 'node:crypto';
import type { DiscoveredConversation, MessageRecord } from '../types.js';

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function fallbackConversationId(
  record: Pick<
    DiscoveredConversation,
    'href' | 'stableAttributes' | 'contactName' | 'previewText' | 'channelHint' | 'occurrence'
  >,
): string {
  const name = (record.contactName ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const preview = (record.previewText ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const globalPosition =
    record.stableAttributes['aria-posinset'] ??
    record.stableAttributes['data-row-index'] ??
    record.stableAttributes['data-index'] ??
    record.stableAttributes['layout-position'] ??
    '';
  const signature = name
    ? [
        record.href ?? '',
        record.stableAttributes['data-contact-id'] ?? '',
        name,
        record.channelHint ?? '',
        ...(globalPosition
          ? ['position', globalPosition]
          : ['preview', preview, 'occurrence', String(record.occurrence)]),
      ]
    : [record.href ?? '', record.stableAttributes, record.channelHint ?? ''];
  return `fallback-${sha256(JSON.stringify(signature)).slice(0, 24)}`;
}

export function messageFingerprint(
  record: Pick<
    MessageRecord,
    | 'conversation_id'
    | 'sender_role'
    | 'sender_name'
    | 'timestamp_raw'
    | 'chat'
    | 'attachment_urls'
    | 'attachment_names'
  >,
): string {
  return sha256(
    JSON.stringify([
      record.conversation_id,
      record.sender_role,
      record.sender_name,
      record.timestamp_raw,
      record.chat,
      record.attachment_urls,
      record.attachment_names,
    ]),
  );
}
