import fs from 'node:fs/promises';
import path from 'node:path';
import { timestampForFilename } from './time.js';
import { sha256 } from './hash.js';

const lockedOutputFallbacks = new Map<string, string>();

export async function ensureDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readJson(filePath: string): Promise<unknown | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function atomicWrite(
  filePath: string,
  contents: string | Uint8Array,
  backup = false,
  versionWhenLocked = false,
): Promise<string> {
  await ensureDirectory(path.dirname(filePath));
  if (backup && (await pathExists(filePath))) {
    const extension = path.extname(filePath);
    const stem = filePath.slice(0, -extension.length || undefined);
    await fs.copyFile(filePath, `${stem}.${timestampForFilename()}${extension}.bak`);
  }
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, contents);
  const knownFallback = versionWhenLocked ? lockedOutputFallbacks.get(filePath) : undefined;
  if (knownFallback) {
    try {
      await fs.rename(temporary, knownFallback);
      return knownFallback;
    } catch {
      lockedOutputFallbacks.delete(filePath);
    }
  }
  let lastError: unknown;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await fs.rename(temporary, filePath);
      return filePath;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') || attempt === 5) break;
      await new Promise((resolve) => setTimeout(resolve, attempt * 200));
    }
  }

  const errorCode = (lastError as NodeJS.ErrnoException | undefined)?.code;
  if (versionWhenLocked && ['EPERM', 'EACCES', 'EBUSY'].includes(errorCode ?? '')) {
    const extension = path.extname(filePath);
    const stem = extension ? filePath.slice(0, -extension.length) : filePath;
    const fallback = `${stem}.${timestampForFilename()}.${Date.now()}.new${extension}`;
    try {
      await fs.rename(temporary, fallback);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    lockedOutputFallbacks.set(filePath, fallback);
    process.stderr.write(
      `Output file is locked and could not be replaced: ${filePath}\n` +
        `The updated export was saved instead as: ${fallback}\n` +
        `Close the open file and run "npm run validate" to refresh the standard filename.\n`,
    );
    return fallback;
  }
  await fs.rm(temporary, { force: true }).catch(() => undefined);
  throw lastError;
}

export async function atomicWriteJson(
  filePath: string,
  value: unknown,
  backup = false,
  versionWhenLocked = false,
): Promise<string> {
  return atomicWrite(filePath, `${JSON.stringify(value, null, 2)}\n`, backup, versionWhenLocked);
}

export async function listJsonFiles(directory: string): Promise<string[]> {
  try {
    return (await fs.readdir(directory))
      .filter((file) => file.endsWith('.json'))
      .map((file) => path.join(directory, file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export function safeFilename(value: string): string {
  const sanitized =
    value
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 120)
      .replace(/[. ]+$/, '') || 'item';
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(sanitized)
    ? `_${sanitized}`
    : sanitized;
}

export function safeIdentifierFilename(value: string): string {
  const sanitized = safeFilename(value);
  if (sanitized === value && value === value.toLowerCase()) return sanitized;
  const suffix = `-${sha256(value).slice(0, 16)}`;
  return `${sanitized.slice(0, 120 - suffix.length)}${suffix}`;
}
