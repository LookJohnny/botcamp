import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  ALWAYS_ALLOWED_SAFETY_ACTIONS,
  BC_BILLING_ERROR_CODES,
  BcBillingSandboxError,
  BillingAndEntitlementsSandbox,
  SANDBOX_REVENUE_RECOGNITION_CLASS,
  assertNoVaporwarePaidEntitlements,
  buildMandatoryFourScenarioContributionModels,
  computeBillableTeamSeats,
  computePeriodContribution,
  evaluatePilotScaleUpGate,
  loadEntitlementsConfig,
  type Bc04CapabilitiesSnapshot,
  type BcEntitlementsConfig,
} from "../services/api/src/bc-billing-sandbox.ts";

function createSandbox(options?: {
  readonly deploymentMode?: "saas" | "private";
  readonly webhookSecret?: string;
  readonly nowIso?: string;
}): {
  readonly db: DatabaseSync;
  readonly sandbox: BillingAndEntitlementsSandbox;
} {
  const db = new DatabaseSync(":memory:");
  const fixedNow = options?.nowIso ?? "2026-12-06T08:00:00.000Z";
  const sandbox = new BillingAndEntitlementsSandbox({
    db,
    ...(options?.deploymentMode !== undefined
      ? { deploymentMode: options.deploymentMode }
      : {}),
    ...(options?.webhookSecret !== undefined
      ? { webhookSecret: options.webhookSecret }
      : {}),
    nowFn: () => new Date(fixedNow),
  });
  return { db, sandbox };
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

describe("BC10: Entitlements, Quota Guard, Payment Sandbox & Unit Cost Contribution Model", () => {
  it("1. loads configurable entitlements.json, separates delivered capabilities from price hypotheses, and enforces Zero Vaporware against BC04", () => {
    const bc04Path = path.resolve(
      process.cwd(),
      "docs/botcamp/BC04/capabilities.json",
    );
    const bc04Snapshot = JSON.parse(
      fs.readFileSync(bc04Path, "utf8"),
    ) as Bc04CapabilitiesSnapshot;

    const entitlementsPath = path.resolve(
      process.cwd(),
      "docs/botcamp/BC10/entitlements.json",
    );
    const config = loadEntitlementsConfig(entitlementsPath, bc04Snapshot);

    // Pricing hypotheses strictly separated and labeled
    expect(config.plans.free.pricing.monthly_cny).toBe(0);
    expect(config.plans.free.pricing.price_status).toBe("baseline_free");

    expect(config.plans.pro.pricing.monthly_cny).toBe(39);
    expect(config.plans.pro.pricing.annual_cny).toBe(390);
    expect(config.plans.pro.pricing.monthly_amortized_cny).toBe(32.5);
    expect(config.plans.pro.pricing.price_status).toBe(
      "unvalidated_hypothesis",
    );
    expect(config.plans.pro.pricing.model_vendor_fees_included).toBe(false);

    expect(config.plans.team.pricing.monthly_cny).toBe(69);
    expect(config.plans.team.pricing.annual_cny).toBe(690);
    expect(config.plans.team.pricing.monthly_amortized_cny).toBe(57.5);
    expect(config.plans.team.pricing.min_seats).toBe(1);
    expect(config.plans.team.pricing.billing_unit).toBe("human_seat");
    expect(config.plans.team.pricing.price_status).toBe(
      "unvalidated_hypothesis",
    );
    expect(
      config.plans.team.seat_counting_policy
        ?.requires_pro_stacking_for_team_features,
    ).toBe(false);

    expect(config.plans.self_hosted.pricing.monthly_cny).toBe(0);
    expect(config.plans.self_hosted.pricing.policy_status).toBe(
      "unvalidated_sustainability_hypothesis",
    );
    expect(
      config.plans.self_hosted.configurable_quotas
        .enforces_saas_subscription_lockout,
    ).toBe(false);

    // Zero Vaporware negative checks: injecting unverified BC04 native office agent or unlimited promise MUST fail
    const badNativeOfficeConfig: BcEntitlementsConfig = {
      ...config,
      plans: {
        ...config.plans,
        pro: {
          ...config.plans.pro,
          delivered_capabilities: [
            ...config.plans.pro.delivered_capabilities,
            {
              capability_id: "qianwen-office-integration",
              label_zh: "千问办公原生接入",
              evidence_scope: "E0",
              evidence_ref: "docs/botcamp/BC04/capabilities.json#qianwen-office",
            },
          ],
        },
      },
    };
    expect(() =>
      assertNoVaporwarePaidEntitlements(badNativeOfficeConfig, bc04Snapshot),
    ).toThrowError(BcBillingSandboxError);
    try {
      assertNoVaporwarePaidEntitlements(badNativeOfficeConfig, bc04Snapshot);
    } catch (err) {
      const billingErr = err as BcBillingSandboxError;
      expect(billingErr.code).toBe(
        BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
      );
      expect(billingErr.httpStatus).toBe(422);
    }

    const badUnlimitedConfig: BcEntitlementsConfig = {
      ...config,
      plans: {
        ...config.plans,
        team: {
          ...config.plans.team,
          delivered_capabilities: [
            ...config.plans.team.delivered_capabilities,
            {
              capability_id: "unlimited_model_calls",
              label_zh: "无限模型调用",
              evidence_scope: "E0",
              evidence_ref: "none",
            },
          ],
        },
      },
    };
    expect(() =>
      assertNoVaporwarePaidEntitlements(badUnlimitedConfig, bc04Snapshot),
    ).toThrowError(/VAPORWARE|prohibited/i);

    const badMissingExportConfig: BcEntitlementsConfig = {
      ...config,
      plans: {
        ...config.plans,
        free: {
          ...config.plans.free,
          delivered_capabilities:
            config.plans.free.delivered_capabilities.filter(
              (c) => c.capability_id !== "export_account_data",
            ),
        },
      },
    };
    expect(() =>
      assertNoVaporwarePaidEntitlements(badMissingExportConfig, bc04Snapshot),
    ).toThrowError(/export_account_data/);
  });

  it("2. counts only deduplicated active human formal roles as billable Team seats, excludes bots/services/guests, blocks guest escalation, and requires explicit billing admin confirmation", () => {
    // Pure seat counting & multi-channel deduplication test
    const pureSeats = computeBillableTeamSeats([
      // Alice appears across 3 channels with 3 formal roles + same human_identity_id => MUST count as 1 seat!
      {
        team_id: "team_alpha",
        actor_id: "actor_alice",
        human_identity_id: "human_alice",
        actor_kind: "human",
        role: "owner",
        channel_or_group_id: "ch_general",
      },
      {
        team_id: "team_alpha",
        actor_id: "actor_alice",
        human_identity_id: "human_alice",
        actor_kind: "human",
        role: "admin",
        channel_or_group_id: "ch_eng",
      },
      {
        team_id: "team_alpha",
        actor_id: "actor_alice_alt",
        human_identity_id: "human_alice",
        actor_kind: "human",
        role: "member",
        channel_or_group_id: "ch_design",
      },
      // Bob in 2 channels => 1 seat
      {
        team_id: "team_alpha",
        actor_id: "actor_bob",
        human_identity_id: "human_bob",
        actor_kind: "human",
        role: "member",
        channel_or_group_id: "ch_general",
      },
      {
        team_id: "team_alpha",
        actor_id: "actor_bob",
        human_identity_id: "human_bob",
        actor_kind: "human",
        role: "member",
        channel_or_group_id: "ch_eng",
      },
      // Bots & service identities => 0 seats!
      {
        team_id: "team_alpha",
        actor_id: "bot_coder",
        actor_kind: "bot",
        role: "member",
        channel_or_group_id: "ch_eng",
      },
      {
        team_id: "team_alpha",
        actor_id: "bot_reviewer",
        actor_kind: "bot",
        role: "admin",
        channel_or_group_id: "ch_eng",
      },
      {
        team_id: "team_alpha",
        actor_id: "svc_ci_runner",
        actor_kind: "service",
        role: "member",
        channel_or_group_id: "ch_eng",
      },
      // Read-only & limited-comment guests => 0 seats!
      {
        team_id: "team_alpha",
        actor_id: "guest_reader",
        human_identity_id: "human_guest_1",
        actor_kind: "human",
        role: "read_only_guest",
        channel_or_group_id: "ch_general",
      },
      {
        team_id: "team_alpha",
        actor_id: "guest_commenter",
        human_identity_id: "human_guest_2",
        actor_kind: "human",
        role: "limited_comment_guest",
        channel_or_group_id: "ch_general",
      },
      // Removed human => 0 seats!
      {
        team_id: "team_alpha",
        actor_id: "actor_former",
        human_identity_id: "human_former",
        actor_kind: "human",
        role: "member",
        channel_or_group_id: "ch_general",
        status: "removed",
      },
    ]);

    expect(pureSeats.billable_seat_count).toBe(2);
    expect(pureSeats.deduplicated_duplicate_entries).toBe(3);
    expect(pureSeats.excluded_bots_and_services).toHaveLength(3);
    expect(
      pureSeats.excluded_bots_and_services.every(
        (b) => b.seat_count === 0 && b.subject_to_resource_quotas,
      ),
    ).toBe(true);
    expect(pureSeats.excluded_guests).toHaveLength(2);
    expect(
      pureSeats.excluded_guests.every(
        (g) => g.seat_count === 0 && !g.can_escalate_to_formal_member,
      ),
    ).toBe(true);
    expect(pureSeats.excluded_inactive_count).toBe(1);

    // DB-backed billing admin confirmation guard on Team plan
    const { sandbox } = createSandbox();
    sandbox.createSandboxSubscription({
      billing_account_id: "ba_team_alpha",
      owner_actor_id: "actor_alice",
      account_kind: "team",
      plan_id: "team",
      billing_cycle: "monthly",
      billable_seats: 1,
    });

    // Adding first human (owner) without billing_admin_confirmed MUST fail with 403 BILLING_CONFIRMATION_REQUIRED
    expect(() =>
      sandbox.addTeamMemberWithSeatGuard({
        team_id: "team_alpha",
        billing_account_id: "ba_team_alpha",
        actor_id: "actor_alice",
        human_identity_id: "human_alice",
        actor_kind: "human",
        role: "owner",
        channel_or_group_id: "ch_general",
      }),
    ).toThrowError(BcBillingSandboxError);

    try {
      sandbox.addTeamMemberWithSeatGuard({
        team_id: "team_alpha",
        billing_account_id: "ba_team_alpha",
        actor_id: "actor_alice",
        human_identity_id: "human_alice",
        actor_kind: "human",
        role: "owner",
        channel_or_group_id: "ch_general",
      });
    } catch (err) {
      const billingErr = err as BcBillingSandboxError;
      expect(billingErr.code).toBe(
        BC_BILLING_ERROR_CODES.BILLING_CONFIRMATION_REQUIRED,
      );
      expect(billingErr.httpStatus).toBe(403);
    }

    // Confirmed addition of Alice succeeds (1 seat)
    const addAlice = sandbox.addTeamMemberWithSeatGuard({
      team_id: "team_alpha",
      billing_account_id: "ba_team_alpha",
      actor_id: "actor_alice",
      human_identity_id: "human_alice",
      actor_kind: "human",
      role: "owner",
      channel_or_group_id: "ch_general",
      billing_admin_confirmed: true,
      confirmed_by_actor_id: "actor_alice",
    });
    expect(addAlice.new_billable_seats).toBe(1);

    // Adding Alice to a second channel, adding bots, and adding guests does NOT require confirmation (seat_delta = 0)
    const addAliceSecondChannel = sandbox.addTeamMemberWithSeatGuard({
      team_id: "team_alpha",
      billing_account_id: "ba_team_alpha",
      actor_id: "actor_alice",
      human_identity_id: "human_alice",
      actor_kind: "human",
      role: "admin",
      channel_or_group_id: "ch_eng",
    });
    expect(addAliceSecondChannel.seat_delta).toBe(0);
    expect(addAliceSecondChannel.new_billable_seats).toBe(1);

    const addBot = sandbox.addTeamMemberWithSeatGuard({
      team_id: "team_alpha",
      billing_account_id: "ba_team_alpha",
      actor_id: "bot_1",
      actor_kind: "bot",
      role: "member",
      channel_or_group_id: "ch_eng",
    });
    expect(addBot.seat_delta).toBe(0);
    expect(addBot.new_billable_seats).toBe(1);

    const addGuest = sandbox.addTeamMemberWithSeatGuard({
      team_id: "team_alpha",
      billing_account_id: "ba_team_alpha",
      actor_id: "guest_1",
      actor_kind: "human",
      role: "read_only_guest",
      channel_or_group_id: "ch_general",
    });
    expect(addGuest.seat_delta).toBe(0);
    expect(addGuest.new_billable_seats).toBe(1);

    // Adding a second distinct human (Bob) requires explicit confirmation
    expect(() =>
      sandbox.addTeamMemberWithSeatGuard({
        team_id: "team_alpha",
        billing_account_id: "ba_team_alpha",
        actor_id: "actor_bob",
        human_identity_id: "human_bob",
        actor_kind: "human",
        role: "member",
        channel_or_group_id: "ch_general",
      }),
    ).toThrowError(/billing_admin_confirmed=true/);

    const addBobConfirmed = sandbox.addTeamMemberWithSeatGuard({
      team_id: "team_alpha",
      billing_account_id: "ba_team_alpha",
      actor_id: "actor_bob",
      human_identity_id: "human_bob",
      actor_kind: "human",
      role: "member",
      channel_or_group_id: "ch_general",
      billing_admin_confirmed: true,
      confirmed_by_actor_id: "actor_alice",
    });
    expect(addBobConfirmed.new_billable_seats).toBe(2);
    const updatedSub = sandbox.getSubscription("ba_team_alpha");
    expect(updatedSub?.billable_seats).toBe(2);
    expect(updatedSub?.quota_limit_units).toBe(3000); // 1500 * 2 pooled!

    // Guests CANNOT escalate to formal member execution/edit permissions
    expect(
      sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_team_alpha",
        action: "read_existing_history",
        actor_role: "read_only_guest",
      }).allowed,
    ).toBe(true);
    expect(
      sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_team_alpha",
        action: "limited_comment",
        actor_role: "limited_comment_guest",
      }).allowed,
    ).toBe(true);

    for (const forbiddenAction of [
      "new_metered_cloud_task",
      "local_runner_execute",
      "team_member_edit",
      "manage_billing",
      "escalate_to_member",
    ] as const) {
      expect(() =>
        sandbox.assertActionAllowedUnderPlan({
          billing_account_id: "ba_team_alpha",
          action: forbiddenAction,
          actor_role: "limited_comment_guest",
        }),
      ).toThrowError(BcBillingSandboxError);
    }

    // read_only_guest cannot even comment
    try {
      sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_team_alpha",
        action: "limited_comment",
        actor_role: "read_only_guest",
      });
      expect.unreachable("read_only_guest should not be allowed to comment");
    } catch (err) {
      const billingErr = err as BcBillingSandboxError;
      expect(billingErr.code).toBe(
        BC_BILLING_ERROR_CODES.GUEST_ROLE_ESCALATION_FORBIDDEN,
      );
      expect(billingErr.httpStatus).toBe(403);
    }
  });

  it("3. guarantees self-hosted (private deploymentMode) core collaboration, Runner, search, and export NEVER lock or degrade without a SaaS subscription", () => {
    const { sandbox } = createSandbox({ deploymentMode: "private" });

    // No subscription record created at all in private/self-hosted mode!
    expect(sandbox.getSubscription("ba_unsubscribed_private")).toBeNull();

    for (const coreAction of [
      "chat_and_content",
      "local_runner_execute",
      "search_accessible_content",
      "manual_multi_agent_collab",
      "stop_task",
      "revoke_grant",
      "status_receipt",
      "read_existing_history",
      "export_account_data",
    ] as const) {
      const check = sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_unsubscribed_private",
        action: coreAction,
      });
      expect(check.allowed).toBe(true);
      expect(check.saas_lockout_bypassed).toBe(true);
      expect(check.deployment_mode).toBe("private");
      expect(check.plan_id).toBe("self_hosted_unsubscribed");
    }

    // Quota reservations in private mode never trigger SaaS 402 lockout
    const res = sandbox.reserveQuota({
      idempotency_key: "priv_res_1",
      billing_account_id: "ba_unsubscribed_private",
      actor_id: "actor_self_host_admin",
      metric_kind: "cloud_metered_units",
      billing_mode: "platform_metered",
      quantity: 99999,
    });
    expect(res.reservation.status).toBe("reserved");
    expect(res.warnings).toEqual([]);
  });

  it("4. enforces 80% quota warning, 100% pause without auto-overage, reservation release on failure/cancel, public CDN cap without charging readers, and 100% safety/exit non-lockout", () => {
    const { sandbox } = createSandbox({ deploymentMode: "saas" });
    sandbox.createSandboxSubscription({
      billing_account_id: "ba_free_alice",
      owner_actor_id: "actor_alice",
      account_kind: "personal",
      plan_id: "free",
    });

    // External BYOK (external_unobserved) does NOT deduct SaaS quota and NEVER pretends total cost is 0!
    const byokRes = sandbox.reserveQuota({
      idempotency_key: "res_byok_1",
      billing_account_id: "ba_free_alice",
      actor_id: "actor_alice",
      metric_kind: "cloud_metered_units",
      billing_mode: "external_unobserved",
      quantity: 50,
      external_vendor_account_ref: "openai_byok_user_key",
    });
    expect(byokRes.reservation.vendor_cost_visibility).toBe(
      "external_unobserved",
    );
    expect(byokRes.reservation.estimated_platform_fee_cny).toBe(0);
    expect(byokRes.reservation.estimated_total_cost_cny).toBeNull();
    expect(byokRes.reservation.total_cost_known).toBe(false);
    expect(sandbox.getSubscription("ba_free_alice")?.reserved_units).toBe(0);

    // Reserve 50/100 metered units (50%) -> no warning yet
    const r1 = sandbox.reserveQuota({
      idempotency_key: "res_metered_1",
      billing_account_id: "ba_free_alice",
      actor_id: "actor_alice",
      task_id: "task_1",
      metric_kind: "cloud_metered_units",
      billing_mode: "platform_metered",
      quantity: 50,
    });
    expect(r1.warnings).toEqual([]);
    expect(r1.subscription?.reserved_units).toBe(50);

    // Idempotent replay of res_metered_1 returns exact same reservation without double-reserving
    const r1Replay = sandbox.reserveQuota({
      idempotency_key: "res_metered_1",
      billing_account_id: "ba_free_alice",
      actor_id: "actor_alice",
      task_id: "task_1",
      metric_kind: "cloud_metered_units",
      billing_mode: "platform_metered",
      quantity: 50,
    });
    expect(r1Replay.idempotent_replay).toBe(true);
    expect(r1Replay.reservation.reservation_id).toBe(
      r1.reservation.reservation_id,
    );
    expect(r1Replay.subscription?.reserved_units).toBe(50);

    // Same idempotency key with DIFFERENT quantity => 409 IDEMPOTENCY_CONFLICT
    expect(() =>
      sandbox.reserveQuota({
        idempotency_key: "res_metered_1",
        billing_account_id: "ba_free_alice",
        actor_id: "actor_alice",
        task_id: "task_1",
        metric_kind: "cloud_metered_units",
        billing_mode: "platform_metered",
        quantity: 60,
      }),
    ).toThrowError(BcBillingSandboxError);

    // Failed task immediately releases reserved quota (zero capacity leak!)
    const released = sandbox.releaseQuotaOnFailure({
      reservation_id: r1.reservation.reservation_id,
      reason: "task_failed",
      note: "Runner disconnected before execution",
    });
    expect(released.status).toBe("released_failed");
    expect(released.settled_quantity).toBe(0);
    expect(sandbox.getSubscription("ba_free_alice")?.reserved_units).toBe(0);
    expect(sandbox.getSubscription("ba_free_alice")?.used_units).toBe(0);

    // Idempotent second release does not go negative or error
    const releasedAgain = sandbox.releaseQuotaOnFailure({
      reservation_id: r1.reservation.reservation_id,
      reason: "task_failed",
    });
    expect(releasedAgain.status).toBe("released_failed");

    // Reserve 85/100 (85% >= 80%) -> MUST emit quota_warning_80pct!
    const r85 = sandbox.reserveQuota({
      idempotency_key: "res_metered_85",
      billing_account_id: "ba_free_alice",
      actor_id: "actor_alice",
      task_id: "task_2",
      metric_kind: "cloud_metered_units",
      billing_mode: "platform_metered",
      quantity: 85,
    });
    expect(r85.warnings).toEqual(["quota_warning_80pct"]);
    expect(r85.reservation.warning_emitted).toBe("quota_warning_80pct");
    expect(
      sandbox
        .listQuotaEvents("ba_free_alice")
        .some((e) => e.event_kind === "quota_warning_80pct"),
    ).toBe(true);

    // Settle at 80 (5 unused reserved units immediately freed!)
    sandbox.settleQuota({
      reservation_id: r85.reservation.reservation_id,
      actual_quantity: 80,
    });
    expect(sandbox.getSubscription("ba_free_alice")?.used_units).toBe(80);
    expect(sandbox.getSubscription("ba_free_alice")?.reserved_units).toBe(0);

    // Reserve remaining 20 units -> reaches 100/100 and settles
    const r20 = sandbox.reserveQuota({
      idempotency_key: "res_metered_20",
      billing_account_id: "ba_free_alice",
      actor_id: "actor_alice",
      metric_kind: "cloud_metered_units",
      billing_mode: "platform_metered",
      quantity: 20,
    });
    sandbox.settleQuota({
      reservation_id: r20.reservation.reservation_id,
      actual_quantity: 20,
    });
    expect(sandbox.getSubscription("ba_free_alice")?.used_units).toBe(100);

    // At 100% usage: new metered cloud task MUST pause with 402 QUOTA_PAUSED_NO_AUTO_OVERAGE!
    try {
      sandbox.reserveQuota({
        idempotency_key: "res_metered_over",
        billing_account_id: "ba_free_alice",
        actor_id: "actor_alice",
        metric_kind: "cloud_metered_units",
        billing_mode: "platform_metered",
        quantity: 1,
      });
      expect.unreachable("Should pause at 100% quota");
    } catch (err) {
      const billingErr = err as BcBillingSandboxError;
      expect(billingErr.code).toBe(
        BC_BILLING_ERROR_CODES.QUOTA_PAUSED_NO_AUTO_OVERAGE,
      );
      expect(billingErr.httpStatus).toBe(402);
      expect(billingErr.details?.["auto_overage_charge_attempted"]).toBe(false);
      expect(billingErr.details?.["auto_upgrade_attempted"]).toBe(false);
    }

    // Public CDN distribution guard: requires explicit publish consent; cap pauses excess without charging readers!
    try {
      sandbox.reserveQuota({
        idempotency_key: "pub_no_consent",
        billing_account_id: "ba_free_alice",
        actor_id: "actor_alice",
        metric_kind: "public_cdn_distribution_gb",
        billing_mode: "platform_metered",
        quantity: 1,
        is_initial_publish: true,
        explicit_publish_consent: false,
      });
      expect.unreachable("Should require explicit publish consent");
    } catch (err) {
      expect((err as BcBillingSandboxError).code).toBe(
        BC_BILLING_ERROR_CODES.PUBLIC_PUBLISH_EXPLICIT_CONSENT_REQUIRED,
      );
    }

    const pub5 = sandbox.reserveQuota({
      idempotency_key: "pub_5gb",
      billing_account_id: "ba_free_alice",
      actor_id: "actor_alice",
      metric_kind: "public_cdn_distribution_gb",
      billing_mode: "platform_metered",
      quantity: 5,
      is_initial_publish: true,
      explicit_publish_consent: true,
    });
    sandbox.settleQuota({
      reservation_id: pub5.reservation.reservation_id,
      actual_quantity: 5,
    });

    try {
      sandbox.reserveQuota({
        idempotency_key: "pub_viral_overflow",
        billing_account_id: "ba_free_alice",
        actor_id: "actor_alice",
        metric_kind: "public_cdn_distribution_gb",
        billing_mode: "platform_metered",
        quantity: 0.5,
      });
      expect.unreachable("Viral public overflow should pause at 5 GB cap");
    } catch (err) {
      const billingErr = err as BcBillingSandboxError;
      expect(billingErr.code).toBe(
        BC_BILLING_ERROR_CODES.QUOTA_PAUSED_NO_AUTO_OVERAGE,
      );
      expect(billingErr.httpStatus).toBe(402);
      expect(billingErr.details?.["readers_charged"]).toBe(false);
      expect(billingErr.details?.["auto_overage_charge_attempted"]).toBe(false);
    }
    expect(
      sandbox.getSubscription("ba_free_alice")?.public_distribution_paused,
    ).toBe(true);

    // NON-LOCKOUT GUARANTEE: At 100% quota exhaustion, ALL 5 safety & exit actions MUST remain 100% allowed!
    for (const safetyAction of ALWAYS_ALLOWED_SAFETY_ACTIONS) {
      const res = sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_free_alice",
        action: safetyAction,
      });
      expect(res.allowed).toBe(true);
      expect(res.reason).toBe("safety_and_exit_always_allowed");
      expect(res.data_deleted).toBe(false);
    }
  });

  it("5. reconciles full sandbox payment webhook lifecycle: annual amortization, 20x duplicate replay idempotency, payment.failed, out-of-order delayed_settled, upgrade/downgrade, seat.changed, trial.expired, and refund.succeeded", () => {
    const secret = "bc10_sandbox_hmac_test_secret";
    const { sandbox } = createSandbox({
      webhookSecret: secret,
      nowIso: "2026-12-06T08:00:00.000Z",
    });

    // Reject any attempt to ingest live non-sandbox payment
    expect(() =>
      sandbox.processSandboxWebhook({
        webhook_event_id: "wh_live_forbidden",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_live_nope",
        plan_id: "pro",
        billing_cycle: "monthly",
        is_sandbox: false,
      }),
    ).toThrowError(BcBillingSandboxError);

    try {
      sandbox.processSandboxWebhook({
        webhook_event_id: "wh_live_forbidden_class",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_live_nope",
        plan_id: "pro",
        billing_cycle: "monthly",
        is_sandbox: true,
        revenue_recognition_class: "external_verified_revenue",
      });
      expect.unreachable("Should reject non-sandbox revenue_recognition_class");
    } catch (err) {
      expect((err as BcBillingSandboxError).code).toBe(
        BC_BILLING_ERROR_CODES.REAL_PAYMENT_NOT_AUTHORIZED,
      );
    }

    // HMAC signature validation check
    const tsMs = Date.parse("2026-12-06T08:00:00.000Z");
    const rawBody = JSON.stringify({ event: "checkout.succeeded", plan: "pro" });
    expect(() =>
      sandbox.processSandboxWebhook({
        webhook_event_id: "wh_bad_sig",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_pro_annual",
        plan_id: "pro",
        billing_cycle: "annual",
        signature: {
          timestamp_ms: tsMs,
          signature_hex: "deadbeef".repeat(8),
          raw_body: rawBody,
        },
      }),
    ).toThrowError(/Invalid sandbox webhook HMAC signature/);

    const makeSig = (eventId: string, body = rawBody) => ({
      timestamp_ms: tsMs,
      signature_hex: sandbox.signSandboxWebhook(tsMs, eventId, body),
      raw_body: body,
    });

    // 5a. Annual Pro checkout.succeeded (¥390 upfront -> ¥32.50/mo amortized) + 20x replay idempotency!
    const checkoutPayload = {
      webhook_event_id: "wh_checkout_pro_annual_001",
      event_type: "checkout.succeeded" as const,
      billing_account_id: "ba_pro_annual",
      owner_actor_id: "actor_pro_user",
      account_kind: "personal" as const,
      plan_id: "pro" as const,
      billing_cycle: "annual" as const,
      occurred_at: "2026-12-06T08:00:00.000Z",
      signature: makeSig("wh_checkout_pro_annual_001"),
    };

    const first = sandbox.processSandboxWebhook(checkoutPayload);
    expect(first.status).toBe("applied");
    expect(first.idempotent_replay).toBe(false);
    expect(first.is_sandbox).toBe(true);
    expect(first.revenue_recognition_class).toBe(
      SANDBOX_REVENUE_RECOGNITION_CLASS,
    );
    expect(first.excluded_from_e4_revenue).toBe(true);
    expect(first.invoice?.cash_collected_cny).toBe(390);
    expect(first.invoice?.monthly_recognized_revenue_cny).toBe(32.5);
    expect(first.invoice?.tax_cny).toBeNull();
    expect(first.invoice?.payment_channel_fee_cny).toBeNull();

    // Replay EXACT SAME webhook 20 times => MUST yield exactly 1 invoice!
    for (let i = 1; i <= 20; i += 1) {
      const replay = sandbox.processSandboxWebhook(checkoutPayload);
      expect(replay.status).toBe("duplicate_ignored");
      expect(replay.idempotent_replay).toBe(true);
      expect(replay.replay_count).toBe(i);
      expect(replay.invoice?.invoice_id).toBe(first.invoice?.invoice_id);
    }

    const invoicesAfter20Replays = sandbox.listSandboxInvoices({
      billing_account_id: "ba_pro_annual",
    });
    expect(invoicesAfter20Replays).toHaveLength(1);

    // Same webhook_event_id with mutated amount => 409 WEBHOOK_IDEMPOTENCY_CONFLICT!
    try {
      sandbox.processSandboxWebhook({
        ...checkoutPayload,
        gross_amount_cny: 999,
      });
      expect.unreachable("Should detect conflicting replay payload");
    } catch (err) {
      expect((err as BcBillingSandboxError).code).toBe(
        BC_BILLING_ERROR_CODES.WEBHOOK_IDEMPOTENCY_CONFLICT,
      );
      expect((err as BcBillingSandboxError).httpStatus).toBe(409);
    }

    // 5b. Partial + full refund reconciliation on annual Pro!
    const partialRefund = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_refund_partial_001",
      event_type: "refund.succeeded",
      billing_account_id: "ba_pro_annual",
      original_invoice_id: first.invoice?.invoice_id ?? "",
      refund_amount_cny: 120,
      occurred_at: "2026-12-06T09:00:00.000Z",
      signature: makeSig("wh_refund_partial_001"),
    });
    expect(partialRefund.invoice?.cash_collected_cny).toBe(-120);
    expect(partialRefund.invoice?.monthly_recognized_revenue_cny).toBe(-10);

    const recAfterPartial = sandbox.reconcileSandboxLedger({
      billing_account_id: "ba_pro_annual",
      period_key: "2026-12",
    });
    expect(recAfterPartial.reconciliation_ok).toBe(true);
    expect(recAfterPartial.gross_cash_collected_cny).toBe(390);
    expect(recAfterPartial.total_refunded_cny).toBe(120);
    expect(recAfterPartial.net_cash_inflow_cny).toBe(270);
    expect(recAfterPartial.monthly_amortized_net_revenue_cny).toBe(22.5);
    expect(recAfterPartial.total_replays_suppressed).toBe(20);

    // Contribution engine bridged directly from sandbox ledger reflects the partial refund accurately!
    const contribAfterPartial =
      sandbox.computeAccountContributionFromSandboxLedger({
        period_key: "2026-12",
        accounts: [
          {
            billing_account_id: "ba_pro_annual",
            tax: { actual_cny: null, sensitivity_cny: 1.35, valuation_basis: "unknown" },
            variable_costs: {
              platform_paid_model_cost: { actual_cny: null, sensitivity_cny: 0, valuation_basis: "unknown" },
              compute_cost: { actual_cny: null, sensitivity_cny: 2.5, valuation_basis: "unknown" },
              storage_cost: { actual_cny: null, sensitivity_cny: 1.0, valuation_basis: "unknown" },
              distribution_cdn_cost: { actual_cny: null, sensitivity_cny: 0.5, valuation_basis: "unknown" },
              payment_channel_fee: { actual_cny: null, sensitivity_cny: 0.2, valuation_basis: "unknown" },
              support_labor_cost: { actual_cny: null, sensitivity_cny: 3.0, valuation_basis: "unknown" },
              retry_and_failure_cost: { actual_cny: null, sensitivity_cny: 0.3, valuation_basis: "unknown" },
              backup_and_monitoring_cost: { actual_cny: null, sensitivity_cny: 0.5, valuation_basis: "unknown" },
              export_egress_cost: { actual_cny: null, sensitivity_cny: 0.5, valuation_basis: "unknown" },
            },
          },
        ],
        unallocated_shared_variable_cost: {
          actual_cny: null,
          sensitivity_cny: 2.0,
          valuation_basis: "unknown",
        },
      });
    expect(contribAfterPartial.platform_cash_inflow_cny).toBe(270);
    expect(contribAfterPartial.platform_amortized_net_revenue_cny).toBe(22.5);
    expect(contribAfterPartial.platform_period_contribution_actual_cny).toBeNull();
    expect(contribAfterPartial.platform_period_contribution_sensitivity_cny).toBe(12);
    expect(contribAfterPartial.profitability_verified).toBe(false);

    // Full remaining refund (¥270) -> moves subscription to canceled_retention, retention window set, safety/export still 100% allowed!
    const fullRefund = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_refund_full_002",
      event_type: "refund.succeeded",
      billing_account_id: "ba_pro_annual",
      original_invoice_id: first.invoice?.invoice_id ?? "",
      refund_amount_cny: 270,
      occurred_at: "2026-12-06T10:00:00.000Z",
      signature: makeSig("wh_refund_full_002"),
    });
    expect(fullRefund.subscription.status).toBe("canceled_retention");
    expect(fullRefund.subscription.retention_window_ends_at).not.toBeNull();
    const recAfterFull = sandbox.reconcileSandboxLedger({
      billing_account_id: "ba_pro_annual",
    });
    expect(recAfterFull.net_cash_inflow_cny).toBe(0);
    expect(recAfterFull.monthly_amortized_net_revenue_cny).toBe(0);

    // Metered action paused, yet ALL 5 safety/exit actions remain allowed during retention window!
    expect(() =>
      sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_pro_annual",
        action: "new_metered_cloud_task",
      }),
    ).toThrowError(BcBillingSandboxError);
    for (const safetyAction of ALWAYS_ALLOWED_SAFETY_ACTIONS) {
      const allow = sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_pro_annual",
        action: safetyAction,
      });
      expect(allow.allowed).toBe(true);
      expect(allow.retention_window_ends_at).not.toBeNull();
      expect(allow.data_deleted).toBe(false);
    }

    // 5c. payment.failed -> past_due_grace -> payment.delayed_settled (restores active!) -> upgrade -> seat.changed -> downgrade!
    sandbox.createSandboxSubscription({
      billing_account_id: "ba_lifecycle_bob",
      owner_actor_id: "actor_bob",
      account_kind: "team",
      plan_id: "team",
      billing_cycle: "monthly",
      billable_seats: 2,
    });

    const failRes = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_fail_001",
      event_type: "payment.failed",
      billing_account_id: "ba_lifecycle_bob",
      occurred_at: "2026-12-06T11:00:00.000Z",
      signature: makeSig("wh_fail_001"),
    });
    expect(failRes.subscription.status).toBe("past_due_grace");
    expect(failRes.subscription.grace_until).not.toBeNull();
    expect(failRes.invoice?.cash_collected_cny).toBe(0);

    // Delayed settlement arrives out-of-order (occurred earlier at 10:30 before failed notice) -> restores active & reconciles!
    const delayedRes = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_delayed_001",
      event_type: "payment.delayed_settled",
      billing_account_id: "ba_lifecycle_bob",
      original_invoice_id: failRes.invoice?.invoice_id ?? "",
      plan_id: "team",
      billing_cycle: "monthly",
      billable_seats: 2,
      occurred_at: "2026-12-06T10:30:00.000Z",
      signature: makeSig("wh_delayed_001"),
    });
    expect(delayedRes.status).toBe("out_of_order_reconciled");
    expect(delayedRes.subscription.status).toBe("active");
    expect(delayedRes.invoice?.status).toBe("delayed_settled");
    expect(delayedRes.invoice?.cash_collected_cny).toBe(138); // 69 * 2

    // seat.changed without billing_admin_confirmed MUST fail with 403 BILLING_CONFIRMATION_REQUIRED
    try {
      sandbox.processSandboxWebhook({
        webhook_event_id: "wh_seat_unconfirmed",
        event_type: "seat.changed",
        billing_account_id: "ba_lifecycle_bob",
        billable_seats: 3,
        occurred_at: "2026-12-06T12:00:00.000Z",
        signature: makeSig("wh_seat_unconfirmed"),
      });
      expect.unreachable("Unconfirmed seat increase should throw 403");
    } catch (err) {
      expect((err as BcBillingSandboxError).code).toBe(
        BC_BILLING_ERROR_CODES.BILLING_CONFIRMATION_REQUIRED,
      );
      expect((err as BcBillingSandboxError).httpStatus).toBe(403);
    }

    // seat.changed WITH billing_admin_confirmed succeeds & bills incremental seat (¥69)
    const seatOk = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_seat_confirmed",
      event_type: "seat.changed",
      billing_account_id: "ba_lifecycle_bob",
      billable_seats: 3,
      billing_admin_confirmed: true,
      confirmed_by_actor_id: "actor_bob",
      occurred_at: "2026-12-06T12:05:00.000Z",
      signature: makeSig("wh_seat_confirmed"),
    });
    expect(seatOk.subscription.billable_seats).toBe(3);
    expect(seatOk.subscription.quota_limit_units).toBe(4500);
    expect(seatOk.invoice?.invoice_kind).toBe("seat_addition");
    expect(seatOk.invoice?.cash_collected_cny).toBe(69);

    // Downgrade team -> free retains read/export & safety controls without deleting data
    const downRes = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_downgrade_001",
      event_type: "subscription.downgraded",
      billing_account_id: "ba_lifecycle_bob",
      plan_id: "free",
      occurred_at: "2026-12-06T13:00:00.000Z",
      signature: makeSig("wh_downgrade_001"),
    });
    expect(downRes.subscription.plan_id).toBe("free");
    expect(downRes.subscription.status).toBe("downgraded");
    expect(downRes.subscription.retention_window_ends_at).not.toBeNull();
    expect(
      sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_lifecycle_bob",
        action: "export_account_data",
      }).allowed,
    ).toBe(true);

    // Upgrade free -> pro immediately restores higher quota ceiling
    const upRes = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_upgrade_001",
      event_type: "subscription.upgraded",
      billing_account_id: "ba_lifecycle_bob",
      plan_id: "pro",
      billing_cycle: "monthly",
      billable_seats: 1,
      occurred_at: "2026-12-06T14:00:00.000Z",
      signature: makeSig("wh_upgrade_001"),
    });
    expect(upRes.subscription.plan_id).toBe("pro");
    expect(upRes.subscription.status).toBe("active");
    expect(upRes.subscription.quota_limit_units).toBe(1000);

    // Out-of-order delayed_settled arriving AFTER a newer cancellation MUST NOT resurrect canceled_retention!
    const cancelRes = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_cancel_bob",
      event_type: "subscription.canceled",
      billing_account_id: "ba_lifecycle_bob",
      occurred_at: "2026-12-06T16:00:00.000Z",
      signature: makeSig("wh_cancel_bob"),
    });
    expect(cancelRes.subscription.status).toBe("canceled_retention");

    const staleDelayed = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_stale_delayed_after_cancel",
      event_type: "payment.delayed_settled",
      billing_account_id: "ba_lifecycle_bob",
      plan_id: "pro",
      billing_cycle: "monthly",
      billable_seats: 1,
      occurred_at: "2026-12-06T15:00:00.000Z",
      signature: makeSig("wh_stale_delayed_after_cancel"),
    });
    expect(staleDelayed.status).toBe("out_of_order_reconciled");
    expect(staleDelayed.subscription.status).toBe("canceled_retention");

    // 5d. Trial expiry: zero auto-charge, pauses paid metered quota, retains safety & export!
    sandbox.createSandboxSubscription({
      billing_account_id: "ba_trial_carol",
      owner_actor_id: "actor_carol",
      account_kind: "personal",
      plan_id: "pro",
      billing_cycle: "none",
      status: "trialing",
      trial_quota_limit_units: 300,
    });
    const trialExp = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_trial_exp_carol",
      event_type: "trial.expired",
      billing_account_id: "ba_trial_carol",
      occurred_at: "2026-12-20T08:00:00.000Z",
      signature: makeSig("wh_trial_exp_carol"),
    });
    expect(trialExp.subscription.status).toBe("expired");
    expect(trialExp.invoice).toBeNull(); // NEVER auto-charges on trial expiry!
    expect(trialExp.subscription.retention_window_ends_at).not.toBeNull();
    expect(() =>
      sandbox.assertActionAllowedUnderPlan({
        billing_account_id: "ba_trial_carol",
        action: "new_metered_cloud_task",
      }),
    ).toThrowError(BcBillingSandboxError);
    for (const safetyAction of ALWAYS_ALLOWED_SAFETY_ACTIONS) {
      expect(
        sandbox.assertActionAllowedUnderPlan({
          billing_account_id: "ba_trial_carol",
          action: safetyAction,
        }).allowed,
      ).toBe(true);
    }
  });

  it("6. computes exact §8.3 contribution margin (no double-deduction of free subsidy, BYOK excluded, unknown rates preserved as null) and cross-checks docs/botcamp/BC10/unit-cost-model.csv", () => {
    // 6a. Exact math test with verified known inputs + BYOK exclusion + Free subsidy non-double-deduction
    const exactKnown = computePeriodContribution({
      period_key: "2026-12",
      scenario_id: "unit_math_check",
      is_sandbox: true,
      evidence_scope: "E1",
      unallocated_shared_variable_cost: {
        actual_cny: 10,
        valuation_basis: "verified_actual_invoice",
      },
      accounts: [
        {
          account_id: "free_1",
          plan_id: "free",
          billing_cycle: "none",
          cash_collected_cny: 0,
          tax: { actual_cny: 0, valuation_basis: "verified_actual_invoice" },
          variable_costs: {
            platform_paid_model_cost: { actual_cny: 0, valuation_basis: "verified_actual_invoice" },
            compute_cost: { actual_cny: 5, valuation_basis: "verified_actual_invoice" },
            storage_cost: { actual_cny: 2, valuation_basis: "verified_actual_invoice" },
            distribution_cdn_cost: { actual_cny: 1, valuation_basis: "verified_actual_invoice" },
            payment_channel_fee: { actual_cny: 0, valuation_basis: "verified_actual_invoice" },
            support_labor_cost: { actual_cny: 2, valuation_basis: "verified_actual_invoice" },
            retry_and_failure_cost: { actual_cny: 0, valuation_basis: "verified_actual_invoice" },
            backup_and_monitoring_cost: { actual_cny: 0, valuation_basis: "verified_actual_invoice" },
            export_egress_cost: { actual_cny: 0, valuation_basis: "verified_actual_invoice" },
          },
          user_direct_byok_spend: {
            amount_cny: 500,
            visibility: "user_reported_estimate",
          },
        },
        {
          account_id: "pro_annual_1",
          plan_id: "pro",
          billing_cycle: "annual",
          cash_collected_cny: 390,
          discount_cny: 30,
          refund_cny: 0,
          tax: { actual_cny: 1.8, valuation_basis: "verified_actual_invoice" },
          variable_costs: {
            platform_paid_model_cost: { actual_cny: 0, valuation_basis: "verified_actual_invoice" },
            compute_cost: { actual_cny: 4, valuation_basis: "verified_actual_invoice" },
            storage_cost: { actual_cny: 1, valuation_basis: "verified_actual_invoice" },
            distribution_cdn_cost: { actual_cny: 1, valuation_basis: "verified_actual_invoice" },
            payment_channel_fee: { actual_cny: 0.5, valuation_basis: "verified_actual_invoice" },
            support_labor_cost: { actual_cny: 1.5, valuation_basis: "verified_actual_invoice" },
            retry_and_failure_cost: { actual_cny: 0.5, valuation_basis: "verified_actual_invoice" },
            backup_and_monitoring_cost: { actual_cny: 0.5, valuation_basis: "verified_actual_invoice" },
            export_egress_cost: { actual_cny: 1, valuation_basis: "verified_actual_invoice" },
          },
          user_direct_byok_spend: {
            amount_cny: 1000,
            visibility: "user_reported_estimate",
          },
        },
      ],
    });

    // Annual cash = 390 - 30 = 360; Amortized monthly = 360 / 12 = 30
    expect(exactKnown.platform_cash_inflow_cny).toBe(360);
    expect(exactKnown.platform_amortized_net_revenue_cny).toBe(30);
    // Paid var cost = 10, Free var cost (subsidy) = 10, Shared var cost = 10
    // Platform contribution = 30 - (10 + 10) - 10 = 0 (Free subsidy is NOT subtracted twice!)
    expect(exactKnown.paid_accounts_variable_cost_actual_cny).toBe(10);
    expect(exactKnown.free_accounts_variable_cost_actual_cny).toBe(10);
    expect(exactKnown.free_tier_subsidy_cny).toBe(10);
    expect(exactKnown.free_subsidy_double_deducted).toBe(false);
    expect(exactKnown.all_accounts_variable_cost_actual_cny).toBe(20);
    expect(exactKnown.platform_period_contribution_actual_cny).toBe(0);
    // BYOK ¥1500 surfaced separately and strictly excluded from BotCamp revenue & cost!
    expect(
      exactKnown.external_user_direct_byok_spend_summary
        .reported_estimate_total_cny,
    ).toBe(1500);
    expect(
      exactKnown.external_user_direct_byok_spend_summary
        .excluded_from_botcamp_revenue_and_cost,
    ).toBe(true);
    // Sandbox is NEVER verified profitability, and LTV/CAC are NOT fabricated
    expect(exactKnown.profitability_verified).toBe(false);
    expect(exactKnown.ltv_computable).toBe(false);
    expect(exactKnown.cac_computable).toBe(false);
    expect(exactKnown.fixed_costs_separate_note.is_net_profit).toBe(false);

    // 6b. Mandatory 4-scenario models & Scale-up Gate
    const scenarios = buildMandatoryFourScenarioContributionModels("2026-12");
    expect(scenarios.map((s) => s.scenario_id)).toEqual([
      "normal_usage",
      "maxed_plan_quota",
      "viral_public_content_forwarding",
      "bulk_migration_or_export",
    ]);

    for (const sc of scenarios) {
      expect(sc.is_sandbox).toBe(true);
      expect(sc.revenue_recognition_class).toBe(
        SANDBOX_REVENUE_RECOGNITION_CLASS,
      );
      expect(sc.platform_period_contribution_actual_cny).toBeNull();
      expect(sc.unknown_actual_cost_fields.length).toBeGreaterThan(0);
      expect(sc.profitability_verified).toBe(false);
      expect(sc.free_subsidy_double_deducted).toBe(false);
    }

    // Maxed plan quota surfaces negative sensitivity margin on Pro Annual (-¥5.00) and triggers hold_controlled_pilot gate
    const maxedScenario = scenarios.find(
      (s) => s.scenario_id === "maxed_plan_quota",
    );
    expect(maxedScenario).toBeDefined();
    if (maxedScenario !== undefined) {
      const proAnnualMaxed = maxedScenario.account_contributions.find(
        (a) => a.account_id === "acct_pro_annual_maxed",
      );
      expect(proAnnualMaxed?.cash_inflow_cny).toBe(390);
      expect(proAnnualMaxed?.amortized_net_revenue_cny).toBe(32.5);
      expect(proAnnualMaxed?.account_period_contribution_sensitivity_cny).toBe(
        -5,
      );

      const gate = evaluatePilotScaleUpGate(maxedScenario, {
        subsidy_budget_cap_cny: 100,
        reconciliation_ok: true,
        safety_controls_healthy: true,
      });
      expect(gate.decision).toBe("hold_controlled_pilot");
      expect(gate.auto_scale_authorized).toBe(false);
      expect(gate.negative_contribution_accounts).toContain(
        "acct_pro_annual_maxed",
      );
    }

    // 6c. Cross-check docs/botcamp/BC10/unit-cost-model.csv against buildMandatoryFourScenarioContributionModels()!
    const csvPath = path.resolve(
      process.cwd(),
      "docs/botcamp/BC10/unit-cost-model.csv",
    );
    const csvRaw = fs.readFileSync(csvPath, "utf8").trim();
    const lines = csvRaw.split(/\r?\n/);
    const header = parseCsvLine(lines[0] ?? "");
    const idx = (col: string): number => {
      const i = header.indexOf(col);
      expect(i, `Missing CSV column "${col}"`).toBeGreaterThanOrEqual(0);
      return i;
    };

    const rows = lines.slice(1).map((line) => parseCsvLine(line));
    expect(rows.length).toBe(21); // 17 account rows + 4 platform_aggregate rows

    for (const row of rows) {
      expect(row.length).toBe(header.length);
      expect(row[idx("revenue_recognition_class")]).toBe(
        SANDBOX_REVENUE_RECOGNITION_CLASS,
      );
      expect(row[idx("tax_actual_cny")]).toBe("unknown");
      expect(row[idx("payment_channel_fee_actual_cny")]).toBe("unknown");
      expect(row[idx("total_variable_cost_actual_cny")]).toBe("unknown");
      expect(row[idx("profitability_verified")]).toBe("false");
      expect(row[idx("free_subsidy_double_deducted")]).toBe("false");
    }

    // Verify every scenario's platform_aggregate row matches the TS engine to the exact cent!
    for (const sc of scenarios) {
      const aggRow = rows.find(
        (r) =>
          r[idx("scenario_id")] === sc.scenario_id &&
          r[idx("row_kind")] === "platform_aggregate",
      );
      expect(aggRow, `Missing platform_aggregate row for ${sc.scenario_id}`).toBeDefined();
      if (aggRow !== undefined) {
        expect(Number(aggRow[idx("cash_inflow_cny")])).toBe(
          sc.platform_cash_inflow_cny,
        );
        expect(Number(aggRow[idx("amortized_net_revenue_cny")])).toBe(
          sc.platform_amortized_net_revenue_cny,
        );
        expect(Number(aggRow[idx("free_tier_subsidy_breakdown_cny")])).toBe(
          sc.free_tier_subsidy_cny,
        );
        expect(
          Number(aggRow[idx("unallocated_shared_variable_cost_sensitivity_cny")]),
        ).toBe(sc.unallocated_shared_variable_cost_sensitivity_cny);
        expect(aggRow[idx("platform_period_contribution_actual_cny")]).toBe(
          "unknown",
        );
        expect(
          Number(aggRow[idx("platform_period_contribution_sensitivity_cny")]),
        ).toBe(sc.platform_period_contribution_sensitivity_cny);
      }

      for (const acct of sc.account_contributions) {
        const acctRow = rows.find(
          (r) =>
            r[idx("scenario_id")] === sc.scenario_id &&
            r[idx("row_kind")] === "account" &&
            r[idx("account_id")] === acct.account_id,
        );
        expect(acctRow, `Missing account row ${acct.account_id}`).toBeDefined();
        if (acctRow !== undefined) {
          expect(Number(acctRow[idx("cash_inflow_cny")])).toBe(
            acct.cash_inflow_cny,
          );
          expect(Number(acctRow[idx("amortized_net_revenue_cny")])).toBe(
            acct.amortized_net_revenue_cny,
          );
          expect(Number(acctRow[idx("total_variable_cost_sensitivity_cny")])).toBe(
            acct.variable_cost_sensitivity_cny,
          );
          expect(acctRow[idx("account_period_contribution_actual_cny")]).toBe(
            "unknown",
          );
          expect(
            Number(acctRow[idx("account_period_contribution_sensitivity_cny")]),
          ).toBe(acct.account_period_contribution_sensitivity_cny);
        }
      }
    }
  });

  it("7. enforces SQLite DB-level sandbox CHECK constraints, supports cancel-release & settlement correction, Team annual amortization, and all 4 billing modes", () => {
    const { db, sandbox } = createSandbox();

    // DB-level CHECK constraints prevent non-sandbox or E4 revenue classification even via raw SQL!
    expect(() =>
      db
        .prepare(
          `INSERT INTO bc_sandbox_subscriptions (
            subscription_id, billing_account_id, owner_actor_id, account_kind,
            plan_id, billing_cycle, status, billable_seats, price_status,
            is_sandbox, revenue_recognition_class, created_at, updated_at
          ) VALUES (
            'sub_illegal', 'ba_illegal', 'actor_x', 'personal',
            'pro', 'monthly', 'active', 1, 'unvalidated_hypothesis',
            0, 'sandbox_test_non_revenue', '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z'
          )`,
        )
        .run(),
    ).toThrowError();

    expect(() =>
      db
        .prepare(
          `INSERT INTO bc_sandbox_subscriptions (
            subscription_id, billing_account_id, owner_actor_id, account_kind,
            plan_id, billing_cycle, status, billable_seats, price_status,
            is_sandbox, revenue_recognition_class, created_at, updated_at
          ) VALUES (
            'sub_illegal_class', 'ba_illegal_2', 'actor_x', 'personal',
            'pro', 'monthly', 'active', 1, 'unvalidated_hypothesis',
            1, 'external_verified_revenue', '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z'
          )`,
        )
        .run(),
    ).toThrowError();

    // Team Annual 3 seats checkout => ¥2070 cash, ¥172.50/mo amortized
    const teamCheckout = sandbox.processSandboxWebhook({
      webhook_event_id: "wh_team_annual_3seats",
      event_type: "checkout.succeeded",
      billing_account_id: "ba_team_annual",
      owner_actor_id: "actor_owner",
      account_kind: "team",
      plan_id: "team",
      billing_cycle: "annual",
      billable_seats: 3,
      occurred_at: "2026-12-06T08:00:00.000Z",
    });
    expect(teamCheckout.invoice?.cash_collected_cny).toBe(2070);
    expect(teamCheckout.invoice?.monthly_recognized_revenue_cny).toBe(172.5);
    expect(teamCheckout.subscription.quota_limit_units).toBe(4500);
    expect(teamCheckout.subscription.storage_limit_gb).toBe(90);
    expect(teamCheckout.subscription.public_distribution_limit_gb).toBe(300);

    // Team features require NO Pro stacking
    const teamActionCheck = sandbox.assertActionAllowedUnderPlan({
      billing_account_id: "ba_team_annual",
      action: "new_metered_cloud_task",
      requested_units: 100,
    });
    expect(teamActionCheck.allowed).toBe(true);
    expect(teamActionCheck.requires_pro_stacking).toBe(false);

    // not_applicable and no_platform_charge modes
    const naRes = sandbox.reserveQuota({
      idempotency_key: "res_na_1",
      billing_account_id: "ba_team_annual",
      actor_id: "actor_owner",
      metric_kind: "cloud_metered_units",
      billing_mode: "not_applicable",
      quantity: 10,
    });
    expect(naRes.reservation.vendor_cost_visibility).toBe("not_applicable");
    expect(naRes.reservation.estimated_total_cost_cny).toBe(0);
    expect(naRes.reservation.total_cost_known).toBe(true);

    const npcRes = sandbox.reserveQuota({
      idempotency_key: "res_npc_1",
      billing_account_id: "ba_team_annual",
      actor_id: "actor_owner",
      metric_kind: "cloud_metered_units",
      billing_mode: "no_platform_charge",
      quantity: 10,
    });
    expect(npcRes.reservation.vendor_cost_visibility).toBe("no_vendor_charge");
    expect(npcRes.reservation.estimated_total_cost_cny).toBe(0);

    // Cancel release + settlement correction
    const cancelTarget = sandbox.reserveQuota({
      idempotency_key: "res_cancel_target",
      billing_account_id: "ba_team_annual",
      actor_id: "actor_owner",
      metric_kind: "cloud_metered_units",
      billing_mode: "platform_metered",
      quantity: 200,
    });
    const canceled = sandbox.releaseQuotaOnFailure({
      reservation_id: cancelTarget.reservation.reservation_id,
      reason: "task_canceled",
    });
    expect(canceled.status).toBe("released_canceled");
    expect(sandbox.getSubscription("ba_team_annual")?.reserved_units).toBe(0);

    const corrTarget = sandbox.reserveQuota({
      idempotency_key: "res_corr_target",
      billing_account_id: "ba_team_annual",
      actor_id: "actor_owner",
      metric_kind: "cloud_metered_units",
      billing_mode: "platform_metered",
      quantity: 300,
    });
    sandbox.settleQuota({
      reservation_id: corrTarget.reservation.reservation_id,
      actual_quantity: 280,
    });
    expect(sandbox.getSubscription("ba_team_annual")?.used_units).toBe(280);

    const corrected = sandbox.correctQuotaSettlement({
      reservation_id: corrTarget.reservation.reservation_id,
      corrected_quantity: 150,
      reason: "Reconciled duplicate retry chargeback",
    });
    expect(corrected.status).toBe("corrected");
    expect(corrected.settled_quantity).toBe(150);
    expect(sandbox.getSubscription("ba_team_annual")?.used_units).toBe(150);

    // Verify audit events persist after hitting 100% cap
    const freeSub = sandbox.createSandboxSubscription({
      billing_account_id: "ba_audit_check",
      owner_actor_id: "actor_audit",
      account_kind: "personal",
      plan_id: "free",
    });
    expect(freeSub.quota_limit_units).toBe(100);
    expect(() =>
      sandbox.reserveQuota({
        idempotency_key: "res_over_immediately",
        billing_account_id: "ba_audit_check",
        actor_id: "actor_audit",
        metric_kind: "cloud_metered_units",
        billing_mode: "platform_metered",
        quantity: 120,
      }),
    ).toThrowError(BcBillingSandboxError);
    expect(
      sandbox
        .listQuotaEvents("ba_audit_check")
        .some((e) => e.event_kind === "quota_paused_100pct"),
    ).toBe(true);

    // Team seat removal reduces billable count cleanly
    sandbox.addTeamMemberWithSeatGuard({
      team_id: "team_annual_1",
      billing_account_id: "ba_team_annual",
      actor_id: "actor_owner",
      actor_kind: "human",
      role: "owner",
      billing_admin_confirmed: true,
      confirmed_by_actor_id: "actor_owner",
    });
    sandbox.addTeamMemberWithSeatGuard({
      team_id: "team_annual_1",
      billing_account_id: "ba_team_annual",
      actor_id: "actor_member_2",
      actor_kind: "human",
      role: "member",
      billing_admin_confirmed: true,
      confirmed_by_actor_id: "actor_owner",
    });
    expect(sandbox.computeTeamSeats("team_annual_1").billable_seat_count).toBe(2);
    const afterRemove = sandbox.removeTeamMember({
      team_id: "team_annual_1",
      actor_id: "actor_member_2",
    });
    expect(afterRemove.billable_seat_count).toBe(1);
    expect(afterRemove.excluded_inactive_count).toBe(1);
  });
});
