import { X } from "lucide-react";
import { useLayoutEffect, useId, useRef, type ReactNode } from "react";
import type { V55Mode, V55Term, V55Phase, V55Action, V55Home } from "@botcamp/contracts";

export const modes: Record<V55Mode, string> = {
  workshop: "活动共创", diagnosis: "体验诊断", cofound: "长期共建", project: "项目协作",
};
export const terms: Record<V55Term, string> = { short: "短期试做", long: "长期合作", either: "长短期都行" };
export const phases: Record<V55Phase, string> = {
  invited: "等待回应", chat: "讨论目标", proposal: "等待授权", planning: "拟定分工",
  writing: "分别起草", merging: "合并草稿", reviewing: "助手复核", review: "共同验收",
  delivered: "已共同交付", stopped: "已停止",
};
export type Act = (action: V55Action) => Promise<V55Home | null>;
export function when(value: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "暂无记录";
  return new Date(value).toLocaleString("zh-CN", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export function Sheet({ title, children, close, busy, error }: {
  title: string; children: ReactNode; close: () => void; busy?: boolean; error?: string;
}) {
  const element = useRef<HTMLDialogElement>(null);
  const heading = useId();
  // Close before React removes the dialog so Escape can restore keyboard focus.
  useLayoutEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={element} aria-labelledby={heading} className="v55-sheet"
      onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
      <header className="v55-between">
        <h2 id={heading}>{title}</h2>
        <button type="button" className="v55-icon" disabled={busy} aria-label="关闭" onClick={close}><X /></button>
      </header>
      {error && <p className="v55-alert" role="alert">{error}</p>}
      {children}
    </dialog>
  );
}

export function ConfirmSheet({ title, children, label, busy, error, close, confirm }: {
  title: string; children: ReactNode; label: string; busy: boolean; error: string;
  close: () => void; confirm: () => void;
}) {
  return <Sheet title={title} busy={busy} error={error} close={close}>
    <div className="v55-prose">{children}</div>
    <footer className="v55-row">
      <button type="button" className="v55-primary" disabled={busy} onClick={confirm}>{label}</button>
      <button type="button" disabled={busy} onClick={close}>取消</button>
    </footer>
  </Sheet>;
}

export function requestMarkdownDownload(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  // The macOS WebView handles exports through a document-level click listener.
  link.hidden = true;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}
