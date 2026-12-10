import type {
  CampVillagerOverviewItem,
  VillagerSpecies,
  WorkspaceTask,
  WorkspaceTaskStatus,
} from "../types.js";

/*
 * Office model: pure, framework-free derivation of everything the living loft
 * studio shows. Every visible object maps to a real function:
 *   inbox     -> tasks drafted by the user, ready to drag onto desks
 *   desk      -> one connected assistant with role-tailored workstation & matching
 *   pneumatic -> desk-to-desk relay tube with real multi-assistant hand-off
 *   review    -> executive review desk with physical stamp approval / revision
 *   archive   -> studio portfolio bookshelf filling with real shipped deliverables
 */

// ─── Pipeline contract shared with App.tsx (real multi-assistant execution) ──

export type WorkZoneId =
  | "tea_patio"
  | "round_table"
  | "oak_library"
  | "easel_deck"
  | "craft_workshop";

export type StudioPipelineNodeStatus =
  | "pending"
  | "running"
  | "waiting_decision"
  | "completed";

export interface StudioPipelineNode {
  readonly stepIndex: number;
  readonly botHandle: string;
  readonly zone: WorkZoneId;
  readonly roleLabel: string;
  readonly status: StudioPipelineNodeStatus;
}

export interface StudioPipelineProgressUpdate {
  readonly activeStepIndex: number;
  readonly completedThroughIndex: number;
  readonly waitingDecision?: boolean;
  readonly statusText: string;
}

export interface StudioPipelineExecutionRequest {
  readonly goalText: string;
  readonly nodes: readonly StudioPipelineNode[];
  readonly blueprintId?: string | null;
  readonly preferCompareTwo?: boolean;
  readonly onStageProgress?: (update: StudioPipelineProgressUpdate) => void;
}

export interface StudioPipelineExecutionResult {
  readonly threadId: string;
  readonly task: WorkspaceTask | null;
}

/** Short room names kept for backend progress copy. */
export const STUDIO_ROOM_SHORT: Readonly<Record<string, string>> = {
  tea_patio: "收件台",
  round_table: "会议室",
  oak_library: "资料区",
  easel_deck: "工位",
  craft_workshop: "工位",
  campfire_lawn: "工作室",
};

// ─── Ambience & Role Archetype DNA (shared by 3D Loft + 2D Portraits) ──────

export type OfficeAmbience = "morning" | "dusk" | "night";

export type DeskArchetype =
  | "engineer"
  | "analyst"
  | "writer"
  | "auditor"
  | "coordinator"
  | "designer";

export type HairStyle = "crop" | "bob" | "parted" | "bun" | "wavy" | "slick";

export interface SpecialistVisualProfile {
  readonly archetype: DeskArchetype;
  readonly archetypeLabel: string;
  readonly garmentColor: string;
  readonly accentColor: string;
  readonly skinColor: string;
  readonly hairColor: string;
  readonly hairStyle: HairStyle;
  readonly backdropColor: string;
  readonly deskPropHint: string;
  readonly idleLines: readonly string[];
}

