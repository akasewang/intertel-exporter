import { describe, expect, it } from 'vitest';
import {
  exportFailureCode,
  isBrowserClosedError,
  shouldRetryBrowserOperation,
} from '../src/utils/playwright-errors.js';

describe('browser operation error handling', () => {
  it('does not retry a closed browser and records a useful failure code', () => {
    const error = new Error('Target page, context or browser has been closed');
    expect(isBrowserClosedError(error)).toBe(true);
    expect(shouldRetryBrowserOperation(error)).toBe(false);
    expect(exportFailureCode(error)).toBe('BROWSER_CLOSED');
  });

  it('does not repeat a complete scan when a conversation cannot be relocated', () => {
    const error = new Error('Could not relocate discovered conversation fallback-example.');
    expect(shouldRetryBrowserOperation(error)).toBe(false);
    expect(exportFailureCode(error)).toBe('SELECTOR_OR_CONVERSATION_NOT_FOUND');
  });

  it('still retries an ordinary transient browser failure', () => {
    expect(shouldRetryBrowserOperation(new Error('Temporary navigation failure'))).toBe(true);
  });
});
