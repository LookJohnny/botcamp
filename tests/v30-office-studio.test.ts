import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import type {
  CampVillagerOverviewItem,
  WorkspaceTask,
} from "../apps/web/src/client/types.js";
import {
  MAX_DESKS,
  addRelayLink,
  buildPipelineNodes,
  createInboxCard,
  deriveDeskBubble,
  deriveOfficeState,
  evaluateRelaySynergy,
  evaluateTaskMatch,
  isInboxCard,
  isRelayLink,
  loadJsonList,
  pickAutoAssignDesk,
  pickCompareDesks,
  pruneRelayLinks,
  removeRelayLink,
  resolveRelayChain,
  saveJsonList,
} from "../apps/web/src/client/office/office-model.js";
import {
  computeOfficeLayout,
  createOfficeWorld,
} from "../apps/web/src/client/office/office-scene.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const repoRoot = process.cwd();
const clientRoot = path.join(repoRoot, "apps/web/src/client");

function villager(handle: string, extra: Partial<CampVillagerOverviewItem> = {}): CampVillagerOverviewItem {
  return {
    actor_id: `act_${handle}`,
    handle,
    display_name: handle.toUpperCase(),
    role_title: "助手",
    bio: "",
    avatar_emoji: "",
    avatar_hue: 0,
    owner_handle: "alice",
    is_mine: true,
    is_highlighted: false,
    bot_template_id: null,
    villager: {
      species: "raccoon",
      species_label_zh: "",
      hat: "none",
      outfit: "hoodie",
      prop: "laptop",
      primary_color: "#222222",
      outfit_color: "#3F73B5",
      personality_zh: "",
      catchphrase: "",
      custom_prompt: "",
    },
    activity: {
      zone: "campfire_lawn",
      zone_label_zh: "",
      activity_kind: "idle",
      bubble_text: "",
      partner_bot_handle: null,
      active_thread_id: null,
      updated_at: "2026-12-07T00:00:00.000Z",
    },
    mastery: {} as CampVillagerOverviewItem["mastery"],
    pending_escalation: null,
    ...extra,
  };
}

function task(
  id: string,
  bot: string,
  status: WorkspaceTask["status"],
  extra: Partial<WorkspaceTask> = {},
): WorkspaceTask {
  return {
    task_id: id,
    thread_id: null,
    title: `任务 ${id}`,
    status,
    revision: 1,
    needs_user_decision: false,
    artifacts: [],
    updated_at: "2026-12-07T08:00:00.000Z",
    assigned_bot: { handle: bot, display_name: bot } as WorkspaceTask["assigned_bot"],
    ...extra,
  } as WorkspaceTask;
}