const ARCHETYPE_PROFILES: Readonly<Record<DeskArchetype, SpecialistVisualProfile>> = {
  engineer: {
    archetype: "engineer",
    archetypeLabel: "架构研发",
    garmentColor: "#33475B",
    accentColor: "#5AA9E6",
    skinColor: "#E8C9B0",
    hairColor: "#24272E",
    hairStyle: "parted",
    backdropColor: "#DCE6F0",
    deskPropHint: "双联代码屏",
    idleLines: ["刚理完接口依赖", "去咖啡角接杯美式", "随时可以切入代码"],
  },
  analyst: {
    archetype: "analyst",
    archetypeLabel: "数据评估",
    garmentColor: "#2F6668",
    accentColor: "#4ECDC4",
    skinColor: "#EED2BA",
    hairColor: "#342822",
    hairStyle: "bob",
    backdropColor: "#D8ECEB",
    deskPropHint: "对照数据台",
    idleLines: ["刚过完一组对比指标", "看板数据已经同步", "有评估表可以直接拖给我"],
  },
  writer: {
    archetype: "writer",
    archetypeLabel: "产品方案",
    garmentColor: "#A6533C",
    accentColor: "#F2A65A",
    skinColor: "#F0D5BE",
    hairColor: "#422C21",
    hairStyle: "bun",
    backdropColor: "#F2E2D8",
    deskPropHint: "文案绘图灯台",
    idleLines: ["在整理一页纸结构", "刚润色完一版卖点", "把需求拖过来我直接起草"],
  },
  auditor: {
    archetype: "auditor",
    archetypeLabel: "审校把关",
    garmentColor: "#3D3A46",
    accentColor: "#E07A5F",
    skinColor: "#E5C6AC",
    hairColor: "#2C2A30",
    hairStyle: "slick",
    backdropColor: "#E4E0EC",
    deskPropHint: "红线审校台",
    idleLines: ["复核清单已就位", "接在起草后面最稳妥", "帮团队守住交付红线"],
  },
  coordinator: {
    archetype: "coordinator",
    archetypeLabel: "排期运营",
    garmentColor: "#5C6F52",
    accentColor: "#E9B44C",
    skinColor: "#EDCFBA",
    hairColor: "#3B2D23",
    hairStyle: "wavy",
    backdropColor: "#E2EBD9",
    deskPropHint: "档期看板桌",
    idleLines: ["今天的排期还挺顺", "去墙面看板对下进度", "需要筛选和对接喊我"],
  },
  designer: {
    archetype: "designer",
    archetypeLabel: "体验设计",
    garmentColor: "#6B5B7B",
    accentColor: "#D4A373",
    skinColor: "#F1D8C3",
    hairColor: "#2D232A",
    hairStyle: "crop",
    backdropColor: "#E8E2F0",
    deskPropHint: "色卡灯箱桌",
    idleLines: ["在挑新的版式比例", "刚泡了杯手冲", "有界面或原型需求交给我"],
  },
};

const SPECIES_TO_ARCHETYPE: Readonly<Record<VillagerSpecies, DeskArchetype>> = {
  bear: "engineer",
  raccoon: "analyst",
  fox: "writer",
  bunny: "writer",
  owl: "auditor",
  penguin: "auditor",
  shiba: "coordinator",
  orange_cat: "coordinator",
  capybara: "analyst",
  deer: "designer",
};

const SKIN_VARIANTS = ["#F0D5BE", "#E8C7AB", "#DFBC9E", "#F2DAC6"] as const;
const HAIR_VARIANTS = ["#23252C", "#3D2B22", "#4E3829", "#2D2A36", "#5C4332"] as const;

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/** Deterministically resolves each assistant's role archetype and studio look. */
export function resolveSpecialistProfile(
  villager: Pick<CampVillagerOverviewItem, "handle" | "display_name" | "role_title" | "villager">,
): SpecialistVisualProfile {
  const text = `${villager.handle} ${villager.display_name} ${villager.role_title}`.toLowerCase();
  let archetype: DeskArchetype | null = null;
  if (/审计|风控|合规|把关|审校|audit|review|guard/.test(text)) {
    archetype = "auditor";
  } else if (/架构|研发|工程|开发|代码|architect|code|dev|eng/.test(text)) {
    archetype = "engineer";
  } else if (/数据|对比|评估|分析|调研|研究|data|eval|analyst|research/.test(text)) {
    archetype = "analyst";
  } else if (/方案|文案|内容|产品|写|doc|writer|copy|product/.test(text)) {
    archetype = "writer";
  } else if (/设计|体验|视觉|交互|design|ux|ui/.test(text)) {
    archetype = "designer";
  } else if (/招工|档期|初筛|引导|运营|对接|助理|schedule|screen|guide|ops/.test(text)) {
    archetype = "coordinator";
  }
  const resolved = archetype ?? SPECIES_TO_ARCHETYPE[villager.villager.species] ?? "coordinator";
  const base = ARCHETYPE_PROFILES[resolved];
  const seed = hashString(villager.handle.toLowerCase());
  const styles: readonly HairStyle[] = ["crop", "bob", "parted", "bun", "wavy", "slick"];
  const hairStyle =
    seed % 3 === 0 ? base.hairStyle : (styles[seed % styles.length] ?? base.hairStyle);
  const skinColor = SKIN_VARIANTS[seed % SKIN_VARIANTS.length] ?? base.skinColor;
  const hairColor = HAIR_VARIANTS[(seed >> 2) % HAIR_VARIANTS.length] ?? base.hairColor;
  return {
    ...base,
    hairStyle,
    skinColor,
    hairColor,
  };
}

// ─── Desk status ───────────────────────────────────────────────────────────

export type DeskStatus = "idle" | "working" | "needs_you";

