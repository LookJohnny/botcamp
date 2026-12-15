export const memorySyncPacketLimit = 4000;
export const invalidSync = "请粘贴完整的 BotCamp 记忆整理 JSON，不要添加其他字段。";
export const redirectSync = "请在记忆整理入口核对这条回复。";

export function unwrapSync(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("\x60\x60\x60")) return trimmed;
  const block = /^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/iu.exec(trimmed);
  if (!block) throw Error(invalidSync);
  return block[1] ?? "";
}

// Partial or malformed responses must not become ordinary add-only drafts.
export function looksLikeSyncPacket(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  if ("coverage" in raw || ("format" in raw && typeof raw.format === "string" &&
      /botcamp[\s.:_/-]*sync/iu.test(raw.format))) return true;
  const rows = "items" in raw ? raw.items : raw;
  const looksLikeItem = (row: unknown) => !!row && typeof row === "object" &&
    ("op" in row || (("previous" in row || "quote" in row) && "kind" in row));
  return Array.isArray(rows) ? rows.some(looksLikeItem) : looksLikeItem(rows);
}

export function isMemorySyncText(text: string): boolean {
  const startsJson = /^\s*[\[{]/u.test(text);
  if (text.length <= memorySyncPacketLimit && (startsJson || /^\s*\x60{3}/u.test(text))) {
    try { return looksLikeSyncPacket(JSON.parse(unwrapSync(text))); } catch { /* incomplete paste */ }
  }
  return (!startsJson && /botcamp[.:_/-]*sync\b/iu.test(text)) ||
    /(?:^|[{,])\s*["'“”]?(?:(?:coverage|op)["'“”]?\s*[:：]|format["'“”]?\s*[:：]\s*["'“”]?botcamp[\s.:_/-]*sync)/iu.test(text);
}
