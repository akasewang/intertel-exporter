import path from 'node:path';
import type { AppConfig } from '../config.js';
import { rawConversationSchema, type RawConversation } from '../types.js';
import {
  atomicWriteJson,
  listJsonFiles,
  readJson,
  safeFilename,
  safeIdentifierFilename,
} from '../utils/files.js';

const RAW_READ_BATCH_SIZE = 32;

export class RawStore {
  constructor(private readonly config: AppConfig) {}

  async save(raw: RawConversation): Promise<void> {
    const validated = rawConversationSchema.parse(raw);
    await atomicWriteJson(
      path.join(
        this.config.rawDirectory,
        `${safeIdentifierFilename(raw.conversation.conversation_id)}.json`,
      ),
      validated,
    );
  }

  async load(conversationId: string): Promise<RawConversation | null> {
    const filename = safeIdentifierFilename(conversationId);
    let value = await readJson(path.join(this.config.rawDirectory, `${filename}.json`));
    if (!value && filename !== safeFilename(conversationId)) {
      value = await readJson(
        path.join(this.config.rawDirectory, `${safeFilename(conversationId)}.json`),
      );
    }
    return value ? rawConversationSchema.parse(value) : null;
  }

  async loadRawAll(): Promise<RawConversation[]> {
    const files = await listJsonFiles(this.config.rawDirectory);
    const values: RawConversation[] = [];
    for (let offset = 0; offset < files.length; offset += RAW_READ_BATCH_SIZE) {
      const batch = files.slice(offset, offset + RAW_READ_BATCH_SIZE);
      values.push(
        ...(await Promise.all(
          batch.map(async (file) => rawConversationSchema.parse(await readJson(file))),
        )),
      );
    }
    const newestByConversation = new Map<string, RawConversation>();
    for (const value of values) {
      const id = value.conversation.conversation_id;
      const existing = newestByConversation.get(id);
      if (
        !existing ||
        Date.parse(value.conversation.scraped_at) >= Date.parse(existing.conversation.scraped_at)
      ) {
        newestByConversation.set(id, value);
      }
    }
    return [...newestByConversation.values()].sort((a, b) =>
      a.conversation.conversation_id.localeCompare(b.conversation.conversation_id),
    );
  }
}