export const MAX_DESKS = 8;

const WORKING_STATUSES: ReadonlySet<WorkspaceTaskStatus> = new Set([
  "queued",
  "running",
  "stop_requested",
]);

const REVIEW_STATUSES: ReadonlySet<WorkspaceTaskStatus> = new Set([
  "delivered",
  "waiting_approval",
  "verification_required",
]);

export function isWorkingTask(task: WorkspaceTask): boolean {
  return WORKING_STATUSES.has(task.status) && !task.needs_user_decision;
}

export function isReviewTask(task: WorkspaceTask): boolean {
  return REVIEW_STATUSES.has(task.status) || task.needs_user_decision;
}

export function isShippedTask(task: WorkspaceTask): boolean {
  return task.status === "accepted";
}

function hasViewerOwnershipOrAuthority(
  task: WorkspaceTask,
  viewerHandle: string,
): boolean {
  if (sameHandle(task.requested_by.handle, viewerHandle)) {
    return true;
  }
  if (
    task.authority_owner_handle &&
    sameHandle(task.authority_owner_handle, viewerHandle)
  ) {
    return true;
  }
  return false;
}

export function isViewerReviewTask(
  task: WorkspaceTask,
  viewerHandle?: string | null,
): boolean {
  if (!isReviewTask(task)) {
    return false;
  }
  const cleanViewer = viewerHandle?.trim() ?? "";
  if (cleanViewer.length === 0) {
    return true;
  }
  if (task.status === "waiting_approval") {
    const decisionOwner =
      task.authority_owner_handle && task.authority_owner_handle.trim().length > 0
        ? task.authority_owner_handle
        : task.requested_by.handle;
    return sameHandle(decisionOwner, cleanViewer);
  }
  return hasViewerOwnershipOrAuthority(task, cleanViewer);
}

export function isViewerShippedTask(
  task: WorkspaceTask,
  viewerHandle?: string | null,
): boolean {
  if (!isShippedTask(task)) {
    return false;
  }
  const cleanViewer = viewerHandle?.trim() ?? "";
  if (cleanViewer.length === 0) {
    return true;
  }
  return hasViewerOwnershipOrAuthority(task, cleanViewer);
}

export interface OfficeDesk {
  readonly handle: string;
  readonly displayName: string;
  readonly roleTitle: string;
  readonly villager: CampVillagerOverviewItem;
  readonly profile: SpecialistVisualProfile;
  readonly status: DeskStatus;
  readonly currentTask: WorkspaceTask | null;
  readonly reviewCount: number;
  readonly latestDeliverable: WorkspaceTask | null;
  readonly slot: number;
}

export interface OfficeMetrics {
  readonly inProgress: number;
  readonly needsYou: number;
  readonly shippedThisWeek: number;
  readonly shippedTotal: number;
  /** Share of shipped deliverables accepted without a revision round (0..1), null when nothing shipped. */
  readonly firstPassRate: number | null;
  /** Heuristic estimate of minutes saved across accepted deliverables (clearly labeled as an estimate in UI). */
  readonly estimatedMinutesSaved: number;
}

