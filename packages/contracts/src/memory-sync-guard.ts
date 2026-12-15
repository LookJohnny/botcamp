// Permit an intervening object ("不要把这条消息发给…"), but do not
// connect unrelated clauses ("不打双打。请分享约球信息。").
export const confidential = /保密|机密|(?:禁止|勿|(?<!特|分|区|类|个|差|级|鉴)别|拒绝|不(?:能|可|许|要|得|准|允许|授权|同意|希望|愿意))[^，。！？,;；!?\n]{0,24}(?:外传|披露|透露|公开|分享|保存|同步|上传|上报|转发|发送|发给|记录|记住|存储)|\b(?:confidential|keep\s+(?:this|it|that|(?:my|the)\s+(?:(?:last|previous)\s+)?(?:message|request|turn))\s+private\b|(?:do\s+not|don['’]t|never|no)\s+(?:disclose|share|save|sync(?:hroni[sz]e)?|upload|send|store|forward|publish|record)\b)/iu;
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
  const startsJson = /^\s*[[{]/u.test(text);
  if (text.length <= memorySyncPacketLimit && (startsJson || /^\s*\x60{3}/u.test(text))) {
    try { return looksLikeSyncPacket(JSON.parse(unwrapSync(text))); } catch { /* incomplete paste */ }
  }
  return (!startsJson && /botcamp[.:_/-]*sync\b/iu.test(text)) ||
    /(?:^|[{,])\s*["'“”]?(?:(?:coverage|op)["'“”]?\s*[:：]|format["'“”]?\s*[:：]\s*["'“”]?botcamp[\s.:_/-]*sync)/iu.test(text);
}
