import { describe, expect, it } from "vitest";
import {
  AGENT_ADAPTER_PACKAGE,
  SetupSessionMachine,
  redactSensitiveDiagnostics,
} from "../src/index.js";

describe("@botcamp/agent-adapter SetupSession wizard & diagnostic redaction (AT-01, AT-03, AT-20)", () => {
  it("exposes frozen node package boundary", () => {
    expect(AGENT_ADAPTER_PACKAGE.name).toBe("@botcamp/agent-adapter");
    expect(AGENT_ADAPTER_PACKAGE.contractLifecycle).toBe("frozen");
  });

  it("keeps '设置向导' deterministic without fabricating AI replies, rejects false 'I logged in' clicks, and invalidates checks on device switch", async () => {
    const wizard = new SetupSessionMachine({
      setup_session_id: "setup_001",
      owner_principal_id: "pr_new_user",
      initial_device_id: "dev_macbook_1",
    });

    expect(wizard.snapshot().header_badge).toBe("设置向导");
    expect(wizard.snapshot().assistant_stage).toBe("deterministic_wizard");

    const promptReply = wizard.handleUserPromptInWizard("帮我看看怎么连");
    expect(promptReply.is_ai_generated).toBe(false);
    expect(promptReply.badge).toBe("设置向导");

    for (let i = 0; i < 10; i += 1) {
      const check = await wizard.reprobeCheck("native_identity", async () => {
        await Promise.resolve();
        return {
          passed: false,
          summary: "尚未检测到 Claude Code 登录态",
          adapter_version: "0.1.0",
          runtime_version: "0.143.0",
        };
      });
      expect(check.passed).toBe(false);
    }
    expect(wizard.snapshot().header_badge).toBe("设置向导");

    for (const key of [
      "runtime_location",
      "native_identity",
      "model_and_billing",
      "resource_scope",
      "minimal_task",
    ] as const) {
      await wizard.reprobeCheck(key, async () => {
        await Promise.resolve();
        return {
          passed: true,
          summary: `${key} verified`,
          adapter_version: "0.1.0",
          runtime_version: "0.143.0",
        };
      });
    }
    const readySnap = wizard.completeFirstBotRegistration("bot_knight_1");
    expect(readySnap.header_badge).toBe("Agent 助手可用");
    expect(readySnap.assistant_stage).toBe("conversational_agent_ready");

    const switched = wizard.switchDevice("dev_imac_2");
    expect(switched.header_badge).toBe("设置向导");
    expect(switched.checks.runtime_location.passed).toBe(false);
    expect(switched.checks.native_identity.passed).toBe(false);
    expect(switched.checks.minimal_task.passed).toBe(false);
  });

  it("redacts API keys, Bearer tokens, refresh tokens, and PEM keys with 0 credential leaks (AT-20)", () => {
    const dirtyStack = [
      "Error calling provider: Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secretpayload",
      "Raw token in trace sk-proj-1234567890abcdefG",
      "refresh_token=rt_live_99887766554433",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const clean = redactSensitiveDiagnostics(dirtyStack);
    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(clean).not.toContain("sk-proj-1234567890abcdefG");
    expect(clean).not.toContain("rt_live_99887766554433");
    expect(clean).not.toContain("MIIEpAIBAAKCAQEA");
    expect(clean).toContain("[REDACTED_TOKEN]");
    expect(clean).toContain("[REDACTED_API_KEY]");
    expect(clean).toContain("[REDACTED_SECRET]");
    expect(clean).toContain("[REDACTED_PRIVATE_KEY]");
  });
});
