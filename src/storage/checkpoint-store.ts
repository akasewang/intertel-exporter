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

export class CheckpointStore {
  readonly filePath: string;
  private checkpoint: Checkpoint;
  /** Serialises writes so parallel workers cannot interleave two saves of the same file. */
  private writing: Promise<void> = Promise.resolve();

  private constructor(filePath: string, checkpoint: Checkpoint) {
    this.filePath = filePath;
    this.checkpoint = checkpoint;
  }

  static async open(config: AppConfig, resume: boolean): Promise<CheckpointStore> {
    const filePath = path.join(config.checkpointDirectory, 'export-checkpoint.json');
    const existing = resume ? await readJson(filePath) : null;
    const checkpoint = existing
      ? checkpointSchema.parse(existing)
      : checkpointSchema.parse({
          version: 1,
          updatedAt: nowIso(),
          runId: randomUUID(),
          listStableEndReached: false,
          listMaxScrollReached: false,
          discovered: [],
          completed: [],
          partial: [],
          failed: [],
          skippedWhatsapp: [],
          skippedUnverified: [],
          pending: [],
          errors: [],
          duplicateMessagesRemoved: 0,
        });
    const store = new CheckpointStore(filePath, checkpoint);
    await store.save();
    return store;
  }

  snapshot(): Checkpoint {
    return structuredClone(this.checkpoint);
  }

  async save(): Promise<void> {
    // Callers mutate the in-memory checkpoint synchronously before awaiting, so queueing the
    // writes keeps every save consistent while never dropping one.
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
  ): Promise<void> {
    this.checkpoint.discovered = conversations;
    this.checkpoint.listStableEndReached = stableEndReached;
    this.checkpoint.listMaxScrollReached = maxScrollReached;
    const terminal = new Set([
      ...this.checkpoint.completed,
      ...this.checkpoint.partial,
      ...this.checkpoint.failed,
      ...this.checkpoint.skippedWhatsapp,
      ...this.checkpoint.skippedUnverified,
    ]);
    this.checkpoint.pending = conversations.map(({ id }) => id).filter((id) => !terminal.has(id));
    await this.save();
  }

  async mark(
    id: string,
    status: 'completed' | 'partial' | 'failed' | 'skippedWhatsapp' | 'skippedUnverified',
  ): Promise<void> {
    for (const key of [
      'completed',
      'partial',
      'failed',
      'skippedWhatsapp',
      'skippedUnverified',
      'pending',
    ] as const) {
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

  async addDuplicateMessages(count: number): Promise<void> {
    this.checkpoint.duplicateMessagesRemoved += count;
    await this.save();
  }
}
