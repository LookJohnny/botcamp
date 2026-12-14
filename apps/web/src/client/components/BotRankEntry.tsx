import { lazy, Suspense, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import type { CirclePolicy, PersonalMemory, RankEvent, RankFeedback, RankReference, RankTrace, V55Home } from "@botcamp/contracts";
import { platformApi } from "../api.js";

const Workspace = lazy(() => import("./BotRankWorkspace.js"));

export interface WorkspaceProps {
  circleId: string | undefined;
  scopeName: string | undefined;
  initialText?: string;
  memory?: PersonalMemory | undefined;
  policy?: CirclePolicy | undefined;
  founder?: boolean;
  home?: V55Home | undefined;
  onBack: () => void;
  backLabel: string;
}

export function BotRankEntry({ open }: { open: () => void }) {
  return <button type="button" className="v55-circles-link" data-testid="open-botrank" onClick={open}>
    <Sparkles /> 智能匹配
  </button>;
}

export function BotRankWorkspace(props: WorkspaceProps) {
  return <Suspense fallback={<main className="bc-stage v55-home"><p className="v55-empty">正在打开智能匹配…</p></main>}>
    <Workspace key={props.circleId ?? ""} {...props} />
  </Suspense>;
}

export const feedbackLabels = {
  useful: "很有用", mismatch: "条件不符合", contacted: "已经联系", later: "暂时不需要",
  negotiate: "希望继续协商", completed: "已经完成合作",
} satisfies Record<Exclude<RankFeedback, "viewed">, string>;

const events: Record<RankEvent["kind"], string> = {
  ...feedbackLabels, viewed: "查看推荐", accepted: "同意建立联系", negotiating: "开始协商", quoted: "正式报价",
  confirmed: "双方确认", sampled: "寄样", paid: "付款", delivered: "验收交付", cancelled: "取消",
  disputed: "提出争议", refunded: "退款", repeated: "再次合作",
};
const reporters: Record<RankEvent["by"], string> = {
  agent: "我的助手", human: "本人反馈", bilateral: "双方回执", platform: "平台记录", external: "外部凭证",
};

// Never mark an off-screen card as viewed just because a page or a polling
// request loaded it. Opening its details is a separate, non-evaluative event.
export function recordView(reference: RankReference, circleId: string | undefined) {
  return platformApi.botrank({
    kind: "feedback", recommendationId: reference.recommendationId, feedback: "viewed",
    ...(circleId && { circleId }),
  }).catch(() => undefined);
}

type FeedbackProps = {
  reference: RankReference;
  circleId: string | undefined;
  onChange?: (() => void) | undefined;
};

export function RankFeedbackMenu(props: FeedbackProps) {
  return <Feedback key={props.reference.matchId} {...props} />;
}

function Feedback({ reference, circleId, onChange }: FeedbackProps) {
  const [saved, setSaved] = useState<Exclude<RankFeedback, "viewed">>();
  const [trace, setTrace] = useState<RankTrace>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const opened = useRef(false);
  async function inspect() {
    setBusy(true);
    setError("");
    setTrace(undefined);
    try {
      const result = await platformApi.botrank({ kind: "trace", recommendationId: reference.recommendationId,
        ...(circleId && { circleId }) });
      if (result.trace?.matchId !== reference.matchId || result.trace.recommendationId !== reference.recommendationId) {
        throw new Error("请刷新推荐后再查看记录。");
      }
      setTrace(result.trace);
    } catch (err) { setError(err instanceof Error ? err.message : "未能读取推荐记录。"); }
    finally { setBusy(false); }
  }
  async function respond(feedback: Exclude<RankFeedback, "viewed">) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await platformApi.botrank({
        kind: "feedback", recommendationId: reference.recommendationId, feedback, ...(circleId && { circleId }),
      });
      setSaved(feedback);
      setTrace(undefined);
      if (feedback === "mismatch" || feedback === "later") onChange?.();
    } catch (err) { setError(err instanceof Error ? err.message : "未能保存反馈，请刷新推荐。"); }
    finally { setBusy(false); }
  }
  return <details onToggle={e => {
    if (!opened.current && e.currentTarget.open) {
      opened.current = true;
      void recordView(reference, circleId);
    }
  }}>
    <summary>推荐反馈{saved && " · " + feedbackLabels[saved]}</summary>
    <small>反馈仅用于改进推荐。不会代发消息、确认方案或验收合作。</small>
    <div className="v55-row">
      {(Object.keys(feedbackLabels) as (keyof typeof feedbackLabels)[]).map(key =>
        <button key={key} type="button" disabled={busy || saved === key}
          aria-pressed={saved === key} onClick={() => void respond(key)}>{feedbackLabels[key]}</button>)}
    </div>
    {saved && <small role="status">已记录「{feedbackLabels[saved]}」</small>}
    <div className="v55-row"><button type="button" className="v55-link" disabled={busy}
      onClick={() => void inspect()}>查看本次推荐记录</button></div>
    {trace?.recommendationId === reference.recommendationId && <section aria-label="本次推荐记录">
      <small>推荐于 {new Date(trace.exposedAt).toLocaleString("zh-CN")}</small>
      {trace.events.map(event => <p key={event.eventId}>{reporters[event.by]} · {events[event.kind]}{" "}
        <small>{new Date(event.at).toLocaleString("zh-CN")}</small></p>)}
    </section>}
    {error && <p className="v55-alert" role="alert">{error}</p>}
  </details>;
}
