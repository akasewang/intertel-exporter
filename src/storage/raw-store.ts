import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { rawConversationSchema, type RawConversation } from '../types.js';
import { atomicWriteJson, listJsonFiles, readJson, safeFilename } from '../utils/files.js';

export class RawStore {
  constructor(private readonly config: AppConfig) {}

  async save(raw: RawConversation): Promise<void> {
    const validated = rawConversationSchema.parse(raw);
    await atomicWriteJson(
      path.join(this.config.rawDirectory, `${safeFilename(raw.conversation.conversation_id)}.json`),
      validated,
    );
  }

  async load(conversationId: string): Promise<RawConversation | null> {
    const value = await readJson(
      path.join(this.config.rawDirectory, `${safeFilename(conversationId)}.json`),
    );
    return value ? rawConversationSchema.parse(value) : null;
  }

  async loadRawAll(): Promise<RawConversation[]> {
    const files = await listJsonFiles(this.config.rawDirectory);
    const values = await Promise.all(
      files.map(async (file) =>
        rawConversationSchema.parse(JSON.parse(await fs.readFile(file, 'utf8'))),
      ),
    );
    return values.sort((a, b) =>
      a.conversation.conversation_id.localeCompare(b.conversation.conversation_id),
    );
  }
}
