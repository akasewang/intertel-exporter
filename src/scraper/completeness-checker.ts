import type { Checkpoint, RawConversation, RunSummary } from '../types.js';

export function recordsForCheckpoint(
  checkpoint: Checkpoint,
  records: RawConversation[],
): RawConversation[] {
  // Failed IDs are intentionally excluded. A raw file with the same ID may belong to an older
  // run, and exporting it would make a failed current scrape look successful.
  const terminalIds = new Set([...checkpoint.completed, ...checkpoint.partial]);
  if (terminalIds.size === 0 && checkpoint.discovered.length === 0) return records;
  return records.filter(({ conversation }) => terminalIds.has(conversation.conversation_id));
}

export function buildRunSummary(
  checkpoint: Checkpoint,
  records: RawConversation[],
  startedAt: string,
  detectedChannel: string,
): RunSummary {
  const currentRecords = recordsForCheckpoint(checkpoint, records);
  const messages = currentRecords.flatMap(({ messages: value }) => value);
  const recordsById = new Map(
    currentRecords.map((raw) => [raw.conversation.conversation_id, raw] as const),
  );
  const requiredRecordIds = [...checkpoint.completed, ...checkpoint.partial];
  const missingRecordIds = requiredRecordIds.filter((id) => !recordsById.has(id));
  const zeroMessageRecords = currentRecords.filter(
    ({ conversation }) => conversation.message_count === 0,
  );
  const incompleteCompletedRecords = checkpoint.completed.filter(
    (id) => recordsById.has(id) && recordsById.get(id)!.conversation.is_complete !== true,
  );
  const warnings: string[] = [];
  if (!checkpoint.listStableEndReached)
    warnings.push('Conversation list did not reach a stable end.');
  if (checkpoint.listMaxScrollReached)
    warnings.push('Conversation list reached its maximum scroll limit.');
  if (checkpoint.partial.length) warnings.push('One or more conversations may be incomplete.');
  if (checkpoint.failed.length) warnings.push('One or more conversations failed.');
  if (checkpoint.pending.length) warnings.push('One or more discovered conversations are pending.');
  if (checkpoint.skippedUnverified.length) {
    warnings.push('One or more conversations were skipped because their channel was unverified.');
  }
  if (missingRecordIds.length) {
    warnings.push('One or more completed/partial checkpoint entries have no stored conversation.');
  }
  if (incompleteCompletedRecords.length) {
    warnings.push('One or more conversations marked completed have an incomplete stored record.');
  }
  if (zeroMessageRecords.length) {
    warnings.push('One or more scraped conversations contain zero messages.');
  }
  const messageKeys = messages.map((message) => `${message.conversation_id}:${message.message_id}`);
  const duplicateMessageIdentities = new Set(messageKeys).size !== messageKeys.length;
  if (duplicateMessageIdentities) {
    warnings.push('Duplicate message identities remain in the exported records.');
  }
  const discoveredEligible =
    checkpoint.discovered.length -
    checkpoint.skippedWhatsapp.length -
    checkpoint.skippedUnverified.length;
  const complete =
    checkpoint.listStableEndReached &&
    !checkpoint.listMaxScrollReached &&
    checkpoint.partial.length === 0 &&
    checkpoint.failed.length === 0 &&
    checkpoint.skippedUnverified.length === 0 &&
    checkpoint.completed.length === discoveredEligible &&
    missingRecordIds.length === 0 &&
    incompleteCompletedRecords.length === 0 &&
    zeroMessageRecords.length === 0 &&
    !duplicateMessageIdentities;
  const finishedAt = new Date().toISOString();
  return {
    run_id: checkpoint.runId,
    started_at: startedAt,
    finished_at: finishedAt,
    duration_seconds: Math.max(0, (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000),
    detected_channel: detectedChannel,
    conversations_discovered: checkpoint.discovered.length,
    conversations_completed: checkpoint.completed.length,
    conversations_partial: checkpoint.partial.length,
    conversations_failed: checkpoint.failed.length,
    conversations_skipped_whatsapp: checkpoint.skippedWhatsapp.length,
    conversations_skipped_unverified: checkpoint.skippedUnverified.length,
    messages_exported: messages.length,
    duplicate_messages_removed: checkpoint.duplicateMessagesRemoved,
    attachments_found: messages.reduce((sum, message) => sum + message.attachment_urls.length, 0),
    completeness_status: complete ? 'complete' : 'incomplete',
    warnings,
  };
}

export function validateRecords(records: RawConversation[], checkpoint: Checkpoint): string[] {
  const issues: string[] = [];
  const currentRecords = recordsForCheckpoint(checkpoint, records);
  const conversationIds = currentRecords.map(({ conversation }) => conversation.conversation_id);
  if (new Set(conversationIds).size !== conversationIds.length) {
    issues.push('Duplicate conversation IDs exist.');
  }
  for (const raw of currentRecords) {
    const ids = raw.messages.map(({ message_id }) => message_id);
    if (new Set(ids).size !== ids.length) {
      issues.push(`Conversation ${raw.conversation.conversation_id} has duplicate message IDs.`);
    }
    if (raw.conversation.message_count !== raw.messages.length) {
      issues.push(`Conversation ${raw.conversation.conversation_id} has a message-count mismatch.`);
    }
    if (raw.messages.length === 0) {
      issues.push(`Conversation ${raw.conversation.conversation_id} contains zero messages.`);
    }
  }
  const availableIds = new Set(conversationIds);
  for (const id of [...checkpoint.completed, ...checkpoint.partial]) {
    if (!availableIds.has(id)) {
      issues.push(`Checkpoint conversation ${id} has no stored conversation record.`);
    }
  }
  for (const id of checkpoint.completed) {
    const raw = currentRecords.find(({ conversation }) => conversation.conversation_id === id);
    if (raw && !raw.conversation.is_complete) {
      issues.push(`Conversation ${id} is marked completed but its record is incomplete.`);
    }
  }
  if (!checkpoint.listStableEndReached) issues.push('Conversation list end was not proven stable.');
  if (checkpoint.listMaxScrollReached)
    issues.push('Conversation list hit its maximum scroll limit.');
  if (checkpoint.skippedUnverified.length) {
    issues.push('One or more conversations were skipped because their channel was unverified.');
  }
  if (checkpoint.partial.length) {
    issues.push(`${checkpoint.partial.length} conversation(s) remain partial.`);
  }
  if (checkpoint.failed.length) {
    issues.push(`${checkpoint.failed.length} conversation(s) remain failed.`);
  }
  if (checkpoint.pending.length) {
    issues.push(`${checkpoint.pending.length} conversation(s) remain pending.`);
  }
  return issues;
}
