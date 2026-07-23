export interface RetryOptions {
  attempts?: number;
  minimumDelayMs?: number;
  maximumDelayMs?: number;
  shouldRetry?: (error: unknown) => boolean;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void | Promise<void>;
}

export async function retry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const attempts = options.attempts ?? 4;
  const minimum = options.minimumDelayMs ?? 500;
  const maximum = options.maximumDelayMs ?? 10_000;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt === attempts || options.shouldRetry?.(error) === false) throw error;
      const exponential = Math.min(maximum, minimum * 2 ** (attempt - 1));
      const delay = Math.round(exponential * (0.75 + Math.random() * 0.5));
      await options.onRetry?.(error, attempt, delay);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}
