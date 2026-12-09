import {
  BarChart3,
  Bookmark,
  Bot,
  Briefcase,
  Calendar,
  Camera,
  Compass,
  FileText,
  Handshake,
  Hash,
  Home,
  MessageSquare,
  Search,
  Sparkles,
  User,
  Zap,
} from "lucide-react";
import type { CSSProperties } from "react";
import type {
  ActorKind,
  OnlineState,
  VillagerAvatarSpec,
} from "../types.js";
import { avatarGradient } from "../utils.js";
import { VillagerSprite } from "./VillagerSprite.js";

function normalizeSourceName(raw: string | undefined): string {
  if (!raw) return "";
  let text = raw.trim();
  if (!text) return "";
  text = text
    .replace(/^当前账号[：:]\s*/u, "")
    .replace(/^查看\s+/u, "")
    .replace(/\s*主页$/u, "");
  const parenIdx = text.indexOf("(");
  if (parenIdx > 0) {
    text = text.slice(0, parenIdx).trim();
  }
  const dotIdx = text.indexOf("·");
  if (dotIdx > 0) {
    text = text.slice(0, dotIdx).trim();
  }
  return text;
}

export function extractDisplayEmoji(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/\p{Extended_Pictographic}/u.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function extractAvatarInitial(
  label?: string,
  title?: string,
  emojiFallback?: string,
): string | null {
  const candidate =
    normalizeSourceName(label) ||
    normalizeSourceName(title) ||
    (emojiFallback && /^[\u4e00-\u9fffa-zA-Z0-9]$/u.test(emojiFallback.trim())
      ? emojiFallback.trim()
      : "");
  if (!candidate || candidate === "我的收藏" || candidate === "收藏") {
    return null;
  }
  for (const ch of candidate) {
    if (/[\u4e00-\u9fff]/u.test(ch)) {
      return ch;
    }
    if (/[a-zA-Z]/.test(ch)) {
      return ch.toUpperCase();
    }
    if (/[0-9]/.test(ch)) {
      return ch;
    }
  }
  return null;
}

export interface AvatarProps {
  readonly hue: number;
  readonly emoji: string;
  readonly label?: string | undefined;
  readonly size?: number;
  readonly kind?: ActorKind | "group" | "channel" | "direct" | undefined;
  readonly onlineState?: OnlineState | undefined;
  readonly villager?: VillagerAvatarSpec | null | undefined;
  readonly renderVillagerSprite?: boolean | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly title?: string | undefined;
}

export function Avatar({
  hue,
  emoji,
  label,
  size = 36,
  kind = "human",
  onlineState,
  villager,
  renderVillagerSprite = false,
  onClick,
  title,
}: AvatarProps) {
  const iconSize = Math.max(13, Math.round(size * 0.46));
  const initialFontSize = Math.max(11, Math.round(size * 0.4));
  const combinedHint = `${label ?? ""} ${title ?? ""}`;

  const isSaved =
    combinedHint.includes("我的收藏") ||
    (label !== undefined && label.trim() === "收藏") ||
    (emoji === "⭐" && kind !== "human" && !label);
  const customEmoji = extractDisplayEmoji(emoji);
  const isDocOrTask =
    emoji === "📋" || emoji === "📝" || emoji === "⚡" || emoji === "📄";
  const isSquareBadge =
    isSaved ||
    kind === "bot" ||
    kind === "group" ||
    kind === "channel" ||
    isDocOrTask;

  if (renderVillagerSprite && villager) {
    return (
      <span
        className="bc-avatar"
        style={{
          width: `${String(size)}px`,
          height: `${String(size)}px`,
          background: "transparent",
          cursor: onClick ? "pointer" : undefined,
        }}
        onClick={onClick}
        title={title}
        role={onClick ? "button" : undefined}
      >
        <span
          className="bc-avatar-villager-medallion"
          style={{
            width: "100%",
            height: "100%",
            borderRadius: "50%",
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            overflow: "hidden",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            boxSizing: "border-box",
          }}
        >
          <VillagerSprite
            spec={villager}
            size={Math.max(24, Math.round(size * 0.92))}
            showEmote={false}
          />
        </span>
      </span>
    );
  }

  const safeHue = Math.abs(Math.round(hue || 0)) % 360;
  const squareRadius = kind === "bot" ? "9px" : "8px";
  const style: CSSProperties = {
    width: `${String(size)}px`,
    height: `${String(size)}px`,
    borderRadius: isSquareBadge ? squareRadius : "50%",
    background:
      kind === "bot"
        ? `hsla(${String(safeHue)}, 52%, 52%, 0.14)`
        : isSquareBadge
          ? "var(--bg-elevated)"
          : avatarGradient(hue),
    border:
      kind === "bot"
        ? `1px solid hsla(${String(safeHue)}, 52%, 52%, 0.28)`
        : isSquareBadge
          ? "1px solid var(--border-subtle)"
          : "1px solid var(--bc-avatar-border, rgba(24, 24, 27, 0.09))",
    color:
      kind === "bot"
        ? "var(--text-primary)"
        : isSquareBadge
          ? "var(--text-secondary)"
          : "var(--text-primary)",
    fontSize: `${String(initialFontSize)}px`,
    fontWeight: 600,
    cursor: onClick ? "pointer" : undefined,
  };

  const initial = extractAvatarInitial(label, title, emoji);

  const renderGlyph = () => {
    if (isSaved) {
      return <Bookmark size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
    }
    if ((kind === "human" || kind === "direct" || kind === "bot") && customEmoji) {
      return (
        <span
          className="bc-avatar-emoji"
          aria-hidden="true"
          style={{
            fontSize: `${String(Math.max(13, Math.round(size * 0.52)))}px`,
            lineHeight: 1,
          }}
        >
          {customEmoji}
        </span>
      );
    }
    if (kind === "bot") {
      if (emoji === "🧭" || combinedHint.includes("引导")) {
        return <Compass size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (
        emoji === "📊" ||
        combinedHint.includes("数据") ||
        combinedHint.includes("小数")
      ) {
        return (
          <BarChart3 size={iconSize} strokeWidth={1.65} aria-hidden="true" />
        );
      }
      if (emoji === "📝" || emoji === "📋" || combinedHint.includes("小文")) {
        return <FileText size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (emoji === "🤝") {
        return <Handshake size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (emoji === "🏠") {
        return <Home size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (emoji === "📅" || emoji === "⛺") {
        return <Calendar size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (emoji === "🤖") {
        return <Bot size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (emoji === "🔎") {
        return <Search size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (emoji === "⚡") {
        return <Zap size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (emoji === "📸") {
        return <Camera size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      if (emoji === "💼" || emoji === "🍲") {
        return <Briefcase size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
      }
      return <Sparkles size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
    }
    if (kind === "channel") {
      return <Hash size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
    }
    if (isDocOrTask) {
      return <FileText size={iconSize} strokeWidth={1.65} aria-hidden="true" />;
    }
    if (kind === "group") {
      return (
        <MessageSquare size={iconSize} strokeWidth={1.65} aria-hidden="true" />
      );
    }
    if (initial) {
      return (
        <span className="bc-avatar-initial" aria-hidden="true">
          {initial}
        </span>
      );
    }
    return (
      <User
        size={iconSize}
        strokeWidth={1.65}
        aria-hidden="true"
        style={{ color: "var(--text-secondary)" }}
      />
    );
  };

  return (
    <span
      className={`bc-avatar ${isSquareBadge ? "bc-avatar-square" : "bc-avatar-circle"}`}
      style={style}
      onClick={onClick}
      title={title}
      role={onClick ? "button" : undefined}
    >
      {renderGlyph()}
      {!isSquareBadge &&
      (kind === "human" || kind === "direct") &&
      onlineState === "online" ? (
        <span className="bc-avatar-dot" />
      ) : null}
    </span>
  );
}