export interface OfficeState {
  readonly desks: readonly OfficeDesk[];
  readonly reviewQueue: readonly WorkspaceTask[];
  readonly archive: readonly WorkspaceTask[];
  readonly metrics: OfficeMetrics;
  readonly meetingRoomUnlocked: boolean;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function byUpdatedDesc(a: WorkspaceTask, b: WorkspaceTask): number {
  return b.updated_at.localeCompare(a.updated_at);
}

export function sameHandle(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Desk order: my assistants first, then highlighted, then by name. Capped at MAX_DESKS. */
export function orderDeskVillagers(
  villagers: readonly CampVillagerOverviewItem[],
): CampVillagerOverviewItem[] {
  return [...villagers]
    .sort((a, b) => {
      if (a.is_mine !== b.is_mine) return a.is_mine ? -1 : 1;
      if (a.is_highlighted !== b.is_highlighted) return a.is_highlighted ? -1 : 1;
      return a.display_name.localeCompare(b.display_name);
    })
    .slice(0, MAX_DESKS);
}

export function deriveOfficeState(
  villagers: readonly CampVillagerOverviewItem[],
  tasks: readonly WorkspaceTask[],
  nowMs: number = Date.now(),
  viewerHandle: string | null = null,
): OfficeState {
  const sorted = [...tasks].sort(byUpdatedDesc);
  const reviewQueue = sorted.filter((t) => isViewerReviewTask(t, viewerHandle));
  const archive = sorted.filter((t) => isViewerShippedTask(t, viewerHandle));

  const desks: OfficeDesk[] = orderDeskVillagers(villagers).map((v, slot) => {
    const mine = sorted.filter((t) => sameHandle(t.assigned_bot.handle, v.handle));
    const currentTask = mine.find(isWorkingTask) ?? null;
    const reviewCount = mine.filter((t) => isViewerReviewTask(t, viewerHandle)).length;
    const latestDeliverable = mine.find((t) => t.artifacts.length > 0) ?? null;
    // Live work wins the desk colour; the review backlog is still counted.
    const status: DeskStatus =
      currentTask ? "working" : reviewCount > 0 ? "needs_you" : "idle";
    return {
      handle: v.handle,
      displayName: v.display_name,
      roleTitle: v.role_title,
      villager: v,
      profile: resolveSpecialistProfile(v),
      status,
      currentTask,
      reviewCount,
      latestDeliverable,
      slot,
    };
  });

  const weekAgo = nowMs - WEEK_MS;
  const shippedThisWeek = archive.filter((t) => {
    const ts = Date.parse(t.updated_at);
    return Number.isFinite(ts) && ts >= weekAgo;
  }).length;
  const firstPass = archive.filter((t) => t.revision <= 1).length;
  const estimatedMinutesSaved = archive.reduce(
    (sum, t) => sum + ((t.variant_candidates?.length ?? 0) >= 2 ? 35 : t.artifacts.length > 0 ? 20 : 10),
    0,
  );

  return {
    desks,
    reviewQueue,
    archive,
    metrics: {
      inProgress: sorted.filter(isWorkingTask).length,
      needsYou: reviewQueue.length,
      shippedThisWeek,
      shippedTotal: archive.length,
      firstPassRate: archive.length > 0 ? firstPass / archive.length : null,
      estimatedMinutesSaved,
    },
    meetingRoomUnlocked: desks.length >= 2,
  };
}

// ─── Dispatch-style Task Matching & Relay Synergy ──────────────────────────

export interface TaskMatchResult {
  readonly score: number;
  readonly tier: "best" | "good" | "busy";
  readonly reason: string;
}

const ARCHETYPE_KEYWORDS: Readonly<Record<DeskArchetype, RegExp>> = {
  engineer: /代码|架构|接口|api|bug|修复|重构|性能|前端|后端|脚本|部署|技术|系统|测试/i,
  analyst: /数据|对比|评估|竞品|调研|指标|分析|报表|报价|roi|定价|痛点|资料|研究/i,
  writer: /方案|文案|介绍|一页纸|文章|总结|提纲|话术|邮件|公告|文档|策划|商业|草稿|起草/i,
  auditor: /审计|合规|红线|风险|风控|终审|复核|核查|法务|把关|漏洞|安全|质检/i,
  coordinator: /招工|招聘|初筛|档期|排期|排班|预约|对接|跟进|联络|流程|引导|活动/i,
  designer: /设计|界面|视觉|原型|交互|排版|风格|ui|ux|海报|画风|体验/i,
};

/** Computes how well a specialist matches a task draft (inspired by Dispatch). */
export function evaluateTaskMatch(taskText: string, desk: OfficeDesk): TaskMatchResult {
  const text = taskText.trim();
  const directHit = text.length > 0 && ARCHETYPE_KEYWORDS[desk.profile.archetype].test(text);
  const roleWords = `${desk.displayName} ${desk.roleTitle}`
    .split(/[\s·、,/]+/)
    .filter((w) => w.length >= 2);
  const nameHit =
    text.length > 0 && roleWords.some((w) => text.toLowerCase().includes(w.toLowerCase()));

  let score = 72;
  let reason = `${desk.profile.archetypeLabel}可胜任`;
  if (directHit && nameHit) {
    score = 98;
    reason = `核心对口 · ${desk.profile.archetypeLabel}`;
  } else if (directHit) {
    score = 93;
    reason = `专长匹配 · ${desk.profile.archetypeLabel}`;
  } else if (nameHit) {
    score = 90;
    reason = `指派匹配 · ${desk.profile.archetypeLabel}`;
  }

  if (desk.status === "idle") {
    score = Math.min(99, score + 3);
  } else if (desk.status === "working") {
    score = Math.max(54, score - 18);
    reason = `正在忙 · ${desk.profile.archetypeLabel}`;
  } else if (desk.status === "needs_you") {
    score = Math.max(62, score - 6);
  }

  const tier: TaskMatchResult["tier"] =
    desk.status === "working" ? "busy" : score >= 90 ? "best" : "good";
  return { score, tier, reason };
}

export interface RelaySynergy {
  readonly label: string;
  readonly detail: string;
  readonly accent: string;
  readonly bg: string;
}

/** Detects complementary multi-specialist workflow combos along a pneumatic relay chain. */
export function evaluateRelaySynergy(
  chain: readonly string[],
  desks: readonly OfficeDesk[],
): RelaySynergy | null {
  if (chain.length < 2) return null;
  const resolved = chain
    .map((h) => desks.find((d) => sameHandle(d.handle, h)))
    .filter((d): d is OfficeDesk => Boolean(d));
  if (resolved.length < 2) return null;
  const types = resolved.map((d) => d.profile.archetype);
  const distinct = new Set(types);

  if (resolved.length >= 3 && distinct.size >= 3) {
    return {
      label: "全链路产线协同",
      detail: `${String(resolved.length)} 位不同专长接力推进`,
      accent: "#7A4A0A",
      bg: "rgba(233, 180, 76, 0.22)",
    };
  }
  const pair = `${types[0] ?? ""}:${types[1] ?? ""}`;
  if (pair === "analyst:writer") {
    return {
      label: "数据驱动成稿",
      detail: "先评估痛点再起草落地文案",
      accent: "#1F5F5B",
      bg: "rgba(78, 205, 196, 0.2)",
    };
  }
  if (pair === "writer:auditor" || pair === "analyst:auditor") {
    return {
      label: "起草 + 红线终审",
      detail: "自动过合规与质量复核关",
      accent: "#9E3E2A",
      bg: "rgba(224, 122, 95, 0.16)",
    };
  }
  if (pair === "engineer:auditor") {
    return {
      label: "研发 + 独立审计",
      detail: "实现后自动做结构与风险把关",
      accent: "#2E5882",
      bg: "rgba(90, 169, 230, 0.18)",
    };
  }
  if (pair === "coordinator:analyst" || pair === "coordinator:writer") {
    return {
      label: "初筛转深度方案",
      detail: "收集线索后无缝交由专家深化",
      accent: "#296334",
      bg: "rgba(124, 196, 127, 0.2)",
    };
  }
  if (distinct.size >= 2) {
    return {
      label: "跨工种接力",
      detail: `${resolved[0]?.profile.archetypeLabel ?? ""} → ${resolved[1]?.profile.archetypeLabel ?? ""}`,
      accent: "#2E5882",
      bg: "rgba(143, 184, 222, 0.22)",
    };
  }
  return {
    label: "双人接力复核",
    detail: "前后交叉润色交付成果",
    accent: "#534378",
    bg: "rgba(181, 168, 213, 0.22)",
  };
}

/** Short real-context speech bubble copy for a desk in the living office. */
export function deriveDeskBubble(desk: OfficeDesk, tickIndex: number = 0): string {
  if (desk.status === "working") {
    const title = desk.currentTask?.title?.trim();
    if (title) return `推进中：${title.slice(0, 14)}${title.length > 14 ? "…" : ""}`;
    return "正在起草交付成果…";
  }
  if (desk.status === "needs_you") {
    return desk.reviewCount > 1
      ? `${String(desk.reviewCount)} 份成果等你盖章`
      : "成果已送审阅台，等你拍板";
  }
  const liveBubble = desk.villager.activity.bubble_text?.trim();
  if (liveBubble && liveBubble.length <= 22) return liveBubble;
  const lines = desk.profile.idleLines;
  return lines[Math.abs(tickIndex + desk.slot) % lines.length] ?? "随时可以接新任务";
}

// ─── Relays (desk -> desk pneumatic tube hand-offs) ────────────────────────

export interface RelayLink {
  readonly from: string;
  readonly to: string;
}

/** Adds A->B, replacing any previous outgoing link from A; rejects self-links and cycles. */
export function addRelayLink(
  links: readonly RelayLink[],
  from: string,
  to: string,
): RelayLink[] {
  if (sameHandle(from, to)) return [...links];
  const next = links.filter((l) => !sameHandle(l.from, from));
  next.push({ from, to });
  // Reject if this creates a cycle.
  const chain = resolveRelayChain(next, from);
  if (chain.length === 0 || new Set(chain.map((h) => h.toLowerCase())).size !== chain.length) {
    return [...links];
  }
  return next;
}

export function removeRelayLink(
  links: readonly RelayLink[],
  from: string,
): RelayLink[] {
  return links.filter((l) => !sameHandle(l.from, from));
}

/** Follows outgoing links from `start`. Returns [] if a cycle is detected. */
export function resolveRelayChain(
  links: readonly RelayLink[],
  start: string,
): string[] {
  const chain = [start];
  const seen = new Set([start.toLowerCase()]);
  let cur = start;
  for (let i = 0; i < MAX_DESKS; i += 1) {
    const out = links.find((l) => sameHandle(l.from, cur));
    if (!out) return chain;
    if (seen.has(out.to.toLowerCase())) return [];
    seen.add(out.to.toLowerCase());
    chain.push(out.to);
    cur = out.to;
  }
  return chain;
}

export function pruneRelayLinks(
  links: readonly RelayLink[],
  deskHandles: readonly string[],
): RelayLink[] {
  const present = new Set(deskHandles.map((h) => h.toLowerCase()));
  return links.filter(
    (l) => present.has(l.from.toLowerCase()) && present.has(l.to.toLowerCase()),
  );
}

export function buildPipelineNodes(
  chain: readonly string[],
  desks: readonly OfficeDesk[],
): StudioPipelineNode[] {
  return chain.map((handle, stepIndex) => {
    const desk = desks.find((d) => sameHandle(d.handle, handle));
    return {
      stepIndex,
      botHandle: handle,
      zone: stepIndex === 0 ? "oak_library" : "easel_deck",
      roleLabel: desk?.roleTitle || desk?.displayName || handle,
      status: stepIndex === 0 ? "running" : "pending",
    };
  });
}

// ─── Inbox drafts & session preferences ────────────────────────────────────

export interface InboxCard {
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
}

export interface SessionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const OFFICE_INBOX_KEY = "bc_office_inbox_v1";
export const OFFICE_RELAYS_KEY = "bc_office_relays_v1";
export const OFFICE_AMBIENCE_KEY = "bc_office_ambience_v1";
export const OFFICE_SOUND_KEY = "bc_office_sound_v1";

export function loadJsonList<T>(
  storage: SessionStorageLike | null,
  key: string,
  isItem: (v: unknown) => v is T,
): T[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isItem) : [];
  } catch {
    return [];
  }
}

