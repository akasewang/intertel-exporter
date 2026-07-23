import { describe, expect, it } from 'vitest';
import { classifyChannel } from '../src/calibration/channel-detector.js';
import { deduplicateMessages } from '../src/scraper/message-parser.js';
import { fixtureRawConversation } from './fixtures.js';

describe('deduplication and channel safeguards', () => {
  it('deduplicates messages without losing their chat text', () => {
    const message = fixtureRawConversation().messages[0]!;
    const result = deduplicateMessages([message, { ...message }]);
    expect(result.messages).toHaveLength(1);
    expect(result.duplicatesRemoved).toBe(1);
    expect(result.messages[0]!.chat).toBe(message.chat);
  });

  it('blocks WhatsApp before applying the Facebook allowlist', () => {
    expect(classifyChannel('Facebook', 'WhatsApp')).toBe('whatsapp');
    expect(classifyChannel('Messenger')).toBe('messenger');
    expect(classifyChannel('Unknown inbox')).toBe('unverified');
  });
});
