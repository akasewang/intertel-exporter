import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';
import { readJson } from './utils/files.js';
import { selectorConfigSchema, type SelectorConfig } from './types.js';

const booleanString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');
const positiveInteger = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const nonEmptyString = (fallback: string) => z.string().trim().min(1).default(fallback);
const optionalPositiveNumber = z.preprocess(
  (value) =>
    value === undefined || (typeof value === 'string' && value.trim() === '') ? null : value,
  z.union([z.coerce.number().finite().positive(), z.null()]),
);

export function parseSessionMaxAgeHours(value: unknown): number | null {
  return optionalPositiveNumber.parse(value);
}
const timeZoneString = nonEmptyString('America/Mexico_City').refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}, 'must be a valid IANA time zone');

const environmentSchema = z.object({
  INTERTEL_URL: z.string().url().default('https://app.intertelconversa.com/app'),
  BROWSER_HEADLESS: booleanString,
  SESSION_MAX_AGE_HOURS: optionalPositiveNumber,
  DELAY_BETWEEN_CONVERSATIONS_MS: positiveInteger(50),
  DELAY_AFTER_NAVIGATION_MS: positiveInteger(400),
  DELAY_AFTER_SCROLL_MS: positiveInteger(120),
  EXPORT_CONCURRENCY: positiveInteger(1),
  MAX_LIST_SCROLLS: positiveInteger(10_000),
  MAX_MESSAGE_SCROLLS: positiveInteger(300),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TIMEZONE: timeZoneString,
});

export type AppConfig = ReturnType<typeof loadConfig>;

export function loadConfig() {
  const env = environmentSchema.parse(process.env);
  const root = process.cwd();
  return {
    ...env,
    root,
    selectorsPath: path.join(root, 'config', 'selectors.json'),
    exampleSelectorsPath: path.join(root, 'config', 'selectors.example.json'),
    profileDirectory: path.join(root, 'data', 'browser-profile'),
    sessionStatePath: path.join(root, 'data', 'session-state.json'),
    rawDirectory: path.join(root, 'data', 'raw'),
    checkpointDirectory: path.join(root, 'data', 'checkpoints'),
    screenshotDirectory: path.join(root, 'data', 'screenshots'),
    errorDirectory: path.join(root, 'data', 'errors'),
    defaultOutputDirectory: path.join(root, 'output'),
  };
}

export async function loadSelectors(config: AppConfig): Promise<SelectorConfig> {
  const raw = await readJson(config.selectorsPath);
  if (!raw) {
    throw new Error(`Selectors are not calibrated. Run "npm run calibrate" first.`);
  }
  const parsed = selectorConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `The saved selector calibration is outdated or invalid. Run "npm run calibrate" again. ${parsed.error.issues
        .map(({ path: issuePath, message }) => `${issuePath.join('.') || 'config'}: ${message}`)
        .join('; ')}`,
    );
  }
  return parsed.data;
}
