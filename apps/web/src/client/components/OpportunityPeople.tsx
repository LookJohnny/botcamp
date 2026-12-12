import { useState } from "react";
import { Bell, BellOff, Heart, LockKeyhole } from "lucide-react";
import { ConfirmSheet, Sheet, when } from "./OpportunityKit.js";
import type { PrivateShelf, ShelfChange } from "./opportunity-memory.js";

export type UpdateLocal = (change: ShelfChange) => Promise<boolean>;
type NoteRef = { alias: string; peerKey: string };
export function NoteEditor({ partner, shelf, write, close, error }: {
  partner: NoteRef; shelf: PrivateShelf; write: UpdateLocal; close: () => void; error: string;
}) {
  const entry = shelf.notes.find((n) => n.peerKey === partner.peerKey);
  const [value, setValue] = useState(entry?.reason ?? "");
  const [optIn, setOptIn] = useState(false);
  const [restore, setRestore] = useState(false);
  const forgotten = shelf.forgotten.includes(partner.peerKey);
  const save = async () => {
    if (!shelf.enabled && (!optIn || !(await write({ kind: "enable", value: true })))) return;
    if (await write({ kind: "note", ...partner, reason: value, restore })) close();
  };
  return <Sheet title={"我欣赏 " + partner.alias + " 的地方"} close={close} error={error}>
    <div className="v55-form">
      <p><LockKeyhole /> 只保存在本机当前账号，不会关注、点赞或通知对方，也不会发给助手。</p>
      <label>欣赏理由<textarea value={value} onChange={(e) => setValue(e.target.value)} maxLength={500}
        rows={4} placeholder="哪次交流或哪项作品让你想再合作？" /></label>
      {!shelf.enabled && <label className="v55-check"><input type="checkbox" checked={optIn}
        onChange={(e) => setOptIn(e.target.checked)} />启用本机关系记忆，记录之后的合作进度，有新的合适机会时提醒我。</label>}
      {forgotten && <label className="v55-check"><input type="checkbox" checked={restore}
        onChange={(e) => setRestore(e.target.checked)} />我曾忘记这位伙伴，愿意从现在重新记录。</label>}
    </div>
    <footer><button className="v55-primary" disabled={!value.trim() || (!shelf.enabled && !optIn) || (forgotten && !restore)}
      onClick={() => void save()}>仅自己保存</button></footer>
  </Sheet>;
}

export function People({ shelf, write, edit, openProject, error }: {
  shelf: PrivateShelf; write: UpdateLocal; edit: (person: NoteRef) => void;
  openProject: (projectId: string) => void; error: string;
}) {
  const [forget, setForget] = useState<NoteRef | null>(null);
  return <>
    <h1>我想再合作的人</h1>
    <section className="v55-panel">
      <div className="v55-between">
        <h3><LockKeyhole /> 本机关系记忆</h3>
        <button className={shelf.enabled ? "" : "v55-primary"}
          onClick={() => void write({ kind: "enable", value: !shelf.enabled })}>
          {shelf.enabled ? "暂停记录和提醒" : "在本机开启"}
        </button>
      </div>
      <p>开启后按项目化名记录今后的接洽、贡献和共同验收。只有双方都允许的新机会才会提醒你，发送邀请前由你确认。</p>
      <small>不上传或云同步。清除本机应用数据会清除这些记录。暂停后保留已有笔记。</small>
    </section>
    {!shelf.notes.length && <p className="v55-empty"><Heart /> 还没记下谁。可以先从合作机会或项目群里记一笔欣赏理由。</p>}
    {shelf.notes.map((note) => <article className="v55-panel" key={note.peerKey}>
      <div className="v55-between"><h2>{note.alias}</h2>
        <small>{note.muted || !shelf.enabled ? "提醒已暂停" : "有合适的新机会时提醒"}</small></div>
      {note.reason && <p className="v55-quote v55-pre">{note.reason}</p>}
      {note.projects.map((memo) => <button className="v55-list-item" key={memo.projectId}
        onClick={() => openProject(memo.projectId)}>
        <span><strong>{memo.title}</strong><small>{memo.stage} {when(memo.when)}
          {memo.version ? " · v" + String(memo.version) : ""}</small>
          {memo.contributions.length > 0 && <small>{memo.contributions.join(" ")}</small>}</span>
        <span>查看项目</span>
      </button>)}
      <div className="v55-row v55-actions">
        <button onClick={() => edit({ alias: note.alias, peerKey: note.peerKey })}>{note.reason ? "编辑理由" : "记下欣赏理由"}</button>
        <button disabled={!shelf.enabled} onClick={() => void write({ kind: "mute", peerKey: note.peerKey, value: !note.muted })}>
          {note.muted ? <><Bell /> 恢复提醒</> : <><BellOff /> 暂停提醒</>}</button>
        <button className="v55-link" onClick={() => setForget(note)}>忘记</button>
      </div>
    </article>)}
    {forget && <ConfirmSheet title={"忘记 " + forget.alias + "？"} close={() => setForget(null)}
      busy={false} error={error} label="确认忘记" confirm={() => {
        void write({ kind: "forget", peerKey: forget.peerKey }).then((saved) => { if (saved) setForget(null); });
      }}>删除这位伙伴的本机备注、合作记录和重联提醒。仅保留匿名标记，防止历史记录自动补回。共同项目和已交付文件继续保留。</ConfirmSheet>}
  </>;
}
