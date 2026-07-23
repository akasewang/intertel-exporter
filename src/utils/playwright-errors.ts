const browserClosedPattern =
  /target (?:page|context|browser).*closed|page has been closed|browser has been closed/i;

export function isBrowserClosedError(error: unknown): boolean {
  return error instanceof Error && browserClosedPattern.test(error.message);
}

export function shouldRetryBrowserOperation(error: unknown): boolean {
  if (isBrowserClosedError(error)) return false;
  if (!(error instanceof Error)) return true;
  return !/No calibrated selector matched|Could not relocate discovered conversation/i.test(
    error.message,
  );
}

export function exportFailureCode(error: unknown): string {
  if (isBrowserClosedError(error)) return 'BROWSER_CLOSED';
  if (
    error instanceof Error &&
    /No calibrated selector matched|Could not relocate discovered conversation/i.test(error.message)
  ) {
    return 'SELECTOR_OR_CONVERSATION_NOT_FOUND';
  }
  return 'CONVERSATION_FAILED';
}
