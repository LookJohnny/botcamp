import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionInspection } from "../packages/agent-adapter/src/index.js";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";
import {
  LocalBotJobWorker,
  connectorIdForRuntimeFamily,
  mergeRuntimeInspectionsWithConfirmedAuth,
  promoteRuntimeInspectionAvailable,
} from "../apps/runner/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("BotCamp v0.8 Step P4 (TASK-V08-STEP4): Live Browser Visual Polish & Runner Auth Refresh", () => {
  it("verifies pure Q&A inline task card gating, nowrap CSS guards, compact IM header buttons, and comment_id deduplication", () => {
    const imStageRaw = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "web", "src", "client", "components", "ImStage.tsx"),
      "utf8",
    );
    expect(imStageRaw).toContain("shouldRenderInlineTaskCard");
    expect(imStageRaw).toContain("task.artifacts.length > 0");
    expect(imStageRaw).toContain("<span>邀请</span>");
    expect(imStageRaw).toContain("<span>对接中心</span>");
    expect(imStageRaw).not.toContain("<span>工作台产物</span>");

    const stylesRaw = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "web", "src", "client", "styles.css"),
      "utf8",
    );
    expect(stylesRaw).toMatch(/\.bc-btn\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/s);
    expect(stylesRaw).toMatch(/\.bc-task-status-badge\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/s);
    expect(stylesRaw).toMatch(/\.bc-badge,\s*\.bc-pill\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/s);
    expect(stylesRaw).toMatch(/\.bc-stage-actions\s*\{[^}]*flex-shrink:\s*0;/s);

    const appRaw = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "web", "src", "client", "App.tsx"),
      "utf8",
    );
    expect(appRaw).toContain("seenCommentIdsRef");
    expect(appRaw).toContain("recordIncomingComment");
    expect(appRaw).toContain("const isNewComment = !bucket.has(comment.comment_id)");

    const runnerCliRaw = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "runner", "src", "cli.ts"),
      "utf8",
    );
    expect(runnerCliRaw).toContain('probeLocalRuntimes("account")');
    expect(runnerCliRaw).toContain("onRuntimeTurnSucceeded");
    expect(runnerCliRaw).toContain("mergeRuntimeInspectionsWithConfirmedAuth");
  });

  it("promotes and preserves Runner runtime availability across live turns and subsequent local heartbeats while staying honest if uninstalled", () => {
    const initialLocalProbe: readonly ConnectionInspection[] = [
      {
        connector_id: "oar-codex-local",
        state: "disconnected",
        runtime_installed: false,
        authenticated: false,
        model_ready: false,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控工作区副本隔离",
        adapter_version: "0.2.0",
        runtime_version: "unknown",
        observed_at: "2026-12-05T04:00:00.000Z",
      },
      {
        connector_id: "oar-antigravity-local",
        state: "needs_login",
        runtime_installed: true,
        authenticated: false,
        model_ready: false,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控工作区副本隔离",
        adapter_version: "0.2.0",
        runtime_version: "1.5.21",
        observed_at: "2026-12-05T04:00:00.000Z",
      },
    ];

    const confirmed = new Set<string>();
    const afterLiveTurn = promoteRuntimeInspectionAvailable(
      initialLocalProbe,
      "antigravity",
      "2026-12-05T04:01:00.000Z",
    );
    confirmed.add(connectorIdForRuntimeFamily("antigravity"));

    const agyAfterTurn = afterLiveTurn.find(
      (item) => item.connector_id === "oar-antigravity-local",
    );
    expect(agyAfterTurn?.state).toBe("available");
    expect(agyAfterTurn?.authenticated).toBe(true);
    expect(agyAfterTurn?.model_ready).toBe(true);
    expect(agyAfterTurn?.runtime_version).toBe("1.5.21");

    // Subsequent lightweight local probe returns needs_login -> merged result stays available
    const afterNextLocalHeartbeat = mergeRuntimeInspectionsWithConfirmedAuth(
      initialLocalProbe,
      confirmed,
    );
    const agyPreserved = afterNextLocalHeartbeat.find(
      (item) => item.connector_id === "oar-antigravity-local",
    );
    expect(agyPreserved?.state).toBe("available");
    expect(agyPreserved?.authenticated).toBe(true);
    expect(agyPreserved?.model_ready).toBe(true);

    // If the CLI is actually uninstalled locally, confirmation is dropped honestly
    const agyBase = initialLocalProbe[1];
    expect(agyBase).toBeDefined();
    if (!agyBase) {
      throw new Error("Expected antigravity inspection fixture");
    }
    const afterUninstall = mergeRuntimeInspectionsWithConfirmedAuth(
      [
        {
          ...agyBase,
          state: "disconnected",
          runtime_installed: false,
        },
      ],
      confirmed,
    );
    expect(afterUninstall[0]?.state).toBe("disconnected");
    expect(confirmed.has("oar-antigravity-local")).toBe(false);
  });

  it("invokes LocalBotJobWorker onRuntimeTurnSucceeded when a local OAR turn completes", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-p4-worker-"));
    tempDirs.push(tmpBase);

    const succeededFamilies: string[] = [];
    let claimedOnce = false;
    const fakeFetch: typeof fetch = (async (input: string | URL | Request) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.endsWith("/v1/runner/jobs/claim")) {
        if (!claimedOnce) {
          claimedOnce = true;
          return new Response(
            JSON.stringify({
              job: {
                job_id: "job_p4_smoke_01",
                task_id: null,
                thread_id: "th_p4",
                bot_message_id: "msg_p4",
                target_comment_post_id: null,
                parent_comment_id: null,
                bot_handle: "agy_coder",
                oar_runtime_family: "antigravity",
                permission_profile: "read_only_probe",
                prompt: "Say hello",
                source_project_dir: null,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ job: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const worker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: "bcc_test_p4",
      workspacesBaseDir: tmpBase,
      fetchImpl: fakeFetch,
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          model: "antigravity-p4-test",
          onTurn() {
            return "Hello from verified local Antigravity runtime!";
          },
        }),
      },
      onRuntimeTurnSucceeded: (family) => {
        succeededFamilies.push(family);
      },
    });

    const outcome = await worker.pollOnce();
    expect(outcome.claimed).toBe(true);
    expect(outcome.status).toBe("completed");
    expect(succeededFamilies).toEqual(["antigravity"]);
  });
});
