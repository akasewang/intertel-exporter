import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openPersistentBrowser, purgeStoredCredentials } from '../src/browser/browser-manager.js';
import { enforceSessionPolicy, recordAuthenticatedSession } from '../src/browser/session-policy.js';
import { loadConfig, parseSessionMaxAgeHours } from '../src/config.js';
import { createLogger } from '../src/logger.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

async function testConfig(maximumAgeHours: number | null) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-session-policy-'));
  temporaryDirectories.push(directory);
  return {
    ...loadConfig(),
    INTERTEL_URL: 'https://app.intertel.test/app',
    SESSION_MAX_AGE_HOURS: maximumAgeHours,
    profileDirectory: path.join(directory, 'browser-profile'),
    sessionStatePath: path.join(directory, 'session-state.json'),
  };
}

describe('browser session security', () => {
  it('parses six-hour and unlimited session policies without accepting unsafe values', () => {
    expect(parseSessionMaxAgeHours('6')).toBe(6);
    expect(parseSessionMaxAgeHours('')).toBeNull();
    expect(parseSessionMaxAgeHours('   ')).toBeNull();
    expect(() => parseSessionMaxAgeHours('0')).toThrow();
    expect(() => parseSessionMaxAgeHours('-1')).toThrow();
  });

  it('removes password-manager and autofill databases without deleting other profile data', async () => {
    const config = await testConfig(6);
    const defaultProfile = path.join(config.profileDirectory, 'Default');
    const secondaryProfile = path.join(config.profileDirectory, 'Profile 1');
    await fs.mkdir(defaultProfile, { recursive: true });
    await fs.mkdir(secondaryProfile, { recursive: true });
    await Promise.all([
      fs.writeFile(path.join(defaultProfile, 'Login Data'), 'saved password'),
      fs.writeFile(path.join(defaultProfile, 'Web Data'), 'saved form data'),
      fs.writeFile(path.join(defaultProfile, 'Preferences'), 'keep'),
      fs.writeFile(path.join(secondaryProfile, 'Login Data For Account'), 'saved password'),
    ]);

    const removed = await purgeStoredCredentials(config.profileDirectory);

    expect(removed).toBe(3);
    await expect(fs.access(path.join(defaultProfile, 'Login Data'))).rejects.toThrow();
    await expect(fs.access(path.join(defaultProfile, 'Web Data'))).rejects.toThrow();
    await expect(
      fs.access(path.join(secondaryProfile, 'Login Data For Account')),
    ).rejects.toThrow();
    await expect(fs.readFile(path.join(defaultProfile, 'Preferences'), 'utf8')).resolves.toBe(
      'keep',
    );
  });

  it('deletes the dedicated profile when the configured session age has elapsed', async () => {
    const config = await testConfig(6);
    await fs.mkdir(config.profileDirectory, { recursive: true });
    await fs.writeFile(path.join(config.profileDirectory, 'retained-session'), 'sensitive');
    await fs.writeFile(
      config.sessionStatePath,
      JSON.stringify({
        version: 1,
        origin: new URL(config.INTERTEL_URL).origin,
        authenticatedAt: new Date(Date.now() - 7 * 60 * 60 * 1_000).toISOString(),
      }),
    );

    const result = await enforceSessionPolicy(config);

    expect(result).toEqual({ expired: true, reason: 'expired' });
    await expect(fs.access(config.profileDirectory)).rejects.toThrow();
    await expect(fs.access(config.sessionStatePath)).rejects.toThrow();
  });

  it('fails closed when a finite policy has no verified login marker', async () => {
    const config = await testConfig(6);
    await fs.mkdir(config.profileDirectory, { recursive: true });
    await fs.writeFile(path.join(config.profileDirectory, 'legacy-session'), 'sensitive');

    const result = await enforceSessionPolicy(config);

    expect(result).toEqual({ expired: true, reason: 'missing' });
    await expect(fs.access(config.profileDirectory)).rejects.toThrow();
  });

  it('preserves a fresh authenticated session', async () => {
    const config = await testConfig(6);
    await fs.mkdir(config.profileDirectory, { recursive: true });
    await fs.writeFile(path.join(config.profileDirectory, 'session-cookie'), 'keep');
    await recordAuthenticatedSession(config);

    const result = await enforceSessionPolicy(config);

    expect(result).toEqual({ expired: false, reason: 'fresh' });
    await expect(
      fs.readFile(path.join(config.profileDirectory, 'session-cookie'), 'utf8'),
    ).resolves.toBe('keep');
  });

  it('preserves the browser session indefinitely when the setting is empty', async () => {
    const config = await testConfig(null);
    await fs.mkdir(config.profileDirectory, { recursive: true });
    await fs.writeFile(path.join(config.profileDirectory, 'session-cookie'), 'keep');

    const result = await enforceSessionPolicy(config);

    expect(result).toEqual({ expired: false, reason: 'unlimited' });
    await expect(
      fs.readFile(path.join(config.profileDirectory, 'session-cookie'), 'utf8'),
    ).resolves.toBe('keep');
  });

  it('enforces expiry before browser launch and purges credentials again after close', async () => {
    const config = await testConfig(6);
    await fs.mkdir(config.profileDirectory, { recursive: true });
    const legacySession = path.join(config.profileDirectory, 'legacy-session');
    await fs.writeFile(legacySession, 'sensitive');

    const browser = await openPersistentBrowser(
      config,
      createLogger({ ...config, LOG_LEVEL: 'silent' }),
      false,
    );
    await expect(fs.access(legacySession)).rejects.toThrow();

    const secondaryProfile = path.join(config.profileDirectory, 'Profile 1');
    const savedCredential = path.join(secondaryProfile, 'Login Data');
    await fs.mkdir(secondaryProfile, { recursive: true });
    await fs.writeFile(savedCredential, 'saved password');

    await browser.close();

    await expect(fs.access(savedCredential)).rejects.toThrow();
  });
});
