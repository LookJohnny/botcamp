import { BookOpen, Bookmark, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MessageView } from "../types.js";
import { formatShortTime } from "../utils.js";

const SAVED_POST_HEADER_RE = /^\[SAVED_POST:[^\]]+\]\s*/u;

export function cleanSavedNoteBody(rawBody: string): string {
  const withoutMarker = rawBody.replace(SAVED_POST_HEADER_RE, "").trim();
  return withoutMarker;
}

export function summarizeSavedNoteTitle(body: string): string {
  const firstLine =
    body
      .split("\n")
      .map((line) => line.replace(/^#{1,6}\s+/u, "").trim())
      .find((line) => line.length > 0) ?? "收藏笔记";
  return firstLine.length > 42 ? `${firstLine.slice(0, 42)}…` : firstLine;
}

export interface SavedNotesQuickPickerProps {
  readonly savedNotes: readonly MessageView[];
  readonly onInsertNote: (noteText: string) => void;
  readonly onOpenSavedMessages?: (() => void) | undefined;
  readonly buttonClassName?: string | undefined;
  readonly label?: string | undefined;
  readonly testIdPrefix?: string | undefined;
}

export function SavedNotesQuickPicker({
  savedNotes,
  onInsertNote,
  onOpenSavedMessages,
  buttonClassName = "bc-btn sm ghost",
  label = "📚 引用我的收藏",
  testIdPrefix = "composer",
}: SavedNotesQuickPickerProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const usableNotes = useMemo(() => {
    const items: {
      readonly messageId: string;
      readonly title: string;
      readonly body: string;
      readonly createdAt: string;
    }[] = [];
    for (let i = savedNotes.length - 1; i >= 0; i -= 1) {
      const msg = savedNotes[i];
      if (!msg || msg.retracted_at) continue;
      const body = cleanSavedNoteBody(msg.body);
      if (!body) continue;
      items.push({
        messageId: msg.message_id,
        title: summarizeSavedNoteTitle(body),
        body,
        createdAt: msg.created_at,
      });
      if (items.length >= 12) break;
    }
    return items;
  }, [savedNotes]);

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (ev: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div
      ref={wrapRef}
      className="bc-saved-picker-wrap"
      style={{ position: "relative", display: "inline-flex" }}
    >
      <button
        type="button"
        className={`${buttonClassName} bc-saved-picker-btn ${open ? "active" : ""}`}
        data-testid={`${testIdPrefix}-saved-notes-picker-btn`}
        aria-expanded={open}
        title="从「我的收藏」一键插入常用项目介绍、合作门槛或备忘资料"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{label}</span>
        {usableNotes.length > 0 ? (
          <span className="bc-saved-picker-count">{String(usableNotes.length)}</span>
        ) : null}
      </button>

      {open ? (
        <div
          className="bc-saved-picker-popover"
          data-testid={`${testIdPrefix}-saved-notes-popover`}
          role="dialog"
          aria-label="引用我的收藏"
        >
          <div className="bc-saved-picker-header">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <BookOpen size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>我的收藏 · 点击一键插入</span>
            </span>
            <button
              type="button"
              className="bc-hover-btn"
              aria-label="关闭收藏列表"
              onClick={() => setOpen(false)}
            >
              <X size={13} />
            </button>
          </div>

          {usableNotes.length === 0 ? (
            <div className="bc-saved-picker-empty">
              <p style={{ margin: 0 }}>
                「我的收藏」还没有常用资料。把项目介绍、报价说明或个人名片存进去后，发帖和派活都能一键插入。
              </p>
              {onOpenSavedMessages ? (
                <button
                  type="button"
                  className="bc-btn sm"
                  data-testid={`${testIdPrefix}-open-saved-messages-btn`}
                  onClick={() => {
                    setOpen(false);
                    onOpenSavedMessages();
                  }}
                >
                  <Plus size={13} />
                  <span>去「我的收藏」记一条</span>
                </button>
              ) : null}
            </div>
          ) : (
            <div className="bc-saved-picker-list">
              {usableNotes.map((note) => (
                <button
                  key={note.messageId}
                  type="button"
                  className="bc-saved-picker-item"
                  data-testid={`${testIdPrefix}-saved-note-item-${note.messageId}`}
                  onClick={() => {
                    onInsertNote(note.body);
                    setOpen(false);
                  }}
                >
                  <div className="bc-saved-picker-item-top">
                    <span className="bc-saved-picker-item-title">
                      <Bookmark
                        size={11}
                        strokeWidth={1.8}
                        aria-hidden="true"
                        style={{ flexShrink: 0 }}
                      />
                      <span>{note.title}</span>
                    </span>
                    <span className="bc-saved-picker-item-time">
                      {formatShortTime(note.createdAt)}
                    </span>
                  </div>
                  <div className="bc-saved-picker-item-snippet">
                    {note.body.slice(0, 96)}
                    {note.body.length > 96 ? "…" : ""}
                  </div>
                </button>
              ))}
              {onOpenSavedMessages ? (
                <button
                  type="button"
                  className="bc-saved-picker-manage-link"
                  onClick={() => {
                    setOpen(false);
                    onOpenSavedMessages();
                  }}
                >
                  管理「我的收藏」全部内容 →
                </button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
