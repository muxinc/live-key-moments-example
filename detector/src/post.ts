export type PostOutcome = { status: number } | { error: unknown };

// Keeps trying until the backend answers 2xx or 4xx. A thrown error or a 5xx is retried with backoff.
export async function postUntilAnswered(
  post: () => Promise<number>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  onRetry: (reason: string, delayMs: number) => void = () => {},
  firstDelayMs = 1000,
  maxDelayMs = 30_000,
): Promise<number> {
  let delay = firstDelayMs;
  for (;;) {
    let reason: string;
    try {
      const status = await post();
      if (status < 500) return status;
      reason = `status ${status}`;
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    onRetry(reason, delay);
    await sleep(delay);
    delay = Math.min(delay * 2, maxDelayMs);
  }
}
