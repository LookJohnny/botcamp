import { createContext, useContext, useMemo } from "react";
import { ArrowUpRight, X } from "lucide-react";
import type {
  CampOverviewView,
  CampVillagerOverviewItem,
  WorkspaceTask,
} from "../types.js";
import {
  deriveOfficeState,
  orderDeskVillagers,
  resolveSpecialistProfile,
} from "../office/office-model.js";
import { VillagerSprite } from "./VillagerSprite.js";

/** Provides live workspaceTasks from App.tsx so CampMiniPiP always matches Studio desk status. */
export const StudioTasksContext = createContext<readonly WorkspaceTask[] | null>(null);
/** Provides signed-in viewer handle so CampMiniPiP filters review badges identically to OfficeStage. */
export const StudioViewerHandleContext = createContext<string | null>(null);

export interface CampMiniPiPProps {
  readonly open: boolean;
  readonly overview: CampOverviewView | null;
  readonly workspaceTasks?: readonly WorkspaceTask[];
  readonly viewerHandle?: string | null;
  readonly activeThreadId?: string | null;
  readonly preferredBotHandles?: readonly string[];
  readonly onClose: () => void;
  readonly onExpandCamp: () => void;
  readonly onCollectAllHarvests?: () => Promise<void>;
}

/** Compact studio status card shown beside a chat: truthful live desk status matching Studio. */
export function CampMiniPiP({
  open,
  overview,
  workspaceTasks,
  viewerHandle,
  activeThreadId = null,
  preferredBotHandles = [],
  onClose,
  onExpandCamp,
}: CampMiniPiPProps) {
  const contextTasks = useContext(StudioTasksContext);
  const contextViewerHandle = useContext(StudioViewerHandleContext);
  const effectiveTasks = workspaceTasks ?? contextTasks;
  const effectiveViewerHandle = viewerHandle ?? contextViewerHandle;

  const deskByHandle = useMemo(() => {
    if (!effectiveTasks || !overview) return null;
    const derived = deriveOfficeState(
      overview.villagers,
      effectiveTasks,
      Date.now(),
      effectiveViewerHandle,
    );
    return new Map(derived.desks.map((d) => [d.handle.toLowerCase(), d]));
  }, [overview, effectiveTasks, effectiveViewerHandle]);

  if (!open) return null;

  const preferred = new Set(preferredBotHandles.map((h) => h.toLowerCase()));
  const all = orderDeskVillagers(overview?.villagers ?? []);
  const relevant = (v: CampVillagerOverviewItem) =>
    (activeThreadId !== null && v.activity.active_thread_id === activeThreadId) ||
    preferred.has(v.handle.toLowerCase());
  const rows = [...all.filter(relevant), ...all.filter((v) => !relevant(v))].slice(0, 4);

  return (
    <aside className="bc-camp-mini-pip bc-office-pip" data-testid="camp-mini-pip">
      <div className="bc-office-pip-head">
        <span>工作室</span>
        <div className="actions">
          <button
            type="button"
            data-testid="expand-camp-pip-btn"
            onClick={onExpandCamp}
          >
            进入 <ArrowUpRight size={12} />
          </button>
          <button type="button" onClick={onClose} aria-label="关闭工作室小窗">
            <X size={13} />
          </button>
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="bc-office-pip-empty">还没有助手</div>
      ) : (
        rows.map((v) => {
          const desk = deskByHandle?.get(v.handle.toLowerCase()) ?? null;
          const profile = desk?.profile ?? resolveSpecialistProfile(v);
          let statusClass: "working" | "needs_you" | "idle";
          let statusLabel: string;
          if (desk) {
            statusClass = desk.status;
            statusLabel =
              desk.status === "working"
                ? "工作中"
                : desk.status === "needs_you"
                  ? desk.reviewCount > 1
                    ? `${String(desk.reviewCount)} 待审`
                    : "待审"
                  : "空闲";
          } else {
            const working = v.activity.activity_kind !== "idle";
            statusClass = working ? "working" : "idle";
            statusLabel = working ? "工作中" : "空闲";
          }
          return (
            <div key={v.handle} className="bc-office-pip-row">
              <VillagerSprite spec={v.villager} profile={profile} size={22} showEmote={false} />
              <span className="name">{v.display_name}</span>
              <span
                className={`state ${statusClass}`}
                style={
                  statusClass === "needs_you"
                    ? { color: "#9A6012", fontWeight: 600 }
                    : undefined
                }
              >
                {statusLabel}
              </span>
            </div>
          );
        })
      )}
    </aside>
  );
}
