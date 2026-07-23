import path from 'node:path';
import type { RawConversation } from '../types.js';
import { atomicWrite } from '../utils/files.js';

export async function exportJsonl(
  outputDirectory: string,
  records: RawConversation[],
): Promise<void> {
  const lines = records.map(({ conversation, messages }) =>
    JSON.stringify({
      id: conversation.conversation_id,
      channel: conversation.channel,
      contact_name: conversation.contact_name,
      metadata: {
        status: conversation.status,
        assigned_agent: conversation.assigned_agent,
        labels: conversation.labels,
        first_message_at: conversation.first_message_at,
        last_message_at: conversation.last_message_at,
        message_count: conversation.message_count,
      },
      chat: conversation.conversation_chat,
      messages,
    }),
  );
  await atomicWrite(
    path.join(outputDirectory, 'intertel-facebook-rag.jsonl'),
    lines.length ? `${lines.join('\n')}\n` : '',
    false,
    true,
  );
}
