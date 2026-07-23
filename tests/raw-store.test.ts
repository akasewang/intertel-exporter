import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { RawStore } from '../src/storage/raw-store.js';
import { fixtureRawConversation } from './fixtures.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

describe('raw conversation storage', () => {
  it('loads legacy language-specific fields into the neutral chat schema', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-raw-store-'));
    temporaryDirectories.push(directory);
    const config = {
      ...loadConfig(),
      rawDirectory: path.join(directory, 'raw'),
    };
    const store = new RawStore(config);
    const legacy = JSON.parse(JSON.stringify(fixtureRawConversation()));
    legacy.conversation.original_transcript_spanish = legacy.conversation.conversation_chat;
    legacy.conversation.translated_transcript_english = 'Old converted conversation';
    delete legacy.conversation.conversation_chat;
    for (const message of legacy.messages) {
      message.original_text_spanish = message.chat;
      message.translated_text_english = 'Old converted chat';
      message.translation_status = 'completed';
      delete message.chat;
    }
    await fs.mkdir(config.rawDirectory, { recursive: true });
    await fs.writeFile(
      path.join(config.rawDirectory, 'conversation-1.json'),
      JSON.stringify(legacy),
    );

    const loaded = await store.loadRawAll();
    expect(loaded[0]!.conversation.conversation_chat).toContain('Hola');
    expect(loaded[0]!.messages[0]!.chat).toBe('Hola,\n"mundo"');
    expect(loaded[0]!.conversation).not.toHaveProperty('translated_transcript_english');
    expect(loaded[0]!.messages[0]).not.toHaveProperty('translated_text_english');
    expect(loaded[0]!.messages[0]).not.toHaveProperty('translation_status');
  });
});
