import { ChevronDown, ChevronRight, Square, Zap } from "lucide-react";
import { useState } from "react";
import type { WorkspaceTask, WorkspaceTaskReview } from "../types.js";
import { formatShortTime, reviewStatusMeta } from "../utils.js";

export interface TaskReviewsPanelProps {
  readonly task: WorkspaceTask;
  readonly compact?: boolean;
  readonly onReviseFromReview: (
    taskId: string,
    feedback: string,
  ) => Promise<void> | void;
  readonly onStopTask?: (taskId: string) => void;
}

export function TaskReviewsPanel({
  task,
  compact = false,
  onReviseFromReview,
  onStopTask,
}: TaskReviewsPanelProps) {
  const [expandedIds, setExpandedIds] = useState<Readonly<Record<string, boolean>>>(
    {},
  );
  const [revisingReviewId, setRevisingReviewId] = useState<string | null>(null);

  const reviews = task.reviews ?? [];
  if (reviews.length === 0) {
    return null;
  }

  const toggleExpand = (reviewId: string, currentExpanded: boolean): void => {
    setExpandedIds((prev) => ({
      ...prev,
      [reviewId]: !currentExpanded,
    }));
  };

  const handleReviseClick = (review: WorkspaceTaskReview): void => {
    if (revisingReviewId !== null) return;
    const trimmedSummary = review.summary.trim();
    const feedback = `请根据 @${review.reviewer_bot.handle} 的复核意见（v${String(review.revision)}）进行修改：\n${trimmedSummary}`;
    setRevisingReviewId(review.review_id);
    void Promise.resolve(onReviseFromReview(task.task_id, feedback)).finally(() =>
      setRevisingReviewId(null),
    );
  };

  return (
    <div className="bc-reviews-panel" data-testid="task-reviews-panel">
      {reviews.map((review) => {
        const meta = reviewStatusMeta(review);
        const explicitState = expandedIds[review.review_id];
        const isExpanded = explicitState !== undefined ? explicitState : !compact;
        const isRunningReview =
          review.status === "queued" || review.status === "running";
        const canReviseFromReview =
          review.status === "completed" &&
          task.apply_status !== "applying" &&
          task.status !== "queued" &&
          task.status !== "running";

        return (
          <div
            key={review.review_id}
            className="bc-review-item"
            data-testid={`task-review-item-${review.review_id}`}
          >
            <button
              type="button"
              className="bc-review-header"
              onClick={() => toggleExpand(review.review_id, isExpanded)}
            >
              <span className="bc-review-title">
                {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>
                  🤝 @{review.reviewer_bot.handle} 单层复核 (depth 1/1 · v
                  {String(review.revision)})
                </span>
              </span>
              <span className={`bc-review-badge ${meta.tone}`}>
                {meta.label}
              </span>
            </button>

            <div
              className={`bc-review-summary ${isExpanded ? "" : "clamped"}`}
              onClick={() => {
                if (!isExpanded) toggleExpand(review.review_id, false);
              }}
            >
              {review.summary || "等待复核意见..."}
            </div>

            {isExpanded ? (
              <div className="bc-review-footer">
                <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                  {review.triggered_by === "auto_handoff"
                    ? "自动互审触发"
                    : review.triggered_by === "dual_mention"
                      ? "双 @ 交接触发"
                      : "手动交接复核"}{" "}
                  · {formatShortTime(review.updated_at)}
                </span>

                <div style={{ display: "inline-flex", gap: 6, flexShrink: 0 }}>
                  {isRunningReview && onStopTask ? (
                    <button
                      type="button"
                      className="bc-btn sm danger"
                      onClick={() => onStopTask(task.task_id)}
                    >
                      <Square size={11} />
                      <span>停止复核</span>
                    </button>
                  ) : null}
                  {canReviseFromReview ? (
                    <button
                      type="button"
                      className="bc-btn sm amber"
                      data-testid="revise-from-review-btn"
                      disabled={revisingReviewId === review.review_id}
                      onClick={() => handleReviseClick(review)}
                    >
                      <Zap size={12} />
                      <span>
                        {revisingReviewId === review.review_id
                          ? "提交返工..."
                          : "⚡ 按复核意见返工"}
                      </span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : canReviseFromReview &&
              review.verdict === "changes_requested" ? (
              <div className="bc-review-footer">
                <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                  点击展开完整复核意见
                </span>
                <button
                  type="button"
                  className="bc-btn sm amber"
                  data-testid="revise-from-review-btn"
                  disabled={revisingReviewId === review.review_id}
                  onClick={() => handleReviseClick(review)}
                >
                  <Zap size={12} />
                  <span>
                    {revisingReviewId === review.review_id
                      ? "提交返工..."
                      : "⚡ 按复核意见返工"}
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
