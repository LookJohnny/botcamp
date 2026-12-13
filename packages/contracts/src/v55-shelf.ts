import type { V55Mode, V55Opportunity, V55Term } from "./v55-discovery.js";
import type { V55Project } from "./v55.js";

/** Local inputs deliberately have no publish flag, recipient or execution permissions. */
export interface LocalGoal {
  id: string;
  circleId?: string;
  original: string;
  goal: string;
  offers: string;
  needs: string;
  modes: V55Mode[];
  term: V55Term;
  alias: string;
  availability: string;
  proof: string;
}

export interface CollaborationMemo {
  projectId: string;
  title: string;
  stage: "接洽过" | "一起做过" | "共同交付过";
  version: number;
  when: string;
  contributions: string[];
}

export interface PartnerNote {
  peerKey: string;
  alias: string;
  reason: string;
  muted: boolean;
  since: number;
  /** Resuming reminders must not move the cutoff for project history. */
  remindersSince?: number;
  seen: string[];
  projects: CollaborationMemo[];
}

export interface PrivateShelf {
  enabled: boolean;
  since: number;
  notes: PartnerNote[];
  /** Opaque, alias-scoped suppression keys only. No names, notes or invitation drafts. */
  forgotten: string[];
  goals: LocalGoal[];
  bookmarks: string[];
}

export function emptyShelf(): PrivateShelf {
  return { enabled: false, since: 0, notes: [], forgotten: [], goals: [], bookmarks: [] };
}

export type ShelfChange =
  | { kind: "goal"; goal: LocalGoal; replaceId?: string }
  | { kind: "deleteGoal"; id: string; circleId?: string }
  | { kind: "bookmark"; id: string }
  | { kind: "enable"; value: boolean }
  | { kind: "note"; peerKey: string; alias: string; reason: string; restore: boolean }
  | { kind: "forget"; peerKey: string }
  | { kind: "mute"; peerKey: string; value: boolean }
  | { kind: "seen"; peerKey: string; opportunityId: string }
  | { kind: "history"; projects: readonly V55Project[] };

export function changeShelf(s: PrivateShelf, action: ShelfChange, now = Date.now()): PrivateShelf {
  const freshNote = (peerKey: string, alias: string, since: number): PartnerNote => ({
    peerKey, alias, reason: "", muted: false, since, seen: [], projects: [],
  });
  switch (action.kind) {
    case "goal": {
      const { circleId, id } = action.goal;
      if (circleId !== undefined && (typeof circleId !== "string" || !circleId.trim() || circleId.length > 120)) {
        throw new Error("圈子标识无效。");
      }
      return { ...s, goals: [action.goal, ...s.goals.filter(g =>
        g.circleId !== circleId || (g.id !== id && g.id !== action.replaceId))] };
    }
    case "deleteGoal":
      return { ...s, goals: s.goals.filter(g => g.id !== action.id || g.circleId !== action.circleId) };
    case "bookmark":
      return { ...s, bookmarks: s.bookmarks.includes(action.id)
        ? s.bookmarks.filter((id) => id !== action.id) : [...s.bookmarks, action.id] };
    case "enable":
      return s.enabled === action.value ? s : { ...s, enabled: action.value, since: now };
    case "forget":
      return {
        ...s, notes: s.notes.filter((p) => p.peerKey !== action.peerKey),
        forgotten: [...new Set([...s.forgotten, action.peerKey])],
      };
    case "note": {
      if (!s.enabled || (s.forgotten.includes(action.peerKey) && !action.restore)) return s;
      const current = s.notes.find((p) => p.peerKey === action.peerKey)
        ?? freshNote(action.peerKey, action.alias, now);
      return {
        ...s,
        notes: [{ ...current, reason: action.reason.trim() },
          ...s.notes.filter((p) => p.peerKey !== action.peerKey)],
        forgotten: s.forgotten.filter((key) => key !== action.peerKey),
      };
    }
    case "mute": {
      const current = s.notes.find((p) => p.peerKey === action.peerKey);
      if (!current || current.muted === action.value) return s;
      const next = action.value ? { ...current, muted: true } : { ...current, muted: false, remindersSince: now };
      return { ...s, notes: s.notes.map((p) => p === current ? next : p) };
    }
    case "seen":
      return { ...s, notes: s.notes.map((p) => p.peerKey === action.peerKey
        ? { ...p, seen: [...new Set([...p.seen, action.opportunityId])] } : p) };
    case "history": {
      if (!s.enabled) return s;
      const notes = new Map(s.notes.map((p) => [p.peerKey, p]));
      const changed = new Set<string>();
      for (const project of action.projects) {
        const { peerKey, peerName, phase, artifact, id } = project;
        const latestArtifact = artifact ?? project.previous[0];
        // A revision is stopped until the next proposal, but still has shared work.
        if (!peerKey || s.forgotten.includes(peerKey) || phase === "invited" || (phase === "stopped" && !latestArtifact)) continue;
        const existing = notes.get(peerKey);
        const when = phase === "delivered" ? project.deliveredAt ?? project.updatedAt : project.updatedAt;
        const time = Date.parse(when);
        if (!Number.isFinite(time) || time < Math.max(s.since, existing?.since ?? 0)) continue;
        const note = existing ?? freshNote(peerKey, peerName, s.since);
        const previous = note.projects.find((m) => m.projectId === id);
        if (previous && Date.parse(previous.when) >= time) continue;
        const memo: CollaborationMemo = {
          projectId: id, title: project.title, when, version: latestArtifact?.version ?? 0,
          stage: phase === "delivered" && artifact?.mineAccepted && artifact.peerAccepted
            ? "共同交付过" : latestArtifact ? "一起做过" : "接洽过",
          contributions: latestArtifact?.contributions.map((c) => c.from + " · " + c.hash.slice(0, 10)) ?? [],
        };
        notes.set(peerKey, { ...note, projects: [memo, ...note.projects.filter((m) => m.projectId !== id)] });
        changed.add(peerKey);
      }
      if (!changed.size) return s;
      // The reminder cites the most recent project, regardless of batch order.
      for (const key of changed) {
        notes.get(key)?.projects.sort((a, b) => Date.parse(b.when) - Date.parse(a.when));
      }
      return { ...s, notes: [...notes.values()] };
    }
  }
}

/** Recontact requires an opportunity in the current, permission-filtered response. */
export function findReminder(s: PrivateShelf, opportunities: readonly V55Opportunity[]) {
  if (!s.enabled) return null;
  for (const opportunity of opportunities) {
    if (opportunity.status !== "verified") continue;
    const note = s.notes.find((p) => p.peerKey === opportunity.peerKey);
    if (note && !note.muted && !s.forgotten.includes(note.peerKey)
      && Date.parse(opportunity.updatedAt) > Math.max(s.since, note.since, note.remindersSince ?? 0)
      && !note.seen.includes(opportunity.opportunityId)) return { note, opportunity };
  }
  return null;
}

export function shelfScope(server: string, actorId: string): string {
  return JSON.stringify([server.trim().replace(/\/+$/, ""), actorId]);
}
