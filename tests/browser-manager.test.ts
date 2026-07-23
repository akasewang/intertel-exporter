import { describe, expect, it } from 'vitest';
import { persistentContextOptions } from '../src/browser/browser-manager.js';

describe('persistent browser sizing', () => {
  it('uses the maximized native window for headed runs', () => {
    const options = persistentContextOptions(true);
    expect(options.headless).toBe(false);
    expect(options.viewport).toBeNull();
    expect(options.args).toContain('--start-maximized');
  });

  it('retains a deterministic viewport for headless runs', () => {
    const options = persistentContextOptions(false);
    expect(options.headless).toBe(true);
    expect(options.viewport).toEqual({ width: 1440, height: 1000 });
    expect(options.args).toBeUndefined();
  });
});
