import { describe, expect, it } from "vitest";
import { BotCampApiError } from "@botcamp/contracts";
import {
  DomesticOfficeAgentAdapter,
  RUNTIME_EXTENSIONS_PACKAGE,
  type UpstreamVendorTaskRecord,
} from "../src/index.js";

describe("@botcamp/runtime-extensions domestic office adapters (G0-06, AT-16, AT-22, AT-23)", () => {
  it("exposes frozen node package boundary", () => {
    expect(RUNTIME_EXTENSIONS_PACKAGE.name).toBe("@botcamp/runtime-extensions");
    expect(RUNTIME_EXTENSIONS_PACKAGE.contractLifecycle).toBe("frozen");
  });

  it("blocks pending_qualification connectors with 403 and separates cloud vs desktop capabilities without faking local CLI (AT-16, AT-22)", async () => {
    const noopUpstream = {
      createTask: async (): Promise<UpstreamVendorTaskRecord> => {
        await Promise.resolve();
        throw new Error("Should not be called");
      },
      queryTaskByIdempotencyKey: async () => {
        await Promise.resolve();
        return null;
      },
    };

    const unverified = new DomesticOfficeAgentAdapter({
      extensionId: "workbuddy-cloud",
      qualificationState: "pending_qualification",
      upstream: noopUpstream,
    });

    await expect(
      unverified.openExecution({
        task_id: "t_unv",
        attempt_id: "att_unv",
        execution_generation: 1,
        session_mode: "new",
        idempotency_key: "idem_unv",
      }),
    ).rejects.toThrow(BotCampApiError);

    const qwenCloud = new DomesticOfficeAgentAdapter({
      extensionId: "qwen-office-cloud",
      qualificationState: "authorized_verified",
      accessToken: "tok_valid",
      upstream: noopUpstream,
    });
    const qwenDesktop = new DomesticOfficeAgentAdapter({
      extensionId: "qwen-office-desktop",
      qualificationState: "authorized_verified",
      accessToken: "tok_valid",
      desktopDeviceOnline: false,
      upstream: noopUpstream,
    });

    const cloudInspect = await qwenCloud.inspectConnection();
    expect(cloudInspect.state).toBe("available");
    expect(cloudInspect.runtime_installed).toBe(false);
    expect(qwenCloud.describe().requires_local_runner).toBe(false);

    const desktopInspect = await qwenDesktop.inspectConnection();
    expect(desktopInspect.state).toBe("device_offline");
    expect(qwenDesktop.describe().capabilities.stop.support).toBe("unsupported");
  });

  it("handles gateway create timeout via outcome_unknown + idempotency query attach without duplicate task creation, plus 401 refresh (AT-23)", async () => {
    const upstreamCreatedTasks: UpstreamVendorTaskRecord[] = [];
    let currentValidToken = "tok_refreshed_v2";
    let refreshAllowed = true;

    const adapter = new DomesticOfficeAgentAdapter({
      extensionId: "qwen-office-cloud",
      qualificationState: "authorized_verified",
      accessToken: "tok_expired_v1",
      upstream: {
        createTask: async ({ idempotencyKey, accessToken }) => {
          await Promise.resolve();
          if (accessToken !== currentValidToken) {
            throw new Error("401 TOKEN_EXPIRED");
          }
          const rec: UpstreamVendorTaskRecord = {
            remote_task_id: "qwen_remote_task_77",
            idempotency_key: idempotencyKey,
            status: "running",
            summary: "Executing cloud office workflow",
          };
          upstreamCreatedTasks.push(rec);
          throw new Error("504 GATEWAY_TIMEOUT");
        },
        queryTaskByIdempotencyKey: async ({ idempotencyKey, accessToken }) => {
          await Promise.resolve();
          if (accessToken !== currentValidToken) {
            throw new Error("401 TOKEN_EXPIRED");
          }
          return (
            upstreamCreatedTasks.find(
              (t) => t.idempotency_key === idempotencyKey,
            ) ?? null
          );
        },
        refreshAccessToken: async () => {
          await Promise.resolve();
          return refreshAllowed ? currentValidToken : null;
        },
      },
    });

    const handle = await adapter.openExecution({
      task_id: "t_cloud_1",
      attempt_id: "att_cloud_1",
      execution_generation: 1,
      session_mode: "new",
      idempotency_key: "idem_qwen_create_01",
    });
    expect(handle.state).toBe("outcome_unknown");
    expect(upstreamCreatedTasks.length).toBe(1);

    const reconciled = await adapter.reconcileExecution(handle.execution_id);
    expect(reconciled.state).toBe("running");
    expect(reconciled.remote_task_id).toBe("qwen_remote_task_77");
    expect(upstreamCreatedTasks.length).toBe(1);

    const events = await adapter.observeEvents(handle.execution_id);
    expect(events[0]?.is_coarse_snapshot).toBe(true);

    refreshAllowed = false;
    currentValidToken = "tok_unrefreshable_v3";
    await expect(
      adapter.observeEvents(handle.execution_id),
    ).rejects.toThrow(BotCampApiError);
    expect((await adapter.inspectConnection()).state).toBe("reauth_required");
  });
});
