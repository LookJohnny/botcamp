import { afterEach, expect, it, vi } from "vitest";
import { waitForPush } from "../src/client/mobile-notify-browser.js";

afterEach(() => { vi.useRealTimers(); });

it("unblocks a stalled native subscription and never accepts its response after a later retry", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<string>();
  const continuation = vi.fn();
  const first = waitForPush(pending.promise, new AbortController().signal).then(continuation);
  const denied = expect(first).rejects.toMatchObject({name:"TimeoutError"});
  await vi.advanceTimersByTimeAsync(12_000);
  await denied;
  await waitForPush(Promise.resolve("retry"), new AbortController().signal).then(continuation);
  pending.resolve("late response");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(continuation.mock.calls).toEqual([["retry"]]);
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels an abandoned view while its native push service is still waiting", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<string>();
  const continuation = vi.fn();
  const abort = new AbortController();
  const attempt = waitForPush(pending.promise, abort.signal).then(continuation);
  abort.abort();
  await expect(attempt).rejects.toMatchObject({name:"AbortError"});
  pending.resolve("previous user");
  await vi.runAllTimersAsync();
  expect(continuation).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
