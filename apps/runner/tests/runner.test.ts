import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BotCampApiError } from "@botcamp/contracts";
import {
  ManagedWorkspaceEngine,
  RUNNER_APP,
  RunnerPersistentLedger,
  buildUnifiedTextDiff,
} from "../src/index.js";

describe("@botcamp/runner SQLite persistent ledger, crash recovery & epoch fencing (G2-01, AT-03, AT-09, AT-19)", () => {
  it("exposes frozen app package boundary", () => {
    expect(RUNNER_APP.name).toBe("@botcamp/runner");
    expect(RUNNER_APP.layer).toBe("app");
    expect(RUNNER_APP.contractLifecycle).toBe("frozen");
  });

  it("enforces one-time pairing codes and stores only vault references", () => {
    const ledger = new RunnerPersistentLedger(":memory:");
    try {
      const issued = ledger.issueOneTimePairingCode({
        deviceLabel: "Johnny MacBook Pro",
        ttlMs: 60_000,
        nowMs: 1_000,
      });

      const paired = ledger.redeemPairingCode({
        ticketId: issued.ticketId,
        rawPairingCode: issued.rawPairingCode,
        nowMs: 5_000,
      });
      expect(paired.credentialVaultRef).toMatch(/^keychain:\/\/botcamp\.runner\//);

      expect(() =>
        ledger.redeemPairingCode({
          ticketId: issued.ticketId,
          rawPairingCode: issued.rawPairingCode,
          nowMs: 6_000,
        }),
      ).toThrow(BotCampApiError);
    } finally {
      ledger.close();
    }
  });

  it("survives Runner restart on the same SQLite file, assigns distinct session_epoch_id on reopen, preserves queued events, and fences stale generations (AT-19)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-runner-test-"));
    const dbPath = path.join(tmpDir, "runner-state.sqlite");

    let epoch1 = "";
    try {
      const runner1 = new RunnerPersistentLedger(dbPath);
      try {
        const dispatch1 = runner1.acceptDispatch({
          task_id: "task_alpha",
          attempt_id: "att_1",
          execution_generation: 2,
          native_session_id: "native_codex_shared_1",
        });
        epoch1 = dispatch1.session_epoch_id;

        runner1.enqueueOutboundEvent({
          task_id: "task_alpha",
          attempt_id: "att_1",
          execution_generation: 2,
          native_session_id: "native_codex_shared_1",
          session_epoch_id: epoch1,
          epoch_seq: 1,
          event_kind: "progress",
          summary: "Step 1 persisted before crash",
        });
      } finally {
        runner1.close();
      }

      const runner2 = new RunnerPersistentLedger(dbPath);
      try {
        const reopened = runner2.reopenNativeSessionAfterRestart("att_1");
        expect(reopened.native_session_id).toBe("native_codex_shared_1");
        expect(reopened.session_epoch_id).not.toBe(epoch1);

        runner2.enqueueOutboundEvent({
          task_id: "task_alpha",
          attempt_id: "att_1",
          execution_generation: 2,
          native_session_id: "native_codex_shared_1",
          session_epoch_id: reopened.session_epoch_id,
          epoch_seq: 1,
          event_kind: "progress",
          summary: "Step 2 after restart in new epoch",
        });

        const pending = runner2.listPendingOutboundEvents();
        expect(pending.length).toBe(2);
        expect(pending[0]?.global_event_id).toBe(`${epoch1}:1`);
        expect(pending[1]?.global_event_id).toBe(
          `${reopened.session_epoch_id}:1`,
        );

        expect(() =>
          runner2.enqueueOutboundEvent({
            task_id: "task_alpha",
            attempt_id: "att_old",
            execution_generation: 1,
            native_session_id: "native_codex_shared_1",
            session_epoch_id: epoch1,
            epoch_seq: 99,
            event_kind: "completed",
            summary: "Stale zombie process event",
          }),
        ).toThrow(/stale/i);

        runner2.acknowledgeUploadedEvents(pending.map((e) => e.global_event_id));
        expect(runner2.listPendingOutboundEvents().length).toBe(0);
      } finally {
        runner2.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("generates accurate unified text diffs and rejects traversal paths in ManagedWorkspaceEngine", () => {
    const diff = buildUnifiedTextDiff("a.txt", "line1\nold\nline3\n", "line1\nnew\nline3\n");
    expect(diff).toContain("--- a/a.txt");
    expect(diff).toContain("+++ b/a.txt");
    expect(diff).toContain("-old");
    expect(diff).toContain("+new");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-runner-mw-"));
    const engine = new ManagedWorkspaceEngine(tmpDir);
    try {
      expect(() =>
        engine.prepareAttemptWorkspace({
          attempt_id: "att_bad_input",
          permission_profile: "read_only_probe",
          input_files: [{ relative_path: "../escape.txt", content: "boom" }],
        }),
      ).toThrow(/Path traversal/);
    } finally {
      engine.cleanupAttemptWorkspace("att_bad_input");
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
