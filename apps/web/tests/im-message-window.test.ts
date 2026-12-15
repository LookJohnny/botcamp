import { describe, expect, it } from "vitest";
import {
  IM_PAGE_SIZE, loadMessageWindow, mergeThreadSnapshotWithLiveMessages,
  visibleMessages, type MessageRange,
} from "../src/client/im-message-window.js";
import type { MessageView, ThreadSummary } from "../src/client/types.js";

const thread = { thread_id: "direct" } as ThreadSummary;

function msg(seq: number, patch: Partial<MessageView> = {}): MessageView {
  return {
    thread_id: thread.thread_id, seq, message_id: `msg-${String(seq)}`,
    updated_at: "2026-01-01", body: "live", ...patch,
  } as MessageView;
}

const hit = (seq: number) => ({ kind: "hit", seq, messageId: msg(seq).message_id } as const);

// Simulate the store's two exclusive cursors and filtered sequence gaps.
// Allocate only requested rows, even for the million-message history.
function history(total: number, hidden = new Set<number>(), retracted = new Set<number>()) {
  const calls: (MessageRange | undefined)[] = [];
  const load = async (range?: MessageRange) => {
    calls.push(range);
    const forward = range && "afterSeq" in range;
    let seq = forward ? range.afterSeq + 1 : Math.min(total, (range?.beforeSeq ?? total + 1) - 1);
    const messages: MessageView[] = [];
    while (seq >= 1 && seq <= total && messages.length < IM_PAGE_SIZE) {
      if (!hidden.has(seq)) messages.push(msg(seq, { is_retracted: retracted.has(seq) }));
      seq += forward ? 1 : -1;
    }
    if (!forward) messages.reverse();
    return { thread, messages, has_older: (messages[0]?.seq ?? 1) > 1 };
  };
  return { calls, load };
}
const valid = () => true;

describe("IM search windows", () => {
  it.each([120, 121, 125])("locates the first message across the %i-row boundary", async (n) => {
    const { load, calls } = history(n);
    const result = await loadMessageWindow(load, hit(1), valid);
    expect(calls).toHaveLength(n === 120 ? 1 : 2);
    expect(result?.window).toMatchObject({ focusId: "msg-1", hasOlder: false, throughSeq: null });
    expect(result?.messages.map((m) => m.seq)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
  });

  it("seeks by sequence in two requests and does not render the live tail across a gap", async () => {
    const { load, calls } = history(1_000_000);
    const result = await loadMessageWindow(load, hit(1500), valid);
    expect(calls).toEqual([undefined, { beforeSeq: 1561 }]);
    if (!result) throw new Error("missing window");
    expect(result.messages.length).toBeLessThanOrEqual(240);
    expect(result.messages.at(-1)?.seq).toBe(1_000_000);
    const shown = visibleMessages(result.messages, result.window);
    expect(shown.map((m) => m.seq)).toEqual(Array.from({ length: 120 }, (_, i) => 1441 + i));
    expect(result.window.hasOlder).toBe(true);
  });

  it("pages forward and backward without skips or duplicates, then restores just the tail", async () => {
    const { load } = history(246);
    const first = await loadMessageWindow(load, hit(1), valid);
    expect(first?.window.throughSeq).toBe(61);
    const next = await loadMessageWindow(load, { kind: "after", seq: 61 }, valid);
    expect(next?.window).toMatchObject({ focusId: "msg-62", throughSeq: null, hasOlder: true });
    expect(next?.messages.map((m) => m.seq)).toEqual(Array.from({ length: 185 }, (_, i) => i + 62));
    const back = await loadMessageWindow(load, { kind: "before", seq: 62 }, valid);
    expect(back?.window).toMatchObject({ focusId: "msg-61", throughSeq: 61, hasOlder: false });
    const tail = await loadMessageWindow(load, { kind: "latest" }, valid);
    expect(tail?.messages).toHaveLength(120);
    expect(tail?.messages[0]?.seq).toBe(127);
    expect(tail?.window.throughSeq).toBeNull();
  });

  it("handles non-dense authorized sequences without assuming offsets equal counts", async () => {
    const { load } = history(500, new Set([95, 98, 99, 101, 102, 104]));
    const result = await loadMessageWindow(load, hit(100), valid);
    expect(result?.window.focusId).toBe("msg-100");
    expect(result?.messages.map((m) => m.seq)).not.toContain(101);
    expect(result?.messages.filter((m) => m.seq === 100)).toHaveLength(1);
  });

  it("rejects blocked, recalled and mismatched identity targets, including in the latest page", async () => {
    const { load } = history(300, new Set([1]), new Set([10, 300]));
    for (const cursor of [hit(1), hit(10), hit(300), { ...hit(25), messageId: "msg-26" }]) {
      const result = await loadMessageWindow(load, cursor, valid);
      expect(result?.missingHit).toBe(true);
      expect(result?.window).toMatchObject({ focusId: null, cursor: null });
      expect(result?.messages).toHaveLength(120);
    }
  });

  it("never fetches a context after the account or target changed during the tail request", async () => {
    const { load, calls } = history(800);
    let current = true;
    const pending = loadMessageWindow(load, hit(1), () => current);
    current = false;
    expect(await pending).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("drops stale context responses after supersession", async () => {
    const { load, calls } = history(800);
    let current = true;
    const pending = loadMessageWindow(async (range) => {
      const page = await load(range);
      if (range) current = false;
      return page;
    }, hit(7), () => current);
    expect(await pending).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("keeps only concurrent creations and final/retracted updates, never stale cached rows", () => {
    const old = [msg(1, { is_retracted: true, body: "" }), msg(2, { streaming_state: "final" }),
      msg(3, { updated_at: "2026-09-09" }), msg(4), msg(5)];
    const snapshot = [msg(1), msg(2, { streaming_state: "streaming" }), msg(3, { is_retracted: true, body: "" })];
    const merged = mergeThreadSnapshotWithLiveMessages(snapshot, old, new Set(["msg-5"]));
    expect(merged.map((m) => m.seq)).toEqual([1, 2, 3, 5]);
    expect(merged.map((m) => m.body)).toEqual(["", "live", "", "live"]);
    expect(merged[1]?.streaming_state).toBe("final");
    expect(mergeThreadSnapshotWithLiveMessages([], old, new Set())).toEqual([]);
  });
});
