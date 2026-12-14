/**
 * Browser push operations have no cancellation API. Race the native operation
 * only. Never put the server write or cleanup inside an abandoned promise.
 */
export async function waitForPush<T>(operation: Promise<T>, signal: AbortSignal, timeoutMs = 12_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      cancel = () => reject(new DOMException("Notification view closed", "AbortError"));
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => reject(new DOMException("Push service unavailable", "TimeoutError")), timeoutMs);
    })]);
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
    clearTimeout(timer);
  }
}
