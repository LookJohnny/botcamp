import type {
  WorkspaceApplyStatus,
  WorkspaceArtifactChangeKind,
  WorkspaceTaskReview,
} from "./types.js";

export function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (sameDay) {
    return `${hh}:${mm}`;
  }
  const mon = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${mon}-${day} ${hh}:${mm}`;
}

const ARCHITECTURAL_AVATAR_TINTS: readonly string[] = [
  "var(--bc-avatar-stone, #F2F1ED)",
  "var(--bc-avatar-slate, #EDF0F3)",
  "var(--bc-avatar-sage, #EDF1EE)",
  "var(--bc-avatar-sand, #F3EFEA)",
  "var(--bc-avatar-mist, #F0EFF3)",
];

export function avatarGradient(hue: number): string {
  const safeHue = Math.abs(Math.round(hue || 0)) % 360;
  const idx = Math.floor(safeHue / 72) % ARCHITECTURAL_AVATAR_TINTS.length;
  return ARCHITECTURAL_AVATAR_TINTS[idx] ?? "var(--bc-avatar-stone, #F2F1ED)";
}

export function engineLabelForBot(
  botEngine: string | null,
  oarFamily: string | null,
  cloudModel: string | null,
): string {
  if (botEngine === "local_oar") {
    if (oarFamily === "antigravity") return "BOT · Antigravity";
    if (oarFamily === "claude") return "BOT · Claude";
    if (oarFamily === "codex") return "BOT · Codex";
    if (oarFamily === "gemini") return "BOT · Gemini CLI";
    if (oarFamily === "cursor") return "BOT · Cursor";
    if (oarFamily === "opencode") return "BOT · OpenCode";
    if (oarFamily === "qwen") return "BOT · Qwen Code";
    if (oarFamily === "kimi") return "BOT · Kimi Code";
    if (oarFamily === "aider") return "BOT · Aider";
    if (oarFamily === "copilot") return "BOT · Copilot";
    if (oarFamily === "goose") return "BOT · Goose";
    if (oarFamily === "cline") return "BOT · Cline";
    if (oarFamily === "codebuddy") return "BOT · CodeBuddy";
    if (oarFamily === "qoder") return "BOT · Qoder";
    if (oarFamily === "factory") return "BOT · Droid";
    if (oarFamily === "grok") return "BOT · Grok";
    if (oarFamily === "dsh") return "BOT · DeepSeek";
    if (oarFamily === "devin") return "BOT · Devin";
    return "BOT · Local OAR";
  }
  if (botEngine === "cloud_api") {
    return cloudModel ? `BOT · ${cloudModel}` : "BOT · Cloud API";
  }
  return "BOT";
}

export function basenameFromPath(dirPath: string): string {
  const trimmed = dirPath.trim().replace(/[/\\]+$/, "");
  if (trimmed.length === 0) {
    return dirPath.trim();
  }
  const parts = trimmed.split(/[/\\]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? trimmed;
}

export function humanizeTaskStatusLabel(
  status: string,
  rawLabel: string | undefined,
): string {
  if (status === "waiting_approval") {
    return "待你确认";
  }
  const cleaned = (rawLabel ?? "").replace(/\s*Diff\b/gi, "").trim();
  if (cleaned === "待审批" || cleaned === "待审批变更") {
    return "待你确认";
  }
  return cleaned || "处理中";
}

export function applyStatusMeta(
  status: WorkspaceApplyStatus,
): { readonly label: string; readonly tone: string } | null {
  switch (status) {
    case "pending_apply":
      return { label: "待写入本地工程", tone: "pending_apply" };
    case "applying":
      return { label: "正在写入磁盘...", tone: "applying" };
    case "applied":
      return { label: "✅ 已写入本地目录", tone: "applied" };
    case "conflict":
      return { label: "⚠️ 原文件冲突（未覆盖）", tone: "conflict" };
    case "rolled_back":
      return { label: "↩ 已回滚本地变更", tone: "rolled_back" };
    case "not_applicable":
    default:
      return null;
  }
}

export function changeKindSymbol(
  kind: WorkspaceArtifactChangeKind | null,
): string | null {
  if (kind === "added") return "+";
  if (kind === "modified") return "~";
  if (kind === "deleted") return "-";
  return null;
}

export function reviewStatusMeta(
  review: WorkspaceTaskReview,
): { readonly label: string; readonly tone: string } {
  if (review.status === "queued") {
    return { label: "⏳ 排队审阅...", tone: "running" };
  }
  if (review.status === "running") {
    return { label: "⏳ 正在审阅...", tone: "running" };
  }
  if (review.status === "failed") {
    return { label: "⚠️ 复核失败", tone: "failed" };
  }
  if (review.status === "stopped") {
    return { label: "⏹ 已停止复核", tone: "stopped" };
  }
  if (review.verdict === "approved") {
    return { label: "✅ 建议通过", tone: "approved" };
  }
  if (review.verdict === "changes_requested") {
    return { label: "⚠️ 建议修改", tone: "changes_requested" };
  }
  return { label: "💬 复核意见", tone: "comment" };
}

export function formatByteSize(bytes: number | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => {
      reject(new Error(`读取文件「${file.name}」失败`));
    };
    reader.readAsDataURL(file);
  });
}

export function stripMarkdownToPlainText(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/```[\s\S]*?```/g, " [文档/代码片段] ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) =>
      alt.trim() ? alt.trim() : "[图片]",
    )
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/gm, " ")
    .replace(/(^|[\r\n]|:\s+)#{1,6}\s+/g, "$1")
    .replace(/(^|[\r\n])\s*#{2,6}(?=\S)/g, "$1")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/`/g, "")
    .replace(/(^|[\s(（])\*([^*\n]+)\*(?=$|[\s)），。,.!！?？:：;；])/g, "$1$2")
    .replace(/\s*\|\s*/g, " · ")
    .replace(/(?:\s*·\s*){2,}/g, " · ")
    .replace(/^(?:\s*·\s*)+|(?:\s*·\s*)+$/g, "")
    .replace(/:\s*·\s+/g, ": ")
    .replace(/\s+/g, " ")
    .trim();
}
