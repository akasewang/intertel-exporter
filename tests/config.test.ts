import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, loadSelectors } from '../src/config.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of temporaryDirectories.splice(0)) {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

describe('selector configuration', () => {
  it('requires recalibration when an older file has no Load more selection', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-config-'));
    temporaryDirectories.push(directory);
    const selectorsPath = path.join(directory, 'selectors.json');
    await fs.writeFile(
      selectorsPath,
      JSON.stringify({
        version: 1,
        calibratedAt: null,
        currentChannel: [],
        conversationList: [],
        conversationCard: [],
        conversationTitle: [],
        channelIndicator: [],
        messageHistory: [],
        messageRow: [],
        messageText: [],
        messageTimestamp: [],
        messageSender: [],
        attachment: [],
        conversationStatus: [],
        assignedAgent: [],
        team: [],
        labels: [],
      }),
    );

    await expect(loadSelectors({ ...loadConfig(), selectorsPath })).rejects.toThrow(
      /outdated or invalid.*calibrate/i,
    );
  });

  it('rejects an invalid timestamp timezone instead of silently losing dates', () => {
    vi.stubEnv('TIMEZONE', 'Not/A_Timezone');
    expect(() => loadConfig()).toThrow(/valid IANA time zone/i);
  });
});
