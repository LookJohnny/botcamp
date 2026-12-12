import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  buildCliMemoryCallbackSummaryZh,
  normalizeCliDiscoveredIntent,
  parseBotcampMemoryMarkdown,
  serializeBotcampMemoryMarkdown,
} from "../packages/contracts/src/cli-memory.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { computeRunnerJobCompleteReceiptSha256 } from "../services/api/src/platform-store.js";
import { recoverDesktopMemoryPulse } from "../services/api/src/desktop-memory-recovery.js";

it.each(["workspace_file", "assistant_stdout"] as const)(
  "recovers a split desktop commit only once with the exact %s receipt",
  (channel) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-recover-"));
    const file = path.join(dir, "MEMORY.md");
    const gateway = new BotCampApiGateway({ autoSeedPlatform: true, platformDbPath: ":memory:" });
    try {
      const store = gateway.platformStore;
      const service = gateway.cliMemoryService;
      const db = store.getDatabaseHandle();
      const ownerActorId = "act_alice";
      const { overview } = service.bootstrap({ ownerActorId });
      const date = "2026-12-12T04:38:10.098Z";
      const intent = normalizeCliDiscoveredIntent({
        title: "整理本周的项目进展", status: "scheduled", linked_schedule_id: "old_schedule",
      });
      if (!intent) throw new Error("Expected a valid test intent");
      const content = serializeBotcampMemoryMarkdown({
        intents: [intent], updatedAt: date, sourceCliFamily: "antigravity", inspectedSources: ["codex"],
      });
      const assistantText = buildCliMemoryCallbackSummaryZh({
        family: "antigravity", pulseMode: "discover", channel, inspectedCount: 1,
        intents: parseBotcampMemoryMarkdown(content).intents, newCount: 0,
      });
      const digest = computeRunnerJobCompleteReceiptSha256({
        leaseEpoch: 1, assistantText, artifacts: [{ filename: "MEMORY.md", language: "markdown", content }],
      });
      db.prepare(`INSERT INTO runner_bot_jobs(
        job_id, job_kind, thread_id, bot_actor_id, bot_handle, oar_runtime_family, prompt,
        memory_pulse_payload_json, status, claimed_by_device_id, owner_actor_id, lease_epoch,
        terminal_action, terminal_receipt_sha256, created_at, updated_at
      ) VALUES ('recover','memory_pulse',?,'act_agy_coder','agy_coder','antigravity','',
        '{"pulse_mode":"discover"}','completed','macos_desktop_runner',?,1,'complete',?,?,?)`)
        .run(overview.memory_thread_id, ownerActorId, digest, date, date);
      db.prepare(`UPDATE platform_cli_memory_state SET bootstrapped=1,
        active_pulse_job_id='recover',active_pulse_status='running' WHERE owner_actor_id=?`).run(ownerActorId);
      const recover = () => recoverDesktopMemoryPulse(store, service, file);
      expect(service.getOverview(ownerActorId)).toMatchObject({
        active_pulse_status: "failed", active_pulse_error: expect.stringContaining("保存"),
      });
      expect(recover()).toBe(false);
      fs.writeFileSync(file, content + "\n");
      expect(recover()).toBe(false);
      fs.writeFileSync(file, content);
      db.exec("UPDATE runner_bot_jobs SET owner_actor_id='act_bob' WHERE job_id='recover'");
      expect(recover()).toBe(false);
      db.exec("UPDATE runner_bot_jobs SET owner_actor_id='act_alice' WHERE job_id='recover'");
      expect(service.getOverview(ownerActorId).intents).toHaveLength(0);
      expect(recover()).toBe(true);
      expect(recover()).toBe(false);
      expect(service.getOverview(ownerActorId)).toMatchObject({
        active_pulse_status: "completed", last_pulsed_at: date, active_pulse_error: null,
        intents: [{ linked_schedule_id: null, status: "new" }],
      });
      expect(fs.readFileSync(file, "utf8")).toBe(content);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      gateway.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
