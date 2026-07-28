import type { Locator } from 'playwright';
import type { Logger } from '../logger.js';

const TEMPORARY_APPLICATION_ERROR_PATTERN =
  /\b(?:rate limit|too many requests|temporar(?:y|ily)|error temporal|int[eé]ntalo de nuevo|429)\b/i;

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
          observer.observe(element, { childList: true, subtree: true });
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
          observer.observe(element, { childList: true, subtree: true });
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

export async function waitForScrollHeightChange(
  container: Locator,
  initialHeight: number,
  maximumWaitMs: number,
): Promise<boolean> {
  return container
    .evaluate(
      (element, options) =>
        new Promise<boolean>((resolve) => {
          if (element.scrollHeight !== options.initialHeight) {
            resolve(true);
            return;
          }
          const started = Date.now();
          const finish = (changed: boolean) => {
            clearInterval(interval);
            observer.disconnect();
            resolve(changed);
          };
          const check = () => {
            if (element.scrollHeight !== options.initialHeight) {
              finish(true);
            } else if (Date.now() - started >= options.maximumWaitMs) {
              finish(false);
            }
          };
          const observer = new MutationObserver(check);
          observer.observe(element, {
            attributes: true,
            childList: true,
            subtree: true,
          });
          const interval = setInterval(check, 50);
        }),
      { initialHeight, maximumWaitMs },
    )
    .catch(() => false);
}

export function containsTemporaryApplicationError(texts: string[]): boolean {
  return texts.some((text) => TEMPORARY_APPLICATION_ERROR_PATTERN.test(text));
}

export async function pauseForTemporaryApplicationError(
  container: Locator,
  logger: Logger,
): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const alertTexts = await container
      .page()
      .locator('[role="alert"]')
      .allInnerTexts()
      .catch(() => []);
    if (!containsTemporaryApplicationError(alertTexts)) return;
    logger.warn(
      { pauseSeconds: 15, attempt: attempt + 1 },
      'Application reported a temporary error or rate limit; pausing',
    );
    await container.page().waitForTimeout(15_000);
  }
  throw new Error('The application temporary-error notice did not clear after 60 seconds.');
}
