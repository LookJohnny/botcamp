import { Download } from "lucide-react";
import { useState } from "react";
import { platformApi } from "../api.js";
import type { AccountExportBundle } from "../types.js";

export function requestAccountDownload(bundle: AccountExportBundle): string {
  const filename = `botcamp-account-export-${bundle.actor.handle}.json`;
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json;charset=utf-8" });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = filename;
    link.hidden = true;
    // The desktop save dialog listens for download clicks on the document.
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  return `已发起下载 ${filename}。请确认文件已保存并能打开。\n` +
    `${bundle.messages.length} 条消息 · ${bundle.bookmarks.length} 条收藏 · ${bundle.bots.length} 个助手 · ` +
    `${bundle.workspace_tasks.length} 个任务 · ${bundle.ledger_tasks.length} 条账本记录`;
}

export function AccountExport({ actorId }: { actorId: string }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);

  async function download(button: HTMLButtonElement) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const bundle = await platformApi.exportAccountData();
      if (!button.isConnected) return;
      if (bundle.actor.actor_id !== actorId) {
        setNotice({ error: true, text: "当前账号已变更。请重新登录后再导出。" });
        return;
      }
      setNotice({ error: false, text: requestAccountDownload(bundle) });
    } catch {
      setNotice({ error: true, text: "导出账户数据失败。请检查网络和下载权限后重试，或在浏览器中打开同一服务再导出。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section style={{
      padding: "10px 12px", borderRadius: 10, background: "var(--bg-elevated)",
      border: "1px solid var(--border-subtle)", display: "grid", gap: 8,
      fontSize: "12px", lineHeight: 1.5, overflowWrap: "anywhere",
    }}>
      <strong style={{ fontSize: "13px" }}>导出账户记录（JSON）</strong>
      <div>
        包含会话消息、收藏、自建助手、任务和账本等记录。附件只含文件信息，请在原会话中另存原件。
        文件可能含私人内容，请妥善保管。
      </div>
      <div>
        合作目标、项目记录和本机关系备注需另行保存。请复制需要的内容，双方确认后可在项目中点击「下载成果」保存正文。
      </div>
      <button
        type="button"
        className="bc-btn sm primary"
        data-testid="export-account-data-btn"
        disabled={busy}
        onClick={event => void download(event.currentTarget)}
      >
        <Download size={14} />
        <span>{busy ? "正在导出..." : "一键导出我的数据"}</span>
      </button>
      {notice && (
        <div
          data-testid={notice.error ? "export-account-data-error" : "export-account-data-summary"}
          role={notice.error ? "alert" : "status"}
          style={{ whiteSpace: "pre-line", color: notice.error ? "var(--accent-rose, #ef4444)" : "inherit" }}
        >
          {notice.text}
        </div>
      )}
    </section>
  );
}
