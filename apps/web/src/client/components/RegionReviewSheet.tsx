import type { RegionAction, RegionHome } from "@botcamp/contracts";
import { ConfirmSheet, Sheet } from "./OpportunityKit.js";
import { regionLabel } from "./region-connection.js";

function describe(action: RegionAction, home: RegionHome) {
  const project = "projectId" in action ? home.projects.find(p => p.id === action.projectId) : null;
  const work = project?.work;
  if ("consentTo" in action && action.consentTo !== home.peerRegion) return null;
  if ("projectId" in action && (!project || project.state === "closed")) return null;
  if ("round" in action && action.round !== (work?.round ?? 0)) return null;
  switch (action.kind) {
    case "publish":
      return {
        title: "公开跨区名片？", label: "同意公开",
        notice: "名片保存在归属区。对方地区的用户可通过搜索看到你的全球 ID、别名和简介，并按 ID 发起邀请。可随时撤下，已被保存的副本无法收回。",
        body: [action.alias, action.summary].join("\n"),
      };
    case "unpublish":
      return home.profile && {
        title: "撤下跨区名片？", label: "确认撤下",
        notice: "将停止对外展示这张名片。已建立的项目和对方已保存的副本仍会保留。", body: home.profile.alias,
      };
    case "search":
      return {
        title: "向对方地区查询？", label: "同意查询",
        notice: "只发送本次搜索词，用于查找对方授权公开的名片。不会发送你的账号信息。请避免输入联系方式或敏感信息。",
        body: action.query || "无搜索词，浏览公开名片",
      };
    case "invite":
      return {
        title: "发出项目邀请？", label: "同意并邀请",
        notice: "发送双方全球 ID、项目编号和以下项目名称。对方同意后才能开始双人群聊。", body: action.title,
      };
    case "join":
      return project?.state === "invited" && !project.isHost && {
        title: "加入双人项目？", label: "同意并加入",
        notice: "向邀请人发送加入状态。双方可以在项目内聊天。助手执行、稿件共享仍需另行确认。",
      };
    case "close":
      return {
        title: project?.state === "active" ? "关闭双人项目？" : "结束这次邀请？",
        label: "确认结束", notice: "通知伙伴本项目已关闭，不能再发送消息或继续协作。此前发出的内容无法收回。",
      };
    case "message":
      return project?.state === "active" && {
        title: "发送跨区消息？", label: "同意并发送",
        notice: "以下消息、消息编号与发送时间将发送给项目伙伴。对方可保存消息，发出后无法收回。", body: action.text,
      };
    case "propose":
      return project?.isHost && (!work || work.phase === "delivered" || work.phase === "stopped") && {
        title: "提出共同目标？", label: "同意发送目标",
        notice: "目标全文将发送给伙伴。双方分别授权后，目标也会交给各自选定的本机助手。" +
          (work?.phase === "delivered" ? "旧版成果将被替换，请先下载。" : ""),
        body: action.goal,
      };
    case "grant": {
      const bot = home.bots.find(b => b.actor_id === action.botId);
      const device = home.devices.find(d => d.device_id === action.deviceId);
      return bot && device && work?.phase === "proposal" && !work.myGranted && {
        title: "允许本机助手起草？", label: "同意并授权",
        notice: "本次授权仅用于这一轮，最长 1 小时。伙伴会收到授权状态和到期时间。未确认共享的草稿留在本区。你可以停止本轮。" +
          (device.online === false ? "设备当前离线，需在授权有效期内重连才能执行。" : ""),
        body: device.device_label + " · " + bot.display_name + " (@" + bot.handle + ")\n" + work.goal,
      };
    }
    case "share":
      return work?.phase === "preview" && !work.myShared && work.draft?.hash === action.hash && {
        title: "共享这份稿件？", label: "同意共享全文",
        notice: "将以下全文与版本校验值发送给伙伴，用于合稿与验收。如含敏感信息，请取消共享并停止本轮。已共享内容无法收回。",
        body: work.draft.text,
      };
    case "approve":
      return work?.phase === "review" && !work.myApproved && work.artifact?.hash === action.hash && {
        title: "签收这一版共同成果？", label: "确认验收此版",
        notice: "将发送该版本的校验值与验收决定。签收不可撤回，另一方仍可退回。双方验收同一版后才可下载交付文件。",
        body: work.artifact.text,
      };
    case "stop":
      return work && !work.myApproved && work.phase !== "stopped" && work.phase !== "delivered" && {
        title: "停止本轮协作？", label: "确认停止",
        notice: "将停止本轮授权，并通知伙伴。此前已发送的稿件无法收回，发起人可重新提出目标。",
      };
    case "dismiss":
      return {
        title: "忽略这条助手建议？", label: "确认忽略",
        notice: "只移除本区建议。不会发送给伙伴。",
        body: project?.proposals.find(p => p.id === action.proposalId)?.text,
      };
    case "suggest":
      return null;
  }
}

export function RegionReviewSheet({ action, home, busy, error, close, confirm }: {
  action: RegionAction; home: RegionHome; busy: boolean; error: string;
  close: () => void; confirm: () => void;
}) {
  const data = describe(action, home);
  if (!data) return <Sheet title="项目或授权已更新" close={close}>
    <p>请返回核对最新内容、设备配对状态和授权后再操作。</p>
  </Sheet>;
  const project = "projectId" in action ? home.projects.find(p => p.id === action.projectId) : null;
  const peer = action.kind === "invite" ? action.peerId : project?.peerId;
  const local = action.kind === "unpublish" || action.kind === "dismiss";
  const receiver = action.kind === "search" ? "名片目录" : peer ? "项目伙伴" : "的用户";
  return <ConfirmSheet title={data.title} label={data.label} error={error} busy={busy} close={close} confirm={confirm}>
    {!local && <div className="v55-soft">
      <b>{regionLabel[home.region]} → {regionLabel[home.peerRegion]}{receiver}</b>
      {peer && <p>接收方 <bdi>{peer}</bdi></p>}
      {action.kind !== "search" && <p>我的全球 ID <bdi>{home.globalId}</bdi></p>}
      {project && <small>同步双方全球 ID、项目编号、操作状态与相关轮次 · <bdi>{project.title}</bdi></small>}
    </div>}
    <p>{data.notice}</p>
    {"body" in data && data.body && <div className="v55-report">{data.body}</div>}
    {"hash" in action && <small>版本校验值 {action.hash}</small>}
  </ConfirmSheet>;
}
