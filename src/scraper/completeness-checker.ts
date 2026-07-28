import type { Checkpoint, RawConversation, RunSummary } from '../types.js';

export function recordsForCheckpoint(
  checkpoint: Checkpoint,
  records: RawConversation[],
): RawConversation[] {
  const terminalIds = new Set([...checkpoint.completed, ...checkpoint.partial]);
  return records.filter(({ conversation }) => terminalIds.has(conversation.conversation_id));
}

export function buildRunSummary(
  checkpoint: Checkpoint,
  records: RawConversation[],
  startedAt: string,
  detectedChannel: string,
): RunSummary {
  const currentRecords = recordsForCheckpoint(checkpoint, records);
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
  const discoveredIds = new Set(checkpoint.discovered.map(({ id }) => id));
  const completedIds = new Set(checkpoint.completed);
  const partialIds = new Set(checkpoint.partial);
  const failedIds = new Set(checkpoint.failed);
  const pendingIds = new Set(checkpoint.pending);
  const statusAssignments = [...completedIds, ...partialIds, ...failedIds, ...pendingIds];
  const statusesDoNotOverlap = new Set(statusAssignments).size === statusAssignments.length;
  const structurallyInvalidRecords = currentRecords.filter(({ conversation, messages }) => {
    const expectedStatus = completedIds.has(conversation.conversation_id)
      ? 'completed'
      : partialIds.has(conversation.conversation_id)
        ? 'partial'
        : null;
    return (
      conversation.message_count !== messages.length ||
      messages.some(
        (message, index) =>
          message.conversation_id !== conversation.conversation_id ||
          message.channel !== conversation.channel ||
          message.message_index !== index ||
          (expectedStatus !== null && message.scrape_status !== expectedStatus),
      )
    );
  });
  const allDiscoveredCompleted =
    discoveredIds.size === checkpoint.discovered.length &&
    completedIds.size === checkpoint.completed.length &&
    discoveredIds.size === completedIds.size &&
    [...discoveredIds].every((id) => completedIds.has(id)) &&
    statusesDoNotOverlap;
  const warnings: string[] = [];
  if (!checkpoint.listStableEndReached)
    warnings.push('Conversation list did not reach a stable end.');
  if (checkpoint.listMaxScrollReached)
    warnings.push('Conversation list reached its maximum scroll limit.');
  if (checkpoint.partial.length) warnings.push('One or more conversations may be incomplete.');
  if (checkpoint.failed.length) warnings.push('One or more conversations failed.');
  if (checkpoint.pending.length) warnings.push('One or more discovered conversations are pending.');
  if (discoveredIds.size !== checkpoint.discovered.length) {
    warnings.push('Duplicate conversation identities exist in discovery.');
  }
  if (!statusesDoNotOverlap) {
    warnings.push('One or more conversations appear in multiple checkpoint statuses.');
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
  if (structurallyInvalidRecords.length) {
    warnings.push('One or more stored conversations have inconsistent message metadata.');
  }
  const messageKeys = new Set<string>();
  let messagesExported = 0;
  let attachmentsFound = 0;
  let duplicateMessageIdentities = false;
  for (const { messages } of currentRecords) {
    for (const message of messages) {
      messagesExported += 1;
      attachmentsFound += Math.max(message.attachment_urls.length, message.attachment_names.length);
      const key = `${message.conversation_id}:${message.message_id}`;
      if (messageKeys.has(key)) duplicateMessageIdentities = true;
      else messageKeys.add(key);
    }
  }
  if (duplicateMessageIdentities) {
    warnings.push('Duplicate message identities remain in the exported records.');
  }
  const complete =
    checkpoint.listStableEndReached &&
    !checkpoint.listMaxScrollReached &&
    checkpoint.partial.length === 0 &&
    checkpoint.failed.length === 0 &&
    checkpoint.pending.length === 0 &&
    allDiscoveredCompleted &&
    missingRecordIds.length === 0 &&
    incompleteCompletedRecords.length === 0 &&
    zeroMessageRecords.length === 0 &&
    structurallyInvalidRecords.length === 0 &&
    !duplicateMessageIdentities;
  const finishedAt = new Date().toISOString();
  return {
    run_id: checkpoint.runId,
    started_at: startedAt,
    finished_at: finishedAt,
    duration_seconds: Math.max(0, (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000),
    detected_channel: detectedChannel,
    conversations_discovered: discoveredIds.size,
    conversations_completed: completedIds.size,
    conversations_partial: partialIds.size,
    conversations_failed: failedIds.size,
    messages_exported: messagesExported,
    duplicate_messages_removed: checkpoint.duplicateMessagesRemoved,
    attachments_found: attachmentsFound,
    completeness_status: complete ? 'complete' : 'incomplete',
    warnings,
  };
}

export function validateRecords(records: RawConversation[], checkpoint: Checkpoint): string[] {
  const issues: string[] = [];
  const discoveredIds = new Set(checkpoint.discovered.map(({ id }) => id));
  const statusAssignments = [
    ...checkpoint.completed,
    ...checkpoint.partial,
    ...checkpoint.failed,
    ...checkpoint.pending,
  ];
  if (new Set(statusAssignments).size !== statusAssignments.length) {
    issues.push('One or more conversations appear in multiple checkpoint statuses.');
  }
  if (discoveredIds.size !== checkpoint.discovered.length) {
    issues.push('Duplicate conversation identities exist in discovery.');
  }
  const statusAssignmentCounts = new Map<string, number>();
  for (const id of statusAssignments) {
    statusAssignmentCounts.set(id, (statusAssignmentCounts.get(id) ?? 0) + 1);
  }
  if ([...discoveredIds].some((id) => (statusAssignmentCounts.get(id) ?? 0) !== 1)) {
    issues.push('One or more discovered conversations do not have exactly one checkpoint status.');
  }
  if (statusAssignments.some((id) => !discoveredIds.has(id))) {
    issues.push('One or more checkpoint statuses refer to an undiscovered conversation.');
  }
  const currentRecords = recordsForCheckpoint(checkpoint, records);
  const conversationIds = currentRecords.map(({ conversation }) => conversation.conversation_id);
  const recordsById = new Map(
    currentRecords.map((raw) => [raw.conversation.conversation_id, raw] as const),
  );
  if (new Set(conversationIds).size !== conversationIds.length) {
    issues.push('Duplicate conversation IDs exist.');
  }
  for (const raw of currentRecords) {
    const conversationId = raw.conversation.conversation_id;
    const ids = raw.messages.map(({ message_id }) => message_id);
    if (new Set(ids).size !== ids.length) {
      issues.push(`Conversation ${conversationId} has duplicate message IDs.`);
    }
    if (raw.conversation.message_count !== raw.messages.length) {
      issues.push(`Conversation ${conversationId} has a message-count mismatch.`);
    }
    if (raw.messages.length === 0) {
      issues.push(`Conversation ${conversationId} contains zero messages.`);
    }
    if (raw.messages.some((message) => message.conversation_id !== conversationId)) {
      issues.push(
        `Conversation ${conversationId} contains messages assigned to another conversation.`,
      );
    }
    if (raw.messages.some((message, index) => message.message_index !== index)) {
      issues.push(`Conversation ${conversationId} has non-sequential message indexes.`);
    }
    if (raw.messages.some((message) => message.channel !== raw.conversation.channel)) {
      issues.push(`Conversation ${conversationId} has inconsistent message channels.`);
    }
    const expectedStatus = checkpoint.completed.includes(conversationId)
      ? 'completed'
      : checkpoint.partial.includes(conversationId)
        ? 'partial'
        : null;
    if (
      expectedStatus &&
      raw.messages.some((message) => message.scrape_status !== expectedStatus)
    ) {
      issues.push(
        `Conversation ${conversationId} has message scrape statuses inconsistent with its checkpoint status.`,
      );
    }
  }
  const availableIds = new Set(recordsById.keys());
  for (const id of [...checkpoint.completed, ...checkpoint.partial]) {
    if (!availableIds.has(id)) {
      issues.push(`Checkpoint conversation ${id} has no stored conversation record.`);
    }
  }
  for (const id of checkpoint.completed) {
    const raw = recordsById.get(id);
    if (raw && !raw.conversation.is_complete) {
      issues.push(`Conversation ${id} is marked completed but its record is incomplete.`);
    }
  }
  if (!checkpoint.listStableEndReached) issues.push('Conversation list end was not proven stable.');
  if (checkpoint.listMaxScrollReached)
    issues.push('Conversation list hit its maximum scroll limit.');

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
