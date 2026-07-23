import { Writable } from 'node:stream';
import pino from 'pino';
import type { AppConfig } from './config.js';

const redactPaths = [
  'password',
  '*.password',
  'token',
  '*.token',
  'cookie',
  '*.cookie',
  'authorization',
  '*.authorization',
  'apiKey',
  '*.apiKey',
  'email',
  '*.email',
  'phone',
  '*.phone',
  'messageText',
  '*.messageText',
];

export type LogLevelName = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  time: string;
  level: LogLevelName;
  message: string;
}

/** Receives every emitted log line, already redacted by pino. */
export type LogListener = (entry: LogEntry) => void;

function levelName(value: unknown): LogLevelName {
  const level = typeof value === 'number' ? value : 30;
  if (level >= 50) return 'error';
  if (level >= 40) return 'warn';
  if (level <= 20) return 'debug';
  return 'info';
}

/**
 * Fans the same redacted log lines out to a listener so the browser panel can show them. The
 * relay parses pino's own JSON output, which means nothing bypasses the redaction rules.
 */
export function createLogRelay(): { stream: Writable; listen: (listener: LogListener) => void } {
  let listener: LogListener | null = null;
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      if (listener) {
        for (const line of String(chunk).split('\n')) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            listener({
              time: typeof parsed.time === 'string' ? parsed.time : new Date().toISOString(),
              level: levelName(parsed.level),
              message: typeof parsed.msg === 'string' ? parsed.msg : line,
            });
          } catch {
            /* a line that is not JSON is simply not mirrored */
          }
        }
      }
      callback();
    },
  });
  return {
    stream,
    listen: (next) => {
      listener = next;
    },
  };
}

export function createLogger(config: AppConfig, relay?: Writable) {
  const options = {
    level: config.LOG_LEVEL,
    redact: { paths: redactPaths, censor: '[REDACTED]' },
    base: null,
    timestamp: pino.stdTimeFunctions.isoTime,
  };
  if (!relay) return pino(options);
  // Each destination needs the configured level explicitly: multistream defaults a stream to
  // "info", which would silently drop debug lines from the terminal as well as the panel.
  return pino(
    options,
    pino.multistream([
      { stream: process.stdout, level: config.LOG_LEVEL },
      { stream: relay, level: config.LOG_LEVEL },
    ]),
  );
}

export type Logger = ReturnType<typeof createLogger>;
