import type { MessageView, ThreadSummary } from "./types.js";

export const IM_PAGE_SIZE = 120;

export type MessageCursor =
  | { readonly kind: "hit"; readonly seq: number; readonly messageId: string }
  | { readonly kind: "before" | "after"; readonly seq: number }
  | { readonly kind: "latest" };

export type MessageRange = { readonly beforeSeq: number } | { readonly afterSeq: number };

interface MessagePage {
  readonly thread: ThreadSummary;
  readonly messages: readonly MessageView[];
  readonly has_older: boolean;
}

export interface MessageWindow {
  readonly threadId: string;
  readonly cursor: MessageCursor | null;
  readonly hasOlder: boolean;
  // A gap separates the historical page from the live tail. Never render
  // messages across it as neighbours, or mark hidden incoming messages read.
  readonly throughSeq: number | null;
  readonly focusId: string | null;
}

export interface MessageSnapshot {
  readonly latest: MessagePage;
  readonly messages: readonly MessageView[];
  readonly window: MessageWindow;
  readonly missingHit: boolean;
}

/** The search API supplies both the immutable ID and a per-thread sequence.
 * Seek by sequence, then check the ID against a fresh, authorized page.
 * The live tail is fetched on every refresh. Never walk all intervening pages.
 */
export async function loadMessageWindow(
  load: (range?: MessageRange) => Promise<MessagePage>,
  cursor: MessageCursor | null,
  current: () => boolean,
): Promise<MessageSnapshot | null> {
  const latest = await load();
  if (!current()) return null;
  const threadId = latest.thread.thread_id;
  const firstLiveSeq = latest.messages[0]?.seq;
  let page = latest;
  if (
    cursor && cursor.kind !== "latest" &&
    Number.isSafeInteger(cursor.seq) && cursor.seq > 0 &&
    firstLiveSeq !== undefined && latest.has_older &&
    (cursor.kind === "before" || cursor.seq < firstLiveSeq)
  ) {
    const range = cursor.kind === "after"
      ? { afterSeq: cursor.seq }
      : { beforeSeq: cursor.kind === "before"
        ? cursor.seq
        : Math.min(Number.MAX_SAFE_INTEGER, cursor.seq + IM_PAGE_SIZE / 2 + 1) };
    page = await load(range);
    if (!current()) return null;
    if (page.thread.thread_id !== threadId) throw new Error("会话不一致，请重新搜索");
  }
  const hit = cursor?.kind === "hit" ? page.messages.find((m) =>
    m.thread_id === threadId && m.seq === cursor.seq && m.message_id === cursor.messageId &&
    !m.is_retracted && !m.retracted_at,
  ) : null;
  const missingHit = cursor?.kind === "hit" && !hit;
  if (missingHit || !page.messages.length) page = latest;
  const older = page !== latest && firstLiveSeq !== undefined
    ? page.messages.filter((m) => m.seq < firstLiveSeq)
    : [];
  const lastOlderSeq = older.at(-1)?.seq;
  const throughSeq = lastOlderSeq !== undefined && firstLiveSeq !== undefined &&
    lastOlderSeq + 1 < firstLiveSeq && page.messages.length === older.length
    ? lastOlderSeq : null;
  const focusId = hit?.message_id ??
    (cursor?.kind === "before" ? older.at(-1)?.message_id :
      cursor?.kind === "after" ? page.messages[0]?.message_id : null) ?? null;
  return {
    latest,
    messages: older.length ? [...older, ...latest.messages] : latest.messages,
    window: {
      threadId, cursor: missingHit ? null : cursor, throughSeq, focusId,
      hasOlder: older.length ? page.has_older : latest.has_older,
    },
    missingHit,
  };
}

export function visibleMessages(
  messages: readonly MessageView[],
  window: MessageWindow | null,
): readonly MessageView[] {
  if (!window) return messages.slice(-IM_PAGE_SIZE);
  const end = window.throughSeq;
  return end === null ? messages : messages.filter((m) => m.seq <= end);
}

export function mergeThreadSnapshotWithLiveMessages(
  snapshot: readonly MessageView[],
  currentLive: readonly MessageView[] | undefined,
  liveIds: ReadonlySet<string>,
): readonly MessageView[] {
  if (!currentLive || currentLive.length === 0) {
    return snapshot;
  }
  const maxSnapshotSeq = snapshot.reduce(
    (max, msg) => (msg.seq > max ? msg.seq : max),
    0,
  );
  const liveById = new Map<string, MessageView>();
  for (const liveMsg of currentLive) {
    liveById.set(liveMsg.message_id, liveMsg);
  }
  const mergedById = new Map<string, MessageView>();
  for (const snapMsg of snapshot) {
    const liveMatch = liveById.get(snapMsg.message_id);
    if (
      liveMatch &&
      !snapMsg.is_retracted &&
      (liveMatch.updated_at > snapMsg.updated_at ||
        (Boolean(liveMatch.is_retracted) && !snapMsg.is_retracted) ||
        (liveMatch.streaming_state === "final" &&
          snapMsg.streaming_state === "streaming"))
    ) {
      mergedById.set(snapMsg.message_id, liveMatch);
    } else {
      mergedById.set(snapMsg.message_id, snapMsg);
    }
  }
  for (const liveMsg of currentLive) {
    if (liveIds.has(liveMsg.message_id) &&
        !mergedById.has(liveMsg.message_id) && liveMsg.seq > maxSnapshotSeq) {
      mergedById.set(liveMsg.message_id, liveMsg);
    }
  }
  return [...mergedById.values()].sort((a, b) => a.seq - b.seq);
}
