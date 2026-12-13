import { useState } from "react";
import { Search } from "lucide-react";
import type { RegionCard, RegionHome } from "@botcamp/contracts";
import { regionLabel, type RegionReview } from "./region-connection.js";

export function RegionProfile({ home, busy, review }: {
  home: RegionHome; busy: boolean; review: RegionReview;
}) {
  const { profile, peerRegion } = home;
  const [alias, setAlias] = useState(profile?.alias ?? "");
  const [summary, setSummary] = useState(profile?.summary ?? "");
  return <section className="v55-panel">
    <header className="v55-between">
      <h2>我的名片</h2><span className="v55-pill">{profile ? regionLabel[peerRegion] + "可查" : "未公开"}</span>
    </header>
    <p>公开后，{regionLabel[peerRegion]}用户可按别名或简介找到你，并通过全球 ID 邀请你。</p>
    <div className="v55-form">
      <label>公开别名<input maxLength={40} disabled={busy} autoComplete="off" value={alias}
        placeholder="给伙伴看的名字" onChange={e => setAlias(e.target.value)} /></label>
      <label>协作简介（选填）<textarea rows={2} maxLength={240} disabled={busy} value={summary}
        placeholder="说明你擅长什么、希望怎样合作" onChange={e => setSummary(e.target.value)} /></label>
      <div className="v55-row">
        <button disabled={busy || !alias.trim() ||
          (profile?.alias === alias.trim() && profile.summary === summary.trim())}
          onClick={() => review({ kind: "publish", alias: alias.trim(), summary: summary.trim(), consentTo: peerRegion })}>
          {profile ? "更新名片" : "公开名片"}</button>
        {profile && <button className="v55-link" disabled={busy} onClick={() => review({ kind: "unpublish" })}>
          撤下名片</button>}
      </div>
    </div>
  </section>;
}

export function RegionDirectory({ home, busy, review, cards, clear }: {
  home: RegionHome; busy: boolean; review: RegionReview; cards: RegionCard[] | null; clear: () => void;
}) {
  const consentTo = home.peerRegion;
  const [query, setQuery] = useState("");
  const [inviting, setInviting] = useState("");
  const [title, setTitle] = useState("");
  const reset = () => { setInviting(""); setTitle(""); };
  return <section className="v55-panel">
    <h2>寻找{regionLabel[consentTo]}伙伴</h2>
    <p>只看本人授权公开的名片。你也可以不公开自己的名片，直接发起邀请。</p>
    <form className="v55-form" onSubmit={e => {
      e.preventDefault();
      reset();
      clear();
      review({ kind: "search", query: query.trim(), consentTo });
    }}>
      <label>搜索词<input maxLength={80} autoComplete="off" value={query} disabled={busy}
        placeholder="别名、关键词或全球 ID，留空浏览"
        onChange={e => { clear(); reset(); setQuery(e.target.value); }} /></label>
      <button className="v55-primary" type="submit" disabled={busy}><Search /> 搜索公开名片</button>
    </form>
    {cards && !cards.length && <p role="status">未找到相关公开名片，试试其他关键词。</p>}
    {cards?.map(({ alias, summary, globalId }) => <article className="v55-soft" key={globalId}>
      <h3><bdi>{alias}</bdi></h3>
      <small>{globalId}</small>
      <p className="v55-pre">{summary}</p>
      {inviting === globalId ? <div className="v55-form">
        <label>项目名称<input maxLength={120} disabled={busy} value={title}
          onChange={e => setTitle(e.target.value)} placeholder="用一句话说明你们想共同完成什么" /></label>
        <div className="v55-row">
          <button className="v55-primary" disabled={busy || !title.trim()}
            onClick={() => review({ kind: "invite", peerId: globalId, title: title.trim(), consentTo })}>
            预览邀请</button>
          <button className="v55-link" disabled={busy} onClick={reset}>取消</button>
        </div>
      </div> : <button className="v55-actions" disabled={busy} onClick={() => {
        setInviting(globalId); setTitle("");
      }}>邀请合作</button>}
    </article>)}
  </section>;
}
