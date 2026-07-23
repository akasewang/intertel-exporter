import { describe, expect, it } from 'vitest';
import { createLogger, createLogRelay, type LogEntry } from '../src/logger.js';
import type { AppConfig } from '../src/config.js';
import { RunProgress, WORKBOOK_FILE } from '../src/export/run-progress.js';

describe('run progress', () => {
  it('counts every outcome and reports how much is staged for the workbook', async () => {
    const progress = new RunProgress();
    await progress.planned(4);
    await progress.startConversation(0, 'Juan Pérez', 'conv-0');
    expect(progress.snapshot().title).toBe('Juan Pérez');
    expect(progress.snapshot().note).toContain('Conversation 1 of 4');

    await progress.finishConversation('completed', 12);
    await progress.finishConversation('partial', 5);
    await progress.finishConversation('failed', 0);
    await progress.finishConversation('skipped', 0);

    const state = progress.snapshot();
    expect(state.processed).toBe(4);
    expect(state.messages).toBe(17);
    expect(state.tiles.map(({ label, value }) => [label, value])).toEqual([
      ['Completed', 1],
      ['Partial', 1],
      ['Failed', 1],
      ['Skipped', 1],
    ]);
    expect(state.tiles[2]?.tone).toBe('bad');
    expect(state.note).toContain('4 conversation(s) staged');

    await progress.wroteWorkbook(3, 17);
    expect(progress.snapshot().sheet).toEqual({
      file: WORKBOOK_FILE,
      detail: '3 conversations · 17 message rows',
      when: expect.stringContaining('saved'),
    });

    await progress.finishConversation('completed', 4);
    expect(progress.snapshot().note).toContain('2 conversation(s) staged since the last workbook');
  });

  it('marks an incomplete run without claiming it failed', async () => {
    const progress = new RunProgress();
    await progress.planned(2);
    await progress.finished('incomplete');
    expect(progress.snapshot().badge).toBe('INCOMPLETE');
    expect(progress.snapshot().trackState).toBe('warn');

    const stopped = new RunProgress();
    await stopped.failed('The Intertel browser was closed during the run.');
    expect(stopped.snapshot().trackState).toBe('failed');
  });

  it('keeps only the tail of the log', () => {
    const progress = new RunProgress();
    for (let index = 0; index < 45; index += 1) {
      progress.log({
        time: '2025-01-03T14:00:00.000Z',
        level: 'info',
        message: `line ${index}`,
      });
    }
    const logs = progress.snapshot().logs;
    expect(logs).toHaveLength(30);
    expect(logs[0]?.message).toBe('line 15');
    expect(logs.at(-1)?.message).toBe('line 44');
    expect(logs[0]?.time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it('mirrors redacted pino output into the panel feed', async () => {
    const relay = createLogRelay();
    const progress = new RunProgress();
    relay.listen((entry) => progress.log(entry));

    await new Promise<void>((resolve) => {
      relay.stream.write(
        `${JSON.stringify({
          level: 40,
          time: '2025-01-03T14:00:00.000Z',
          msg: 'Retrying conversation scrape',
        })}\n`,
        () => resolve(),
      );
    });

    const logs = progress.snapshot().logs;
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ level: 'warn', message: 'Retrying conversation scrape' });
  });

  it('honours the configured level on both destinations and keeps redaction', async () => {
    const relay = createLogRelay();
    const seen: LogEntry[] = [];
    relay.listen((entry) => seen.push(entry));
    // A stream added without an explicit level would silently drop debug lines.
    const logger = createLogger({ LOG_LEVEL: 'debug' } as AppConfig, relay.stream);

    logger.debug('scroll cycle');
    logger.info({ token: 'secret' }, 'Processing conversation');
    await new Promise((resolve) => setImmediate(resolve));

    expect(seen.map(({ level }) => level)).toEqual(['debug', 'info']);
    expect(seen[1]?.message).toBe('Processing conversation');
    // Only the message reaches the panel, and pino has already redacted the payload.
    expect(JSON.stringify(seen)).not.toContain('secret');
  });
});
