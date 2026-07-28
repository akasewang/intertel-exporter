import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config.js';
import {
  checkpointSchema,
  type Checkpoint,
  type DiscoveredConversation,
  type ErrorRecord,
} from '../types.js';
import { atomicWriteJson, readJson } from '../utils/files.js';
import { nowIso } from '../utils/time.js';

function attributedDuplicateTotal(checkpoint: Checkpoint): number {
  return Object.values(checkpoint.duplicateMessagesRemovedByConversation).reduce(
    (total, value) => total + value,
    0,
  );
}

export class CheckpointStore {
  readonly filePath: string;
  private checkpoint: Checkpoint;
  private writing: Promise<void> = Promise.resolve();

  private constructor(filePath: string, checkpoint: Checkpoint) {
    this.filePath = filePath;
    this.checkpoint = checkpoint;
  }

  static async open(config: AppConfig, resume: boolean): Promise<CheckpointStore> {
    const filePath = path.join(config.checkpointDirectory, 'export-checkpoint.json');
    const existing = resume ? await readJson(filePath) : null;
    const openedAt = nowIso();
    const checkpoint = existing
      ? checkpointSchema.parse(existing)
      : checkpointSchema.parse({
          version: 1,
          startedAt: openedAt,
          updatedAt: openedAt,
          runId: randomUUID(),
          listStableEndReached: false,
          listMaxScrollReached: false,
          discovered: [],
          completed: [],
          partial: [],
          failed: [],
          pending: [],
          errors: [],
          duplicateMessagesRemoved: 0,
          duplicateMessagesRemovedByConversation: {},
        });
    const store = new CheckpointStore(filePath, checkpoint);
    if (!existing) await store.save();
    return store;
  }

  snapshot(): Checkpoint {
    return structuredClone(this.checkpoint);
  }

  async save(): Promise<void> {
    this.writing = this.writing.then(async () => {
      this.checkpoint.updatedAt = nowIso();
      this.checkpoint = checkpointSchema.parse(this.checkpoint);
      await atomicWriteJson(this.filePath, this.checkpoint);
    });
    await this.writing;
  }

  async setDiscovery(
    conversations: DiscoveredConversation[],
    stableEndReached: boolean,
    maxScrollReached: boolean,
    replaceScope = false,
  ): Promise<void> {
    const uniqueConversations = [...new Map(conversations.map((item) => [item.id, item])).values()];
    if (replaceScope) {
      const currentIds = new Set(uniqueConversations.map(({ id }) => id));
      const legacyUnattributed = Math.max(
        0,
        this.checkpoint.duplicateMessagesRemoved - attributedDuplicateTotal(this.checkpoint),
      );
      for (const key of ['completed', 'partial', 'failed'] as const) {
        this.checkpoint[key] = this.checkpoint[key].filter((id) => currentIds.has(id));
      }
      this.checkpoint.errors = this.checkpoint.errors.filter(
        ({ conversation_id }) => conversation_id === null || currentIds.has(conversation_id),
      );
      this.checkpoint.duplicateMessagesRemovedByConversation = Object.fromEntries(
        Object.entries(this.checkpoint.duplicateMessagesRemovedByConversation).filter(([id]) =>
          currentIds.has(id),
        ),
      );
      this.checkpoint.duplicateMessagesRemoved =
        legacyUnattributed + attributedDuplicateTotal(this.checkpoint);
    }
    this.checkpoint.discovered = uniqueConversations;
    this.checkpoint.listStableEndReached = stableEndReached;
    this.checkpoint.listMaxScrollReached = maxScrollReached;
    const terminal = new Set([
      ...this.checkpoint.completed,
      ...this.checkpoint.partial,
      ...this.checkpoint.failed,
    ]);
    this.checkpoint.pending = uniqueConversations
      .map(({ id }) => id)
      .filter((id) => !terminal.has(id));
    await this.save();
  }

  async mark(id: string, status: 'completed' | 'partial' | 'failed'): Promise<void> {
    for (const key of ['completed', 'partial', 'failed', 'pending'] as const) {
      this.checkpoint[key] = this.checkpoint[key].filter((value) => value !== id);
    }
    this.checkpoint[status].push(id);
    if (status === 'completed') {
      this.checkpoint.errors = this.checkpoint.errors.filter(
        ({ conversation_id }) => conversation_id !== id,
      );
    }
    await this.save();
  }

  async addError(error: ErrorRecord): Promise<void> {
    this.checkpoint.errors.push(error);
    await this.save();
  }

  async setDuplicateMessagesRemoved(conversationId: string, count: number): Promise<void> {
    const legacyUnattributed = Math.max(
      0,
      this.checkpoint.duplicateMessagesRemoved - attributedDuplicateTotal(this.checkpoint),
    );
    this.checkpoint.duplicateMessagesRemovedByConversation[conversationId] = count;
    this.checkpoint.duplicateMessagesRemoved =
      legacyUnattributed + attributedDuplicateTotal(this.checkpoint);
    await this.save();
  }
}
