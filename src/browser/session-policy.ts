import fs from 'node:fs/promises';
import type { AppConfig } from '../config.js';
import { atomicWriteJson, readJson } from '../utils/files.js';
import { nowIso } from '../utils/time.js';

interface SessionState {
  version: 1;
  origin: string;
  authenticatedAt: string;
}

export interface SessionPolicyResult {
  expired: boolean;
  reason: 'unlimited' | 'fresh' | 'missing' | 'invalid' | 'origin-changed' | 'expired';
}

function parseSessionState(value: unknown): SessionState | null {
  if (!value || typeof value !== 'object') return null;
  const state = value as Record<string, unknown>;
  if (
    state.version !== 1 ||
    typeof state.origin !== 'string' ||
    typeof state.authenticatedAt !== 'string'
  ) {
    return null;
  }
  return {
    version: 1,
    origin: state.origin,
    authenticatedAt: state.authenticatedAt,
  };
}

export async function enforceSessionPolicy(config: AppConfig): Promise<SessionPolicyResult> {
  if (config.SESSION_MAX_AGE_HOURS === null) {
    return { expired: false, reason: 'unlimited' };
  }

  let rawState: unknown | null;
  try {
    rawState = await readJson(config.sessionStatePath);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    rawState = {};
  }
  const state = parseSessionState(rawState);
  const configuredOrigin = new URL(config.INTERTEL_URL).origin;
  const authenticatedAt = state ? Date.parse(state.authenticatedAt) : Number.NaN;
  const ageMs = Date.now() - authenticatedAt;
  const maximumAgeMs = config.SESSION_MAX_AGE_HOURS * 60 * 60 * 1_000;

  let reason: SessionPolicyResult['reason'];
  if (rawState === null) reason = 'missing';
  else if (!state || !Number.isFinite(authenticatedAt) || ageMs < 0) reason = 'invalid';
  else if (state.origin !== configuredOrigin) reason = 'origin-changed';
  else if (ageMs >= maximumAgeMs) reason = 'expired';
  else return { expired: false, reason: 'fresh' };

  // This profile is dedicated to Intertel. Removing it is the only reliable
  // way to invalidate cookies, local storage, IndexedDB and federated-login
  // state across every origin involved in authentication.
  await fs.rm(config.profileDirectory, { recursive: true, force: true });
  await fs.rm(config.sessionStatePath, { force: true });
  return { expired: true, reason };
}

export async function recordAuthenticatedSession(config: AppConfig): Promise<void> {
  await atomicWriteJson(config.sessionStatePath, {
    version: 1,
    origin: new URL(config.INTERTEL_URL).origin,
    authenticatedAt: nowIso(),
  } satisfies SessionState);
}