describe("BotCamp v3.0 Office Studio: one indoor office where space equals the workflow", () => {
  const activeGateways: BotCampApiGateway[] = [];
  afterEach(() => {
    while (activeGateways.length > 0) activeGateways.pop()?.close();
  });

  it("1) replaces the outdoor 3D studio with the office modules, cleanly", () => {
    expect(fs.existsSync(path.join(clientRoot, "game"))).toBe(false);
    expect(fs.existsSync(path.join(clientRoot, "components/CampIslandStage.tsx"))).toBe(false);

    const files = [
      "office/office-model.ts",
      "office/office-scene.ts",
      "office/office-renderer.ts",
      "office/office-textures.ts",
      "office/office-audio.ts",
      "components/OfficeStage.tsx",
      "components/CampMiniPiP.tsx",
      "components/VillagerSprite.tsx",
    ].map((f) => path.join(clientRoot, f));
    const protocol = new RegExp(["ht", "tps?://"].join(""), "i");
    const storage = ["local", "Storage"].join("");
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/from\s+["']node:/);
      expect(src, f).not.toContain("packages-optional");
      expect(src, f).not.toMatch(protocol);
      expect(src, f).not.toContain(storage);
    }

    const scene = fs.readFileSync(path.join(clientRoot, "office/office-scene.ts"), "utf8");
    expect(scene).toContain("OrthographicCamera");
    expect(scene).not.toContain("PointLight");
    expect(scene).not.toContain("shadowMap");
    const renderer = fs.readFileSync(path.join(clientRoot, "office/office-renderer.ts"), "utf8");
    expect(renderer).toContain('powerPreference: "low-power"');
    expect(renderer).toContain("document.hidden");
    expect(renderer).not.toContain("shadowMap");

    const app = fs.readFileSync(path.join(clientRoot, "App.tsx"), "utf8");
    expect(app).not.toContain("<OfficeStage");
    expect(app).not.toContain("CampIslandStage");

    const rail = fs.readFileSync(path.join(clientRoot, "components/GlobalRail.tsx"), "utf8");
    expect(rail).toContain('data-testid="rail-plaza"');
    expect(rail).not.toContain('data-testid="rail-camp"');
    expect(rail).not.toContain("<span>工作室</span>");

    const stage = fs.readFileSync(path.join(clientRoot, "components/OfficeStage.tsx"), "utf8");
    for (const anchor of [
      "office-stage",
      "office-metrics",
      "office-new-task-btn",
      "office-canvas",
      "office-inbox",
      "office-desk-popover",
      "office-review-panel",
      "office-accept-btn",
    ]) {
      expect(stage).toContain(`data-testid="${anchor}"`);
    }
    expect(stage).toContain("ArtifactAnnotatableViewer");
    for (const removed of ["声望", "Tier", "礼盒", "漏斗", "晨报"]) {
      expect(stage).not.toContain(removed);
    }
  });

  it("2) derives desk status, review queue, archive and honest metrics from real tasks", () => {
    const villagers = [villager("doc_helper"), villager("data_helper"), villager("other", { is_mine: false })];
    const now = Date.parse("2026-12-07T12:00:00.000Z");
    const tasks = [
      task("t1", "doc_helper", "running"),
      task("t2", "data_helper", "delivered", { artifacts: [{ filename: "a.md" } as WorkspaceTask["artifacts"][number]] }),
      task("t3", "data_helper", "accepted", { revision: 1, updated_at: "2026-12-06T12:00:00.000Z" }),
      task("t4", "doc_helper", "accepted", { revision: 3, updated_at: "2026-11-01T12:00:00.000Z" }),
    ];
    const s = deriveOfficeState(villagers, tasks, now);
    expect(s.desks.map((d) => d.handle)).toEqual(["DATA_HELPER", "DOC_HELPER", "OTHER"].map((n) => n.toLowerCase()));
    const byHandle = new Map(s.desks.map((d) => [d.handle, d]));
    expect(byHandle.get("doc_helper")?.status).toBe("working");
    expect(byHandle.get("data_helper")?.status).toBe("needs_you");
    expect(byHandle.get("other")?.status).toBe("idle");
    expect(s.reviewQueue.map((t) => t.task_id)).toEqual(["t2"]);
    expect(s.archive).toHaveLength(2);
    expect(s.metrics).toEqual({
      inProgress: 1,
      needsYou: 1,
      shippedThisWeek: 1,
      shippedTotal: 2,
      firstPassRate: 0.5,
      estimatedMinutesSaved: 20,
    });
    expect(s.meetingRoomUnlocked).toBe(true);
    expect(deriveOfficeState([villager("solo")], []).meetingRoomUnlocked).toBe(false);

    const many = Array.from({ length: 12 }, (_, i) => villager(`b${String(i)}`));
    expect(deriveOfficeState(many, []).desks).toHaveLength(MAX_DESKS);

    expect(pickAutoAssignDesk(s.desks)?.handle).toBe("other");
    expect(pickCompareDesks(s.desks).map((d) => d.handle)).toEqual(["other", "data_helper"]);
  });

  it("3) relays chain desks without cycles and become real pipeline nodes", () => {
    let links = addRelayLink([], "a", "b");
    links = addRelayLink(links, "b", "c");
    expect(resolveRelayChain(links, "a")).toEqual(["a", "b", "c"]);
    // cycle rejected
    expect(addRelayLink(links, "c", "a")).toEqual(links);
    // self link rejected, replacing outgoing link allowed
    expect(addRelayLink(links, "a", "a")).toEqual(links);
    expect(resolveRelayChain(addRelayLink(links, "a", "c"), "a")).toEqual(["a", "c"]);
    expect(removeRelayLink(links, "a")).toEqual([{ from: "b", to: "c" }]);
    expect(pruneRelayLinks(links, ["a", "b"])).toEqual([{ from: "a", to: "b" }]);

    const s = deriveOfficeState([villager("a"), villager("b")], []);
    const nodes = buildPipelineNodes(["a", "b"], s.desks);
    expect(nodes.map((n) => [n.stepIndex, n.botHandle, n.status])).toEqual([
      [0, "a", "running"],
      [1, "b", "pending"],
    ]);

    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const card = createInboxCard("  写一页产品介绍  ");
    expect(card.text).toBe("写一页产品介绍");
    saveJsonList(store, "inbox", [card, { bogus: true }]);
    expect(loadJsonList(store, "inbox", isInboxCard)).toEqual([card]);
    saveJsonList(store, "relays", links);
    expect(loadJsonList(store, "relays", isRelayLink)).toEqual(links);
  });

  it("4) builds the office world headlessly: desks grow with the team, picking, couriers, render-on-demand", () => {
    expect(computeOfficeLayout(3).desks).toHaveLength(3);
    expect(computeOfficeLayout(6).desks).toHaveLength(6);

    const world = createOfficeWorld();
    world.fit(1280, 748);
    world.setDesks([
      { handle: "a", status: "idle" },
      { handle: "b", status: "idle" },
    ]);
    world.setMeetingRoomVisible(true);
    world.setCounts({ inbox: 2, review: 0 });
    world.setRelays([{ from: "a", to: "b" }]);

    let pointLights = 0;
    world.scene.traverse((o) => {
      if (o instanceof THREE.PointLight) pointLights += 1;
    });
    expect(pointLights).toBe(0);

    // Nothing moves -> no animation frames needed.
    expect(world.isAnimating()).toBe(false);

    const anchors = world.anchors(1280, 748);
    for (const key of ["inbox", "review", "archive", "meeting", "desk:a", "desk:b"]) {
      const a = anchors.get(key);
      expect(a, key).toBeDefined();
      if (!a) continue;
      expect(a.x).toBeGreaterThan(0);
      expect(a.x).toBeLessThan(1280);
      expect(a.y).toBeGreaterThan(0);
      expect(a.y).toBeLessThan(748);
    }

    const foot = anchors.get("deskfoot:a");
    const top = anchors.get("desk:a");
    if (!foot || !top) throw new Error("missing desk anchors");
    const mx = (foot.x + top.x) / 2;
    const my = (foot.y + top.y) / 2;
    expect(world.pick((mx / 1280) * 2 - 1, -(my / 748) * 2 + 1)).toEqual({ kind: "desk", handle: "a" });
    expect(world.pick(-0.99, 0.99)).toBeNull();

    world.setDesks([
      { handle: "a", status: "working" },
      { handle: "b", status: "idle" },
    ]);
    expect(world.isAnimating()).toBe(true);
    world.setDesks([
      { handle: "a", status: "idle" },
      { handle: "b", status: "idle" },
    ]);
    world.sendCourier("desk:a", "review");
    expect(world.isAnimating()).toBe(true);
    let t = 0;
    for (let i = 0; i < 400 && world.tick(0.05, t); i += 1) t += 0.05;
    expect(world.isAnimating()).toBe(false);

    world.setMeetingRoomVisible(false);
    const m = world.anchors(1280, 748).get("meeting");
    if (m) expect(world.pick((m.x / 1280) * 2 - 1, -(m.y / 748) * 2 + 1)?.kind).not.toBe("meeting");

    expect(() => world.dispose()).not.toThrow();
  });

  it("5) relay hand-off executes for real: pipeline -> deliverable -> revise -> accept", async () => {
    const gw = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gw);
    const login = await gw.dispatch({ method: "POST", path: "/v1/platform/auth/login", body: { handle: "alice" } });
    expect(login.status).toBe(200);
    const headers = { authorization: `Bearer ${(login.body as { session_token: string }).session_token}` };

    const threadRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers,
      body: { thread_kind: "group", title: "接力：资料 → 方案", member_handles: ["data_helper", "doc_helper"] },
    });
    expect([200, 201]).toContain(threadRes.status);
    const threadId = (threadRes.body as { thread: { thread_id: string } }).thread.thread_id;

    const send = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadId}/messages`,
      headers,
      body: { body: "整理客户常见异议并写标准回复", collab_execution_mode: "split_roles" },
    });
    expect(send.status).toBe(201);
    await gw.botOrchestrator.waitForIdle();

    const list = await gw.dispatch({ method: "GET", path: `/v1/platform/im/threads/${threadId}/messages`, headers });
    const created = (list.body as { tasks: readonly WorkspaceTask[] }).tasks[0];
    if (!created) throw new Error("expected a real task");
    expect(created.artifacts.length).toBeGreaterThanOrEqual(1);
    const art = created.artifacts[0];
    if (!art) throw new Error("expected artifact");

    const revise = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${created.task_id}/revise`,
      headers,
      body: {
        annotations: [
          { artifact_filename: art.filename, anchor_kind: "text_quote", excerpt: art.content.split("\n")[0] ?? created.title, instruction: "补充响应时效" },
        ],
        feedback: "补充响应时效",
      },
    });
    expect(revise.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();

    const accept = await gw.dispatch({ method: "POST", path: `/v1/platform/workspace/tasks/${created.task_id}/accept`, headers, body: {} });
    expect(accept.status).toBe(200);
    const accepted = (accept.body as { task: WorkspaceTask }).task;
    expect(accepted.status).toBe("accepted");
    expect(accepted.revision).toBe(2);

    const state = deriveOfficeState([villager("data_helper"), villager("doc_helper")], [accepted]);
    expect(state.archive.map((t) => t.task_id)).toEqual([created.task_id]);
    expect(state.metrics.firstPassRate).toBe(0);
  });

  it("6) v3.5 living loft: Dispatch matching, synergy combos, pneumatic capsules, camera focus and ambience", () => {
    const analyst = villager("data_helper", {
      display_name: "小数·对比评估助手",
      role_title: "数据评估",
      villager: { ...villager("data_helper").villager, species: "raccoon" },
    });
    const writer = villager("doc_helper", {
      display_name: "小文·产品方案助手",
      role_title: "产品方案",
      villager: { ...villager("doc_helper").villager, species: "fox" },
    });
    const auditor = villager("audit_bot", {
      display_name: "Antigravity 审计官",
      role_title: "合规审计",
      villager: { ...villager("audit_bot").villager, species: "owl" },
    });

    const state = deriveOfficeState([analyst, writer, auditor], []);
    const byHandle = new Map(state.desks.map((d) => [d.handle, d]));
    const dAnalyst = byHandle.get("data_helper");
    const dWriter = byHandle.get("doc_helper");
    const dAuditor = byHandle.get("audit_bot");
    if (!dAnalyst || !dWriter || !dAuditor) throw new Error("missing desks");

    expect(dAnalyst.profile.archetype).toBe("analyst");
    expect(dWriter.profile.archetype).toBe("writer");
    expect(dAuditor.profile.archetype).toBe("auditor");

    // Dispatch-style task matching ranks the domain specialist highest
    const mAnalyst = evaluateTaskMatch("对比三家竞品定价数据并输出评估表", dAnalyst);
    const mWriter = evaluateTaskMatch("对比三家竞品定价数据并输出评估表", dWriter);
    expect(mAnalyst.tier).toBe("best");
    expect(mAnalyst.score).toBeGreaterThan(mWriter.score);
    expect(pickAutoAssignDesk(state.desks, "对比三家竞品定价数据并输出评估表")?.handle).toBe("data_helper");

    // Complementary relay synergy detection
    expect(evaluateRelaySynergy(["data_helper", "doc_helper"], state.desks)?.label).toBe("数据驱动成稿");
    expect(evaluateRelaySynergy(["doc_helper", "audit_bot"], state.desks)?.label).toBe("起草 + 红线终审");
    expect(evaluateRelaySynergy(["data_helper", "doc_helper", "audit_bot"], state.desks)?.label).toBe(
      "全链路产线协同",
    );
    expect(deriveDeskBubble(dAnalyst, 0).length).toBeGreaterThan(0);

    // 3D world: pneumatic tube capsule, camera focus zoom, ambience switch, bookshelf binders, living mode
    const world = createOfficeWorld({ initialAmbience: "dusk" });
    world.fit(1280, 748);
    world.setDesks([
      { handle: "data_helper", status: "idle" },
      { handle: "doc_helper", status: "idle" },
    ]);
    world.setCounts({ inbox: 1, review: 0, shipped: 6 });
    world.setRelays([{ from: "data_helper", to: "doc_helper" }]);
    world.sendPneumaticCapsule("data_helper", "doc_helper");
    expect(world.isAnimating()).toBe(true);
    let t = 0;
    for (let i = 0; i < 60 && world.tick(0.04, t); i += 1) t += 0.04;
    expect(world.isAnimating()).toBe(false);

    // Camera zoom focus and reset
    world.focusTarget("desk:data_helper");
    world.tick(0.1, 1);
    expect(world.camera.zoom).toBeGreaterThan(1.05);
    world.focusTarget(null);
    for (let i = 0; i < 40; i += 1) world.tick(0.08, 2 + i * 0.08);
    expect(world.camera.zoom).toBeCloseTo(1, 2);

    // Ambience switches cleanly without throwing
    world.setAmbience("morning");
    world.setAmbience("night");
    world.setAmbience("dusk");

    // Living ecology activates smoothly and cleans up on disable
    world.setLivingEnabled(true);
    expect(world.isAnimating()).toBe(true);
    for (let i = 0; i < 60; i += 1) world.tick(0.1, i * 0.1);
    world.setLivingEnabled(false);

    world.dispose();
  });

  it("7) GPU disposal regression: setDesks removal, roamers, couriers, and capsules leak zero geometries or materials", () => {
    const world = createOfficeWorld({ livingEnabled: false, initialAmbience: "dusk" });
    world.fit(1280, 748);

    const makeAppearance = (archetype: "engineer" | "analyst" | "writer" | "auditor") => ({
      archetype,
      garmentColor: "#33475B",
      accentColor: "#5AA9E6",
      skinColor: "#E8C9B0",
      hairColor: "#24272E",
      hairStyle: "parted" as const,
    });

    world.setDesks([
      { handle: "eng_a", status: "idle", appearance: makeAppearance("engineer") },
      { handle: "ana_b", status: "idle", appearance: makeAppearance("analyst") },
      { handle: "wri_c", status: "idle", appearance: makeAppearance("writer") },
      { handle: "aud_d", status: "idle", appearance: makeAppearance("auditor") },
    ]);

    const collectResources = () => {
      const geoms = new Set<THREE.BufferGeometry>();
      const mats = new Set<THREE.Material>();
      world.scene.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
          geoms.add(o.geometry);
          const list = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of list) mats.add(m);
        }
      });
      return { geoms, mats };
    };

    const disposedGeoms = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    const track = (geoms: Set<THREE.BufferGeometry>, mats: Set<THREE.Material>) => {
      for (const g of geoms) {
        if (!(g as unknown as { __tracked?: boolean }).__tracked) {
          (g as unknown as { __tracked?: boolean }).__tracked = true;
          const orig = g.dispose.bind(g);
          g.dispose = () => {
            disposedGeoms.add(g);
            orig();
          };
        }
      }
      for (const m of mats) {
        if (!(m as unknown as { __tracked?: boolean }).__tracked) {
          (m as unknown as { __tracked?: boolean }).__tracked = true;
          const orig = m.dispose.bind(m);
          m.dispose = () => {
            disposedMats.add(m);
            orig();
          };
        }
      }
    };

    const beforeRemove = collectResources();
    track(beforeRemove.geoms, beforeRemove.mats);

    // Removing writer + auditor desks (both have desk lampPools + bespoke mats + geometries)
    world.setDesks([
      { handle: "eng_a", status: "idle", appearance: makeAppearance("engineer") },
      { handle: "ana_b", status: "idle", appearance: makeAppearance("analyst") },
    ]);

    const afterRemove = collectResources();
    const removedGeoms = [...beforeRemove.geoms].filter((g) => !afterRemove.geoms.has(g));
    const removedMats = [...beforeRemove.mats].filter((m) => !afterRemove.mats.has(m));
    const removedUncachedBasicMats = removedMats.filter(
      (m) => m instanceof THREE.MeshBasicMaterial,
    );
    expect(removedGeoms.length).toBeGreaterThan(30);
    // 2 desks x (ringMat + bezelBarMat + screenGlowMat + screenMat + lampPool) = 10 bespoke basic mats
    expect(removedUncachedBasicMats.length).toBeGreaterThanOrEqual(10);
    for (const g of removedGeoms) {
      expect(disposedGeoms.has(g)).toBe(true);
    }
    for (const m of removedUncachedBasicMats) {
      expect(disposedMats.has(m)).toBe(true);
    }
    // Switching ambience after desk removal should stay clean (no orphaned lampMats)
    expect(() => world.setAmbience("night")).not.toThrow();

    // Roamer cycle: geometries disposed on recall, contact-shadow material cached across spawns
    world.setLivingEnabled(true);
    let t = 0;
    for (let i = 0; i < 40; i += 1) {
      world.tick(0.1, t);
      t += 0.1;
    }
    const duringRoam = collectResources();
    track(duringRoam.geoms, duringRoam.mats);
    const roamerGeoms = [...duringRoam.geoms].filter((g) => !afterRemove.geoms.has(g));
    expect(roamerGeoms.length).toBeGreaterThan(0);

    world.setLivingEnabled(false);
    for (const g of roamerGeoms) {
      expect(disposedGeoms.has(g)).toBe(true);
    }

    // Couriers + pneumatic capsules across 5 rounds: zero material growth, all geometries disposed
    world.setRelays([{ from: "eng_a", to: "ana_b" }]);
    const baselineAfterRelays = collectResources();
    track(baselineAfterRelays.geoms, baselineAfterRelays.mats);
    for (let round = 0; round < 5; round += 1) {
      world.sendCourier("desk:ENG_A", "review"); // also tests case-insensitive handle lookup
      world.sendPneumaticCapsule("ENG_A", "ANA_B");
      const mid = collectResources();
      track(mid.geoms, mid.mats);
      const transientGeoms = [...mid.geoms].filter((g) => !baselineAfterRelays.geoms.has(g));
      expect(transientGeoms.length).toBeGreaterThan(0);
      for (let step = 0; step < 200 && world.tick(0.05, t); step += 1) {
        t += 0.05;
      }
      for (const g of transientGeoms) {
        expect(disposedGeoms.has(g)).toBe(true);
      }
      if (round >= 1) {
        // After round 0 warms the shared contact-shadow & capsule materials, subsequent rounds allocate 0 new materials
        const postRound = collectResources();
        expect(postRound.mats.size).toBe(baselineAfterRelays.mats.size);
      }
    }

    // Full world disposal disposes every geometry and material ever allocated (including cached shared mats)
    const finalBeforeDispose = collectResources();
    track(finalBeforeDispose.geoms, finalBeforeDispose.mats);
    world.dispose();
    for (const g of new Set([...beforeRemove.geoms, ...finalBeforeDispose.geoms])) {
      expect(disposedGeoms.has(g)).toBe(true);
    }
    for (const m of new Set([...beforeRemove.mats, ...duringRoam.mats, ...finalBeforeDispose.mats])) {
      expect(disposedMats.has(m)).toBe(true);
    }
  });

  it("8) Wave 2 studio & shell regressions: WCAG synergy contrast, relay reload safety, dual-variant guard, lazy bundle, favicon", () => {
    const hexToRelLum = (hex: string): number => {
      const clean = hex.replace("#", "");
      const [r, g, b] = [0, 2, 4]
        .map((i) => Number.parseInt(clean.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const contrast = (fg: string, bg: string): number => {
      const l1 = Math.max(hexToRelLum(fg), hexToRelLum(bg));
      const l2 = Math.min(hexToRelLum(fg), hexToRelLum(bg));
      return (l1 + 0.05) / (l2 + 0.05);
    };

    const team = [
      villager("eng", { role_title: "架构研发" }),
      villager("ana", { role_title: "数据评估" }),
      villager("wri", { role_title: "产品方案" }),
      villager("aud", { role_title: "合规审计" }),
      villager("ops", { role_title: "运营对接" }),
      villager("eng2", { role_title: "架构研发" }),
    ];
    const office = deriveOfficeState(team, []);
    const combos: readonly (readonly string[])[] = [
      ["ana", "wri", "aud"],
      ["ana", "wri"],
      ["wri", "aud"],
      ["eng", "aud"],
      ["ops", "ana"],
      ["eng", "wri"],
      ["eng", "eng2"],
    ];
    for (const chain of combos) {
      const syn = evaluateRelaySynergy(chain, office.desks);
      expect(syn, chain.join("->")).not.toBeNull();
      if (!syn) continue;
      // Must pass WCAG AA (>= 4.5:1) against warm cream popover surface (#FAF6EE)
      expect(contrast(syn.accent, "#FAF6EE"), syn.label).toBeGreaterThanOrEqual(4.5);
    }

    const stageSrc = fs.readFileSync(path.join(clientRoot, "components/OfficeStage.tsx"), "utf8");
    expect(stageSrc).toContain("if (loading || office.desks.length === 0) return;");
    expect(stageSrc).toContain("inFlightTaskRef");
    expect(stageSrc).toContain('setPanel({ kind: "none" })');
    expect(stageSrc).not.toContain("panelList.slice(0, 14)");
    expect(stageSrc).toContain("p.w <= 0 || p.h <= 0");
    // Dual-variant stamp must NOT fall through to onAcceptTask after onSelectTaskVariant
    expect(stageSrc).toMatch(/if\s*\(chosenVariant\)\s*\{[\s\S]*?onSelectTaskVariant[\s\S]*?\}\s*else\s+if/);

    const audioSrc = fs.readFileSync(path.join(clientRoot, "office/office-audio.ts"), "utf8");
    expect(audioSrc).toContain("ctx.suspend()");

    const rendererSrc = fs.readFileSync(path.join(clientRoot, "office/office-renderer.ts"), "utf8");
    expect(rendererSrc).toContain("webglcontextlost");
    expect(rendererSrc).toContain("webglcontextrestored");
    expect(rendererSrc).toContain("forceContextLoss");

    const texturesSrc = fs.readFileSync(path.join(clientRoot, "office/office-textures.ts"), "utf8");
    expect(texturesSrc).toContain("cachedCanvasBank");

    const spriteSrc = fs.readFileSync(path.join(clientRoot, "components/VillagerSprite.tsx"), "utf8");
    expect(spriteSrc).toContain("SpecialistVisualProfile");
    expect(spriteSrc).toContain("resolveSpecialistProfile");

    const pipSrc = fs.readFileSync(path.join(clientRoot, "components/CampMiniPiP.tsx"), "utf8");
    expect(pipSrc).toContain("deriveOfficeState");
    expect(pipSrc).toContain("StudioTasksContext");

    const appSrc = fs.readFileSync(path.join(clientRoot, "App.tsx"), "utf8");
    expect(appSrc).not.toContain("const OfficeStage = lazy(");
    expect(appSrc).not.toContain("StudioTasksContext.Provider");
    expect(appSrc).not.toContain("隐藏营地");
    expect(appSrc).not.toContain("工坊星火");

    const indexHtml = fs.readFileSync(path.join(repoRoot, "apps/web/index.html"), "utf8");
    expect(indexHtml).toContain('rel="icon"');
    expect(indexHtml).toContain("data:image/svg+xml");
    expect(indexHtml).not.toMatch(/https?:\/\//i);
    expect(indexHtml).toContain('name="application-name" content="BotCamp"');
    expect(indexHtml).toContain('name="theme-color"');
    expect(indexHtml).toContain('name="description"');
  });
});
