import type { Locator } from 'playwright';
import type { Logger } from '../logger.js';

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export async function scrollMetrics(container: Locator): Promise<ScrollMetrics> {
  return container.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
}

export async function scrollDown(container: Locator, ratio = 0.7): Promise<ScrollMetrics> {
  await container.evaluate((element, amount) => {
    element.scrollTop = Math.min(
      element.scrollHeight,
      element.scrollTop + element.clientHeight * amount,
    );
    element.dispatchEvent(new Event('scroll', { bubbles: true }));
  }, ratio);
  return scrollMetrics(container);
}

export async function scrollTo(container: Locator, top: number): Promise<void> {
  await container.evaluate((element, target) => {
    element.scrollTop = target;
    element.dispatchEvent(new Event('scroll', { bubbles: true }));
  }, top);
}

/**
 * Waits until the container stops changing.
 *
 * This used to poll from Node, which cost at least two full round trips of `delayMs` each even
 * when the application had already finished rendering. A MutationObserver inside the page settles
 * as soon as the DOM goes quiet, so a fast application costs one quiet window instead of a fixed
 * multiple of the poll delay.
 */
export async function waitForDomStability(
  container: Locator,
  delayMs: number,
  maximumWaitMs = 4_000,
): Promise<void> {
  await container
    .evaluate(
      (element, options) =>
        new Promise<void>((resolve) => {
          const started = Date.now();
          let lastChange = Date.now();
          let lastHeight = element.scrollHeight;
          const observer = new MutationObserver(() => {
            lastChange = Date.now();
          });
          observer.observe(element, { childList: true, subtree: true, characterData: true });
          const interval = setInterval(() => {
            if (element.scrollHeight !== lastHeight) {
              lastHeight = element.scrollHeight;
              lastChange = Date.now();
            }
            const quiet = Date.now() - lastChange >= options.quietMs;
            const expired = Date.now() - started >= options.maximumWaitMs;
            if (quiet || expired) {
              clearInterval(interval);
              observer.disconnect();
              resolve();
            }
          }, options.pollMs);
        }),
      {
        quietMs: Math.max(60, delayMs),
        maximumWaitMs,
        pollMs: Math.max(25, Math.round(delayMs / 4)),
      },
    )
    .catch(() => undefined);
}

/**
 * Waits until the container has changed and then gone quiet, or until the budget runs out. Used
 * after opening a conversation so the scraper never reads the previous conversation's messages,
 * without paying a fixed sleep when the application is fast.
 */
export async function waitForContentChange(
  container: Locator,
  quietMs: number,
  maximumWaitMs: number,
): Promise<void> {
  await container
    .evaluate(
      (element, options) =>
        new Promise<void>((resolve) => {
          const started = Date.now();
          let changedAt = 0;
          const observer = new MutationObserver(() => {
            changedAt = Date.now();
          });
          observer.observe(element, { childList: true, subtree: true, characterData: true });
          const interval = setInterval(() => {
            const settled = changedAt > 0 && Date.now() - changedAt >= options.quietMs;
            const expired = Date.now() - started >= options.maximumWaitMs;
            if (settled || expired) {
              clearInterval(interval);
              observer.disconnect();
              resolve();
            }
          }, 25);
        }),
      { quietMs: Math.max(60, quietMs), maximumWaitMs },
    )
    .catch(() => undefined);
}

export async function pauseForTemporaryApplicationError(
  container: Locator,
  logger: Logger,
): Promise<void> {
  const temporaryPattern =
    /\b(?:rate limit|too many requests|temporar(?:y|ily)|error temporal|int[eé]ntalo de nuevo|429)\b/i;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const alertTexts = await container
      .page()
      .locator('[role="alert"]')
      .allInnerTexts()
      .catch(() => []);
    if (!alertTexts.some((text) => temporaryPattern.test(text))) return;
    logger.warn(
      { pauseSeconds: 15, attempt: attempt + 1 },
      'Application reported a temporary error or rate limit; pausing',
    );
    await container.page().waitForTimeout(15_000);
  }
  throw new Error('The application temporary-error notice did not clear after 60 seconds.');
}