export function saveJsonList(
  storage: SessionStorageLike | null,
  key: string,
  items: readonly unknown[],
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(items));
  } catch {
    // storage full or unavailable: keep in memory only
  }
}

export function isInboxCard(v: unknown): v is InboxCard {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    typeof o.text === "string" &&
    typeof o.createdAt === "string"
  );
}

export function isRelayLink(v: unknown): v is RelayLink {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.from === "string" && typeof o.to === "string";
}

export function createInboxCard(text: string, nowMs: number = Date.now()): InboxCard {
  return {
    id: `inbox_${nowMs.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    text: text.trim().slice(0, 240),
    createdAt: new Date(nowMs).toISOString(),
  };
}

/** Picks the best-matching idle desk (or falls back to the least-busy desk) for "auto assign". */
export function pickAutoAssignDesk(
  desks: readonly OfficeDesk[],
  taskText: string = "",
): OfficeDesk | null {
  if (desks.length === 0) return null;
  if (taskText.trim().length > 0) {
    return [...desks].sort((a, b) => {
      const ma = evaluateTaskMatch(taskText, a).score;
      const mb = evaluateTaskMatch(taskText, b).score;
      return mb - ma;
    })[0] ?? null;
  }
  return (
    desks.find((d) => d.status === "idle") ??
    desks.find((d) => d.status === "needs_you") ??
    desks[0] ??
    null
  );
}

/** Two least-busy desks for the meeting room "compare two versions" mode. */
export function pickCompareDesks(desks: readonly OfficeDesk[]): OfficeDesk[] {
  const rank: Record<DeskStatus, number> = { idle: 0, needs_you: 1, working: 2 };
  return [...desks].sort((a, b) => rank[a.status] - rank[b.status]).slice(0, 2);
}

export function formatPercent(rate: number | null): string {
  return rate === null ? "—" : `${String(Math.round(rate * 100))}%`;
}
