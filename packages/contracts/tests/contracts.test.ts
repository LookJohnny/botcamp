import { describe, expect, it } from "vitest";
import {
  BOTCAMP_ACCESSIBLE_PAIRS,
  BOTCAMP_TYPOGRAPHY_POLICY,
  CHARACTER_ACTIONS,
  CONTRACTS_PACKAGE,
  CORE_CHARACTER_CLASSES,
  EVENT_ENVELOPE_SCHEMA_VERSION,
  EXPERIENCE_CLIENT_API_ENDPOINTS,
  SPRITE_ANIMATION_SPECS,
  TASK_STATE_TO_VISUAL_MAPPING,
  calculateContrastRatio,
  definePackageBoundary,
  isCapabilityActionable,
  validateEventEnvelope,
} from "../src/index.js";
import type { ConnectorCapabilityManifest } from "../src/index.js";

describe("@botcamp/contracts frozen v0.5 schemas & pixel accessibility", () => {
  it("exposes an immutable frozen universal package boundary descriptor", () => {
    expect(CONTRACTS_PACKAGE.name).toBe("@botcamp/contracts");
    expect(CONTRACTS_PACKAGE.layer).toBe("package");
    expect(CONTRACTS_PACKAGE.runtimeTarget).toBe("universal");
    expect(CONTRACTS_PACKAGE.contractLifecycle).toBe("frozen");
    expect(Object.isFrozen(CONTRACTS_PACKAGE)).toBe(true);
  });

  it("creates frozen boundary descriptors without mutating the input", () => {
    const input = {
      name: "@botcamp/example" as const,
      layer: "package" as const,
      runtimeTarget: "universal" as const,
      contractLifecycle: "scaffold" as const,
      responsibility: "Example boundary",
    };

    const descriptor = definePackageBoundary(input);
    expect(descriptor).toEqual(input);
    expect(descriptor).not.toBe(input);
    expect(Object.isFrozen(descriptor)).toBe(true);
  });

  it("verifies WCAG AA (>= 4.5:1) contrast across all BotCamp v0.5 text/UI color pairs and forbids pixel font on body/code/fees (G0-07)", () => {
    expect(BOTCAMP_TYPOGRAPHY_POLICY.bodyUsesStandardSans).toBe(true);
    expect(BOTCAMP_TYPOGRAPHY_POLICY.codeUsesStandardMono).toBe(true);
    expect(BOTCAMP_TYPOGRAPHY_POLICY.permissionsAndFeesForbidPixelFont).toBe(true);

    for (const pair of BOTCAMP_ACCESSIBLE_PAIRS) {
      const ratio = calculateContrastRatio(
        pair.foregroundHex,
        pair.backgroundHex,
      );
      expect(
        ratio,
        `Pair ${pair.id} (${pair.foregroundHex} on ${pair.backgroundHex}) had ratio ${String(ratio)}`,
      ).toBeGreaterThanOrEqual(pair.minimumRatio);
    }
  });

  it("locks 3 core classes, 6 actions (8-12 frames), deterministic task->visual mapping, and zero client write-balance endpoints (G0-07, AT-28, AT-29)", () => {
    expect(CORE_CHARACTER_CLASSES).toEqual(["knight", "ranger", "mage"]);
    expect(CHARACTER_ACTIONS).toEqual([
      "idle",
      "acting",
      "waiting",
      "blocked",
      "delivered",
      "victory",
    ]);

    for (const action of CHARACTER_ACTIONS) {
      const spec = SPRITE_ANIMATION_SPECS[action];
      expect(spec.defaultFrameCount).toBeGreaterThanOrEqual(8);
      expect(spec.defaultFrameCount).toBeLessThanOrEqual(12);
    }

    expect(TASK_STATE_TO_VISUAL_MAPPING.outcome_unknown.sceneDimmed).toBe(true);
    expect(
      TASK_STATE_TO_VISUAL_MAPPING.outcome_unknown.realtimeAttackAllowed,
    ).toBe(false);
    expect(TASK_STATE_TO_VISUAL_MAPPING.delivered.characterAction).toBe(
      "delivered",
    );
    expect(TASK_STATE_TO_VISUAL_MAPPING.accepted.characterAction).toBe(
      "victory",
    );

    // Client surface must NEVER include a direct RewardLedger mutation or PresentationEvent injection endpoint
    for (const endpoint of EXPERIENCE_CLIENT_API_ENDPOINTS) {
      expect(endpoint).not.toMatch(/^(POST|PUT|PATCH|DELETE)\s+\/v1\/rewards\/ledger/i);
      expect(endpoint).not.toMatch(/presentation-events/i);
    }
  });

  it("validates /v1 EventEnvelope fields and blocks raw bodies or secrets in refs (G0-04)", () => {
    const validTaskEvent = validateEventEnvelope({
      event_id: "evt_001",
      schema_version: EVENT_ENVELOPE_SCHEMA_VERSION,
      event_type: "task.delivered",
      resource_domain_id: "dom_org_a",
      conversation_id: "conv_1",
      object_id: "task_1",
      object_version: 2,
      correlation_id: "corr_123",
      occurred_at: "2026-12-04T08:00:00.000Z",
      task_id: "task_1",
      attempt_id: "att_1",
      refs: {
        artifact_version_id: "art_v1",
      },
    });
    expect(validTaskEvent.valid).toBe(true);

    const missingTaskRefs = validateEventEnvelope({
      event_id: "evt_002",
      schema_version: EVENT_ENVELOPE_SCHEMA_VERSION,
      event_type: "task.running",
      resource_domain_id: "dom_org_a",
      conversation_id: "conv_1",
      object_id: "task_1",
      object_version: 1,
      correlation_id: "corr_124",
      occurred_at: "2026-12-04T08:00:00.000Z",
    });
    expect(missingTaskRefs.valid).toBe(false);
    expect(missingTaskRefs.errors).toContain(
      "Task/Attempt events must include task_id.",
    );

    const leakedSecret = validateEventEnvelope({
      event_id: "evt_003",
      schema_version: EVENT_ENVELOPE_SCHEMA_VERSION,
      event_type: "message.created",
      resource_domain_id: "dom_personal_1",
      conversation_id: "conv_2",
      object_id: "msg_9",
      object_version: 1,
      correlation_id: "corr_125",
      occurred_at: "2026-12-04T08:00:00.000Z",
      refs: {
        raw_body: "Confidential content",
        access_token: "tok_secret",
      },
    });
    expect(leakedSecret.valid).toBe(false);
    expect(leakedSecret.errors.length).toBeGreaterThanOrEqual(2);
  });

  it("gates connector capabilities strictly on qualification_state and evidence_level (AT-16)", () => {
    const baseDecl = {
      capability: "new_session" as const,
      support: "supported" as const,
      evidence_level: "declared" as const,
      adapter_version: "0.1.0",
      runtime_version: "1.0.0",
      platform: "cloud",
      verified_at: null,
      limitations: [],
    };
    const manifest: ConnectorCapabilityManifest = {
      connector_id: "qwen-office-cloud",
      display_name: "Qwen Office (Cloud)",
      vendor: "Alibaba",
      mode: "cloud_worker",
      qualification_state: "pending_qualification",
      display_tier: "connector_declared",
      requires_local_runner: false,
      requires_desktop_online: false,
      os_sandbox_enforced: false,
      capabilities: {
        auth: baseDecl,
        new_session: baseDecl,
        resume_session: { ...baseDecl, capability: "resume_session", support: "unsupported" },
        fork_session: { ...baseDecl, capability: "fork_session", support: "unsupported" },
        events: { ...baseDecl, capability: "events" },
        user_question: { ...baseDecl, capability: "user_question", support: "unsupported" },
        native_approval: { ...baseDecl, capability: "native_approval", support: "unsupported" },
        platform_approval_coop: { ...baseDecl, capability: "platform_approval_coop" },
        stop: { ...baseDecl, capability: "stop" },
        artifacts: { ...baseDecl, capability: "artifacts" },
        reconcile_status: { ...baseDecl, capability: "reconcile_status" },
        reverse_platform_tools: { ...baseDecl, capability: "reverse_platform_tools", support: "unsupported" },
        idempotent_create: { ...baseDecl, capability: "idempotent_create" },
      },
    };

    expect(isCapabilityActionable(manifest, "new_session")).toBe(false);

    const verifiedManifest: ConnectorCapabilityManifest = {
      ...manifest,
      qualification_state: "authorized_verified",
      display_tier: "platform_verified",
      capabilities: {
        ...manifest.capabilities,
        new_session: {
          ...baseDecl,
          evidence_level: "verified_live",
          verified_at: "2026-12-04T08:00:00.000Z",
        },
      },
    };
    expect(isCapabilityActionable(verifiedManifest, "new_session")).toBe(true);
    expect(isCapabilityActionable(verifiedManifest, "native_approval")).toBe(false);
  });
});
