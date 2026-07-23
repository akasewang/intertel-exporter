import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { atomicWrite, safeFilename } from '../src/utils/files.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

describe('atomic output writes', () => {
  it('writes a versioned output instead of failing when Windows keeps the destination locked', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-locked-output-'));
    temporaryDirectories.push(directory);
    const destination = path.join(directory, 'export.xlsx');
    await fs.writeFile(destination, 'old');

    const originalRename = fs.rename.bind(fs);
    const rename = vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
      if (target === destination) {
        throw Object.assign(new Error('locked'), { code: 'EPERM' });
      }
      return originalRename(source, target);
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const writtenPath = await atomicWrite(destination, 'new', false, true);

    expect(rename).toHaveBeenCalled();
    expect(writtenPath).toMatch(/\.new\.xlsx$/);
    expect(await fs.readFile(writtenPath, 'utf8')).toBe('new');
    expect(await fs.readFile(destination, 'utf8')).toBe('old');
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Output file is locked'));
  });

  it('produces non-empty, Windows-safe filenames', () => {
    expect(safeFilename('CON')).toBe('_CON');
    expect(safeFilename('...')).toBe('item');
    expect(safeFilename('case/123')).toBe('case_123');
  });
});
