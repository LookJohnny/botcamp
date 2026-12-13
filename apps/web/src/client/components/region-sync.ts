import type { RegionAction, RegionCode, RegionHome, RegionSyncResult } from "@botcamp/contracts";
import { ApiHttpError, regionApi } from "../api.js";

export class RegionSessionChanged extends Error {
  constructor() { super("账号或归属区已变化，请重新进入跨区协作。"); }
}

// Reuse the authenticated platform stream. A notification carries no data
// and can only request a fresh read in a currently mounted workspace.
const listeners = new Set<() => void>();
export function notifyRegionChange() {
  for (const listener of listeners) listener();
}

export function watchRegionChanges(read: () => void) {
  let timer: number | undefined;
  const notify = () => {
    if (timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      read();
    }, 250);
  };
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    window.clearTimeout(timer);
  };
}

/** Lives only in the mounted account's workspace. Never cache search results,
 * credentials or chat pages in browser storage. Null cursor means a legacy API. */
export interface RegionFeed {
  home: RegionHome;
  cursor: string | null;
}

export function mergeRegionSync(previous: RegionHome | undefined, data: RegionSyncResult): RegionHome {
  if (previous && (data.globalId !== previous.globalId || data.region !== previous.region)) {
    throw new RegionSessionChanged();
  }
  if (data.mode === "unchanged") {
    if (!previous) throw new RegionSessionChanged();
    return previous;
  }
  const { mode, projectIds, projects, cursor: _cursor, ...metadata } = data;
  const byId = new Map((mode === "delta" ? previous?.projects : [])?.map(project => [project.id, project]));
  for (const project of projects) byId.set(project.id, project);
  return {
    ...metadata,
    projects: projectIds.map(id => {
      const project = byId.get(id);
      if (!project) throw new RegionSessionChanged();
      return project;
    }),
  };
}

/** Negotiate on reads only. A POST with a lost response may already have
 * committed, so switching endpoints must never resubmit a command. */
export async function readRegionFeed(region: RegionCode, session: () => boolean, previous?: RegionFeed,
  action?: RegionAction): Promise<RegionFeed> {
  if (!session()) throw new RegionSessionChanged();
  let data: RegionSyncResult | undefined;
  if (previous?.cursor !== null) {
    try {
      data = await regionApi.sync(previous?.cursor, action);
    } catch (error) {
      if (action || !(error instanceof ApiHttpError && error.status === 404)) throw error;
      if (!session()) throw new RegionSessionChanged();
    }
  }
  const home = data ? mergeRegionSync(previous?.home, data) :
    action ? await regionApi.act(action) : await regionApi.home();
  if (!session() || home.region !== region || !home.globalId ||
      (previous && previous.home.globalId !== home.globalId)) throw new RegionSessionChanged();
  return {home, cursor: data?.cursor ?? null};
}

/** Keep delivery and active execution responsive. Idle, offline and legacy
 * clients gradually poll at most once every 30s until focus or a new command. */
export function regionPollDelay(idle: number, home?: RegionHome) {
  if (home?.projects.some(project => project.delivery === "pending" || project.work?.phase === "running")) return 4000;
  return Math.min(30_000, 4000 * 2 ** Math.min(idle, 3));
}
