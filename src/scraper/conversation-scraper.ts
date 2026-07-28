import type { Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { DiscoveredConversation, RawConversation, SelectorConfig } from '../types.js';
import {
  classifyChannel,
  readVisibleChannelEvidence,
  type ChannelClassification,
} from '../calibration/channel-detector.js';
import { nowIso } from '../utils/time.js';
import { downloadAttachments } from './attachment-parser.js';
import { extractConversationMetadata } from './dom-extract.js';
import { loadCompleteMessageHistory } from './message-history.js';

export async function detectOpenConversationChannel(
  page: Page,
  discovery: DiscoveredConversation,
  selectors: SelectorConfig,
): Promise<ChannelClassification> {
  const indicator = classifyChannel(
    ...(await readVisibleChannelEvidence(
      page,
      selectors.channelIndicator,
      selectors.conversationList,
    )),
  );
  if (indicator !== 'unknown') return indicator;
  const hint = classifyChannel(discovery.channelHint);
  if (hint !== 'unknown') return hint;
  return classifyChannel(
    ...(await readVisibleChannelEvidence(
      page,
      selectors.currentChannel,
      selectors.conversationList,
    )),
  );
}

function transcript(messages: RawConversation['messages']): string {
  return messages
    .map((message) => {
      const timestamp = message.timestamp_raw ?? 'unknown time';
      const sender = message.sender_name ?? message.sender_role;
      const attachments = message.attachment_names.length
        ? message.attachment_names
        : message.attachment_urls;
      const suffix = attachments.map((value) => `[Attachment: ${value}]`).join(' ');
      return `[${timestamp}] ${sender}: ${[message.chat, suffix].filter(Boolean).join(' ')}`;
    })
    .join('\n');
}

export function refreshConversationSummary(raw: RawConversation): RawConversation {
  const first = raw.messages[0]?.timestamp_iso ?? raw.messages[0]?.timestamp_raw ?? null;
  const last = raw.messages.at(-1)?.timestamp_iso ?? raw.messages.at(-1)?.timestamp_raw ?? null;
  return {
    messages: raw.messages,
    conversation: {
      ...raw.conversation,
      first_message_at: first,
      last_message_at: last,
      message_count: raw.messages.length,
      conversation_chat: transcript(raw.messages),
    },
  };
}

export async function scrapeOpenConversation(
  page: Page,
  discovery: DiscoveredConversation,
  channel: string,
  selectors: SelectorConfig,
  config: AppConfig,
  logger: Logger,
  maximumScrolls: number,
  download: boolean,
  outputDirectory: string,
  onMessageProgress?: (messages: RawConversation['messages']) => Promise<void>,
  onMessageCycle?: (messages: RawConversation['messages']) => void,
): Promise<{ raw: RawConversation; duplicatesRemoved: number }> {
  const { title, status, assignedAgent, team, labels } = await extractConversationMetadata(
    page,
    selectors,
  );
  const history = await loadCompleteMessageHistory(
    page,
    discovery.id,
    channel,
    selectors,
    config,
    logger,
    maximumScrolls,
    onMessageProgress,
    onMessageCycle,
  );
  const completenessNotes = [...history.notes];
  let attachmentsComplete = true;
  if (download) {
    const attachmentResult = await downloadAttachments(
      page,
      outputDirectory,
      discovery.id,
      history.messages.flatMap(({ attachment_urls }) => attachment_urls),
    );
    attachmentsComplete = attachmentResult.failed === 0;
    if (!attachmentsComplete) {
      completenessNotes.push(
        `${attachmentResult.failed} of ${attachmentResult.requested} attachment(s) could not be downloaded.`,
      );
      logger.warn(
        {
          conversationId: discovery.id,
          attachmentsRequested: attachmentResult.requested,
          attachmentsAvailable: attachmentResult.available,
          attachmentsFailed: attachmentResult.failed,
        },
        'One or more requested attachments could not be downloaded',
      );
    }
  }
  const isComplete = history.complete && attachmentsComplete;
  const messages = history.messages.map((message) => ({
    ...message,
    scrape_status: isComplete ? ('completed' as const) : ('partial' as const),
  }));
  const raw = refreshConversationSummary({
    conversation: {
      conversation_id: discovery.id,
      channel,
      contact_id:
        discovery.stableAttributes['data-contact-id'] ??
        discovery.stableAttributes['data-id'] ??
        null,
      contact_name: title ?? discovery.contactName,
      status,
      assigned_agent: assignedAgent,
      team,
      labels,
      created_at: null,
      last_activity_at: null,
      first_message_at: null,
      last_message_at: null,
      message_count: 0,
      conversation_chat: '',
      is_complete: isComplete,
      completeness_notes: completenessNotes,
      scraped_at: nowIso(),
    },
    messages,
  });
  return { raw, duplicatesRemoved: history.duplicatesRemoved };
}
