import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  BotCampTelemetryLedger,
  FORBIDDEN_TELEMETRY_KEYS,
  TELEMETRY_EVENT_NAMES,
  TELEMETRY_SCHEMA_VERSION,
  TelemetryPrivacyViolationError,
  TelemetryService,
  TelemetryValidationError,
  pseudonymizeSubjectId,
} from "../services/api/src/bc-telemetry.js";

const openDatabases: DatabaseSync[] = [];

function createMemoryDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

describe("BC02 Telemetry Contract, Privacy Guard, Integrity & Core Metrics", () => {
  it("attaches idempotently to SQLite, exports TelemetryService alias, and reconstructs a full user action -> event chain", () => {
    const db = createMemoryDb();
    const fixedNow = () => new Date("2026-11-20T12:00:00.000Z");

    // Re-attaching twice to the same DatabaseSync must be completely idempotent
    const ledgerA = new BotCampTelemetryLedger(db, {
      pseudonymSalt: "test-salt-bc02",
      defaultEnvironment: "saas_prod",
      now: fixedNow,
    });
    const ledger = new TelemetryService(db, {
      pseudonymSalt: "test-salt-bc02",
      defaultEnvironment: "saas_prod",
      now: fixedNow,
    });
    expect(ledgerA).toBeInstanceOf(BotCampTelemetryLedger);

    const alice = ledger.pseudonymizeSubject("actor_alice_001");
    const bob = ledger.pseudonymizeSubject("actor_bob_002");
    expect(alice).toMatch(/^psid_[0-9a-f]{64}$/);
    expect(alice).toBe(pseudonymizeSubjectId("actor_alice_001", "test-salt-bc02"));
    expect(alice).not.toBe(bob);

    const correlationId = "corr_action_chain_001";

    // Full user action sequence: onboarding -> submit -> accept -> complete -> confirm -> handoff -> share -> open -> collab -> usage
    ledger.recordEvent({
      event_name: "onboarding.step",
      occurred_at: "2026-11-20T10:00:00.000Z",
      received_at: "2026-11-20T10:00:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: alice,
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "onboarding",
      object_id: "onb_alice_1",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "onb:setup_started",
      correlation_id: correlationId,
      cohort_vendor: "antigravity",
      cohort_os: "macos",
      cohort_device: "desktop",
      properties: { step: "setup_started" },
    });

    ledger.recordEvent({
      event_name: "task.submitted",
      occurred_at: "2026-11-20T10:02:00.000Z",
      received_at: "2026-11-20T10:02:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: alice,
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "task",
      object_id: "task_chain_1",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "submit:task_chain_1",
      correlation_id: correlationId,
      cohort_vendor: "antigravity",
      cohort_os: "macos",
      cohort_device: "desktop",
      properties: { attempt_no: 1 },
    });

    ledger.recordEvent({
      event_name: "task.accepted",
      occurred_at: "2026-11-20T10:02:02.000Z",
      received_at: "2026-11-20T10:02:02.500Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: alice,
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "task",
      object_id: "task_chain_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "accept:task_chain_1",
      correlation_id: correlationId,
      cohort_vendor: "antigravity",
      cohort_os: "macos",
      cohort_device: "desktop",
      properties: { billing_mode: "no_platform_charge" },
    });

    ledger.recordEvent({
      event_name: "task_completed",
      occurred_at: "2026-11-20T10:03:00.000Z",
      received_at: "2026-11-20T10:03:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: alice,
      source_actor_kind: "system",
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "task",
      object_id: "task_chain_1",
      outcome: "succeeded",
      source: "runner",
      logical_dedup_key: "complete:task_chain_1",
      correlation_id: correlationId,
      cohort_vendor: "antigravity",
      cohort_os: "macos",
      cohort_device: "desktop",
      properties: { artifact_version_id: "art_v1", input_tokens: 420, output_tokens: 180 },
    });

    const usageRes = ledger.recordUsageEvent({
      occurred_at: "2026-11-20T10:03:05.000Z",
      received_at: "2026-11-20T10:03:06.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: alice,
      space_domain: "team",
      space_id: "space_team_alpha",
      billing_account_id: null,
      billing_mode: "external_unobserved",
      resource_kind: "tokens",
      quantity: null,
      unit: "tokens",
      cost_status: "external_unobserved",
      reconciliation_ref: "runner_job_chain_1",
      logical_dedup_key: "usage:task_chain_1",
      object_id: "task_chain_1",
      correlation_id: correlationId,
    });
    expect(usageRes.inserted).toBe(true);
    expect(usageRes.telemetry_event?.event_name).toBe("usage.recorded");

    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-20T10:04:00.000Z",
      received_at: "2026-11-20T10:04:00.500Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: alice,
      source_actor_kind: "human",
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "task",
      object_id: "task_chain_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "confirm:task_chain_1",
      correlation_id: correlationId,
      cohort_vendor: "antigravity",
      cohort_os: "macos",
      cohort_device: "desktop",
      properties: {
        confirmation_method: "human_acceptance",
        artifact_version_id: "art_v1",
      },
    });

    ledger.recordEvent({
      event_name: "handoff.created",
      occurred_at: "2026-11-20T10:05:00.000Z",
      received_at: "2026-11-20T10:05:00.200Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: alice,
      source_actor_kind: "human",
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "handoff",
      object_id: "handoff_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "handoff:1",
      correlation_id: correlationId,
      properties: {
        source_task_id: "task_chain_1",
        artifact_version_id: "art_v1",
        delegation_depth: 1,
      },
    });

    ledger.recordEvent({
      event_name: "share.created",
      occurred_at: "2026-11-20T10:06:00.000Z",
      received_at: "2026-11-20T10:06:00.100Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: alice,
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "share",
      object_id: "share_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "share:create:1",
      correlation_id: correlationId,
      properties: { visibility: "team_scoped" },
    });

    ledger.recordEvent({
      event_name: "share.opened",
      occurred_at: "2026-11-20T10:07:00.000Z",
      received_at: "2026-11-20T10:07:00.300Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: bob,
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "share",
      object_id: "share_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "share:open:1:bob",
      correlation_id: correlationId,
      properties: { resulted_in_signup: false },
    });

    ledger.recordEvent({
      event_name: "invite.collaboration_completed",
      occurred_at: "2026-11-20T10:09:00.000Z",
      received_at: "2026-11-20T10:09:00.200Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: bob,
      source_actor_kind: "human",
      space_domain: "team",
      space_id: "space_team_alpha",
      object_type: "share",
      object_id: "share_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "collab:share_1:bob",
      correlation_id: correlationId,
      properties: { collaboration_action: "comment_after_view" },
    });

    const chain = ledger.reconstructActionChain({
      correlation_id: correlationId,
    });
    expect(chain.total_events).toBe(10);
    expect(chain.arrival_order_matched_causal_order).toBe(true);
    expect(chain.distinct_event_names).toEqual([
      "onboarding.step",
      "task.submitted",
      "task.accepted",
      "task_completed",
      "usage.recorded",
      "outcome_confirmed",
      "handoff.created",
      "share.created",
      "share.opened",
      "invite.collaboration_completed",
    ]);

    const integrity = ledger.inspectEventIntegrity();
    expect(integrity.healthy).toBe(true);
    expect(integrity.missing_prerequisites).toHaveLength(0);
    expect(integrity.out_of_order_events).toHaveLength(0);
    expect(integrity.task_submission_reconciliation.diverged).toBe(false);
  });

  it("strictly excludes is_synthetic, is_internal, test, sandbox, and local_dev events from real KPI denominators", () => {
    const db = createMemoryDb();
    const ledger = new BotCampTelemetryLedger(db, {
      pseudonymSalt: "salt-isolation",
      now: () => new Date("2026-11-25T00:00:00.000Z"),
    });

    const realUser = ledger.pseudonymizeSubject("real_human_1");
    const demoUser = ledger.pseudonymizeSubject("seeded_demo_1");
    const staffUser = ledger.pseudonymizeSubject("internal_dev_1");
    const testUser = ledger.pseudonymizeSubject("automated_test_1");
    const sandboxUser = ledger.pseudonymizeSubject("sandbox_buyer_1");
    const localDevUser = ledger.pseudonymizeSubject("local_dev_1");

    // 1 real human user in saas_prod
    ledger.recordEvent({
      event_name: "task.submitted",
      occurred_at: "2026-11-22T10:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: realUser,
      space_domain: "personal",
      space_id: "sp_real_1",
      object_type: "task",
      object_id: "t_real_1",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "sub:t_real_1",
    });
    ledger.recordEvent({
      event_name: "task.accepted",
      occurred_at: "2026-11-22T10:00:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: realUser,
      space_domain: "personal",
      space_id: "sp_real_1",
      object_type: "task",
      object_id: "t_real_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "acc:t_real_1",
    });
    ledger.recordEvent({
      event_name: "task_completed",
      occurred_at: "2026-11-22T10:01:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: realUser,
      source_actor_kind: "system",
      space_domain: "personal",
      space_id: "sp_real_1",
      object_type: "task",
      object_id: "t_real_1",
      outcome: "succeeded",
      source: "runner",
      logical_dedup_key: "cmp:t_real_1",
    });
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-22T10:02:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: realUser,
      source_actor_kind: "human",
      space_domain: "personal",
      space_id: "sp_real_1",
      object_type: "task",
      object_id: "t_real_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_real_1",
    });

    // Synthetic seeded demo traffic in saas_prod -> MUST be excluded!
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-22T11:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: true,
      subject_pseudonym_id: demoUser,
      source_actor_kind: "human",
      space_domain: "personal",
      space_id: "sp_demo",
      object_type: "task",
      object_id: "t_demo_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_demo_1",
    });

    // Internal staff traffic in saas_prod -> MUST be excluded!
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-22T11:05:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      is_internal: true,
      subject_pseudonym_id: staffUser,
      source_actor_kind: "human",
      space_domain: "team",
      space_id: "sp_staff",
      object_type: "task",
      object_id: "t_staff_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_staff_1",
    });

    // Test environment traffic (even with is_synthetic: false!) -> MUST be excluded!
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-22T11:10:00.000Z",
      environment: "test",
      is_synthetic: false,
      subject_pseudonym_id: testUser,
      source_actor_kind: "human",
      space_domain: "personal",
      space_id: "sp_test",
      object_type: "task",
      object_id: "t_test_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_test_1",
    });

    // Local dev traffic -> MUST be excluded!
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-22T11:15:00.000Z",
      environment: "local_dev",
      is_synthetic: false,
      subject_pseudonym_id: localDevUser,
      source_actor_kind: "human",
      space_domain: "personal",
      space_id: "sp_dev",
      object_type: "task",
      object_id: "t_dev_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_dev_1",
    });

    // Sandbox payment revenue -> MUST NOT enter real gross_revenue_cents!
    ledger.recordUsageEvent({
      occurred_at: "2026-11-22T12:00:00.000Z",
      environment: "sandbox",
      is_synthetic: false,
      subject_pseudonym_id: sandboxUser,
      space_domain: "team",
      space_id: "sp_sandbox",
      billing_account_id: "acct_sandbox_1",
      billing_mode: "platform_metered",
      resource_kind: "payment_revenue_cents",
      quantity: 69000,
      unit: "cny_cents",
      cost_status: "reconciled",
      reconciliation_ref: "sandbox_pay_001",
      logical_dedup_key: "pay:sandbox:1",
    });

    const metrics = ledger.computeCoreMetrics({
      as_of: "2026-11-25T00:00:00.000Z",
    });

    expect(metrics.included_real_events).toBe(4);
    expect(metrics.excluded_traffic.synthetic_events).toBe(1);
    expect(metrics.excluded_traffic.internal_events).toBe(1);
    expect(metrics.excluded_traffic.non_kpi_environment_events).toBe(3); // test, local_dev, sandbox usage envelope
    expect(metrics.excluded_traffic.total_excluded_events).toBe(5);

    expect(metrics.weekly_effective_delivery_users.effective_delivery_users).toBe(1);
    expect(metrics.weekly_effective_delivery_users.confirmed_outcomes_count).toBe(1);
    expect(metrics.end_to_end_delivery_rate.mature_denominator).toBe(1);
    expect(metrics.business_and_reliability.gross_revenue_cents).toBe(0);
    expect(
      metrics.business_and_reliability.excluded_sandbox_or_synthetic_usage_events,
    ).toBe(1);
  });

  it("deduplicates 50x duplicate submissions of the same logical_dedup_key so each logical action counts exactly once", () => {
    const db = createMemoryDb();
    const ledger = new BotCampTelemetryLedger(db, {
      pseudonymSalt: "salt-dedup",
    });

    const user = ledger.pseudonymizeSubject("user_retry_50");
    let insertedCount = 0;
    let duplicateCount = 0;
    let firstEventId = "";

    for (let i = 0; i < 50; i += 1) {
      const res = ledger.recordEvent({
        event_id: `retry_evt_${String(i)}`,
        event_name: "outcome_confirmed",
        occurred_at: "2026-11-20T09:00:00.000Z",
        received_at: `2026-11-20T09:00:${String(i).padStart(2, "0")}.000Z`,
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: user,
        source_actor_kind: "human",
        space_domain: "personal",
        space_id: "sp_retry",
        object_type: "task",
        object_id: "task_retry_1",
        outcome: "succeeded",
        source: i % 2 === 0 ? "client" : "server",
        logical_dedup_key: "confirm:task_retry_1:v1",
      });
      if (res.inserted) {
        insertedCount += 1;
        firstEventId = res.event.event_id;
        expect(res.duplicate).toBe(false);
      } else {
        duplicateCount += 1;
        expect(res.duplicate).toBe(true);
        expect(res.event.event_id).toBe(firstEventId);
      }
    }

    expect(insertedCount).toBe(1);
    expect(duplicateCount).toBe(49);

    const storedRows = db
      .prepare(`SELECT COUNT(*) AS cnt, duplicate_count FROM bc_telemetry_events`)
      .get() as { readonly cnt: number; readonly duplicate_count: number };
    expect(storedRows.cnt).toBe(1);
    expect(storedRows.duplicate_count).toBe(49);

    // 50x duplicate usage event retries -> counted once
    let usageInserted = 0;
    let usageDuplicates = 0;
    for (let i = 0; i < 50; i += 1) {
      const uRes = ledger.recordUsageEvent({
        usage_event_id: `usage_retry_${String(i)}`,
        occurred_at: "2026-11-20T09:05:00.000Z",
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: user,
        space_domain: "personal",
        space_id: "sp_retry",
        billing_account_id: "acct_pro_1",
        billing_mode: "platform_metered",
        resource_kind: "payment_revenue_cents",
        quantity: 3900,
        unit: "cny_cents",
        cost_status: "reconciled",
        reconciliation_ref: "inv_2026_11_001",
        logical_dedup_key: "invoice:inv_2026_11_001",
      });
      if (uRes.inserted) usageInserted += 1;
      if (uRes.duplicate) usageDuplicates += 1;
    }

    expect(usageInserted).toBe(1);
    expect(usageDuplicates).toBe(49);

    const metrics = ledger.computeCoreMetrics({
      as_of: "2026-11-21T00:00:00.000Z",
    });
    expect(metrics.weekly_effective_delivery_users.confirmed_outcomes_count).toBe(1);
    expect(metrics.business_and_reliability.gross_revenue_cents).toBe(3900);

    const integrity = ledger.inspectEventIntegrity();
    expect(integrity.total_duplicate_deliveries_suppressed).toBeGreaterThanOrEqual(49);
  });

  it("detects out-of-order late events, causal timestamp inversions, missing prerequisites, and client/server count divergence", () => {
    const db = createMemoryDb();
    const ledger = new BotCampTelemetryLedger(db, {
      pseudonymSalt: "salt-integrity",
    });
    const user = ledger.pseudonymizeSubject("user_integrity");

    // 1. Out-of-order late arrival on task_ooo: task.accepted arrives FIRST, task.submitted arrives 10 minutes LATE
    ledger.recordEvent({
      event_name: "task.accepted",
      occurred_at: "2026-11-20T10:00:05.000Z",
      received_at: "2026-11-20T10:00:06.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "task",
      object_id: "task_ooo",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "acc:task_ooo",
    });
    ledger.recordEvent({
      event_name: "task.submitted",
      occurred_at: "2026-11-20T10:00:00.000Z",
      received_at: "2026-11-20T10:10:00.000Z", // 10 min lag > 5 min threshold
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "task",
      object_id: "task_ooo",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "sub:task_ooo",
    });

    // Verify causal chain reconstructs occurred_at order despite late arrival
    const oooChain = ledger.reconstructActionChain({ object_id: "task_ooo" });
    expect(oooChain.arrival_order_matched_causal_order).toBe(false);
    expect(oooChain.events_arrival_order.map((e) => e.event_name)).toEqual([
      "task.accepted",
      "task.submitted",
    ]);
    expect(oooChain.events_causal_order.map((e) => e.event_name)).toEqual([
      "task.submitted",
      "task.accepted",
    ]);

    // 2. Missing prerequisites: orphan outcome_confirmed without task.submitted / task.accepted / task_completed
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-20T11:00:00.000Z",
      received_at: "2026-11-20T11:00:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      source_actor_kind: "human",
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "task",
      object_id: "task_orphan",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:task_orphan",
    });

    // 3. Causal timestamp inversion: task_completed occurred BEFORE task.accepted
    ledger.recordEvent({
      event_name: "task.submitted",
      occurred_at: "2026-11-20T12:00:00.000Z",
      received_at: "2026-11-20T12:00:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "task",
      object_id: "task_inverted",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "sub:task_inverted",
    });
    ledger.recordEvent({
      event_name: "task.accepted",
      occurred_at: "2026-11-20T12:05:00.000Z",
      received_at: "2026-11-20T12:05:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "task",
      object_id: "task_inverted",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "acc:task_inverted",
    });
    ledger.recordEvent({
      event_name: "task_completed",
      occurred_at: "2026-11-20T12:02:00.000Z", // earlier than task.accepted!
      received_at: "2026-11-20T12:05:05.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      source_actor_kind: "system",
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "task",
      object_id: "task_inverted",
      outcome: "succeeded",
      source: "runner",
      logical_dedup_key: "cmp:task_inverted",
    });

    // 4. Client vs Server divergence: client submitted task_dropped_on_wire but server never accepted it,
    // and content.viewed recorded twice by client vs once by server
    ledger.recordEvent({
      event_name: "task.submitted",
      occurred_at: "2026-11-20T13:00:00.000Z",
      received_at: "2026-11-20T13:00:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "task",
      object_id: "task_dropped_on_wire",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "sub:task_dropped_on_wire",
    });
    ledger.recordEvent({
      event_name: "content.viewed",
      occurred_at: "2026-11-20T13:10:00.000Z",
      received_at: "2026-11-20T13:10:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "content",
      object_id: "post_1",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "client:view:post_1",
    });
    ledger.recordEvent({
      event_name: "content.viewed",
      occurred_at: "2026-11-20T13:11:00.000Z",
      received_at: "2026-11-20T13:11:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "content",
      object_id: "post_2",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "client:view:post_2",
    });
    ledger.recordEvent({
      event_name: "content.viewed",
      occurred_at: "2026-11-20T13:10:00.500Z",
      received_at: "2026-11-20T13:10:01.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: user,
      space_domain: "personal",
      space_id: "sp_int",
      object_type: "content",
      object_id: "post_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "server:view:post_1",
    });

    const report = ledger.inspectEventIntegrity();
    expect(report.healthy).toBe(false);

    // Late arrival out-of-order detected on task_ooo (with NO false-positive missing prerequisite!)
    expect(
      report.out_of_order_events.some(
        (i) => i.kind === "late_arrival_out_of_order" && i.object_id === "task_ooo",
      ),
    ).toBe(true);
    expect(
      report.arrival_timing_issues.some(
        (i) => i.kind === "late_arrival" && i.object_id === "task_ooo",
      ),
    ).toBe(true);
    expect(
      report.missing_prerequisites.some((m) => m.object_id === "task_ooo"),
    ).toBe(false);

    // Missing prerequisites detected on task_orphan
    const orphanIssue = report.missing_prerequisites.find(
      (m) => m.object_id === "task_orphan",
    );
    expect(orphanIssue).toBeDefined();
    expect(orphanIssue?.missing_prerequisites).toEqual([
      "task.submitted",
      "task.accepted",
      "task_completed",
    ]);

    // Causal timestamp inversion detected on task_inverted
    expect(
      report.out_of_order_events.some(
        (i) =>
          i.kind === "causal_timestamp_inversion" &&
          i.object_id === "task_inverted",
      ),
    ).toBe(true);

    // Client vs Server reconciliation catches dropped task and content.viewed count drift
    expect(report.task_submission_reconciliation.diverged).toBe(true);
    expect(
      report.task_submission_reconciliation.submitted_without_server_accept,
    ).toEqual(["task_dropped_on_wire"]);

    const viewDiv = report.client_vs_server_divergence.find(
      (d) => d.event_name === "content.viewed",
    );
    expect(viewDiv?.diverged).toBe(true);
    expect(viewDiv?.client_count).toBe(2);
    expect(viewDiv?.server_count).toBe(1);
    expect(viewDiv?.client_only_object_ids).toEqual(["post_2"]);
  });

  it("blocks bot self-evaluation from outcome_confirmed and keeps task_completed strictly separated from outcome_confirmed", () => {
    const db = createMemoryDb();
    const ledger = new BotCampTelemetryLedger(db, {
      pseudonymSalt: "salt-bot-guard",
    });

    const botPsid = ledger.pseudonymizeSubject("bot_coder_1");
    const humanPsid = ledger.pseudonymizeSubject("human_user_1");
    const humanUnconfirmedPsid = ledger.pseudonymizeSubject("human_user_2");

    // 1. Direct bot actor attempting outcome_confirmed -> REJECTED
    expect(() =>
      ledger.recordEvent({
        event_name: "outcome_confirmed",
        occurred_at: "2026-11-20T10:00:00.000Z",
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: botPsid,
        source_actor_kind: "bot",
        space_domain: "personal",
        space_id: "sp_1",
        object_type: "task",
        object_id: "task_bot_eval",
        outcome: "succeeded",
        source: "runner",
        logical_dedup_key: "bot_eval:1",
      }),
    ).toThrowError(TelemetryValidationError);

    try {
      ledger.recordEvent({
        event_name: "outcome_confirmed",
        occurred_at: "2026-11-20T10:00:00.000Z",
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: botPsid,
        source_actor_kind: "bot",
        space_domain: "personal",
        space_id: "sp_1",
        object_type: "task",
        object_id: "task_bot_eval",
        outcome: "succeeded",
        source: "runner",
        logical_dedup_key: "bot_eval:2",
      });
    } catch (err) {
      expect(err).toBeInstanceOf(TelemetryValidationError);
      expect((err as TelemetryValidationError).code).toBe(
        "BOT_SELF_EVAL_FORBIDDEN",
      );
    }

    // 2. Human spoofing bot_self_eval or artifact_opened_only -> REJECTED
    expect(() =>
      ledger.recordEvent({
        event_name: "outcome_confirmed",
        occurred_at: "2026-11-20T10:01:00.000Z",
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: humanPsid,
        source_actor_kind: "human",
        space_domain: "personal",
        space_id: "sp_1",
        object_type: "task",
        object_id: "task_spoof",
        outcome: "succeeded",
        source: "server",
        logical_dedup_key: "spoof:1",
        properties: { confirmation_method: "bot_self_eval" },
      }),
    ).toThrowError(/Bot self-evaluation is forbidden/);

    expect(() =>
      ledger.recordEvent({
        event_name: "outcome_confirmed",
        occurred_at: "2026-11-20T10:01:00.000Z",
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: humanPsid,
        source_actor_kind: "human",
        space_domain: "personal",
        space_id: "sp_1",
        object_type: "task",
        object_id: "task_opened_only",
        outcome: "succeeded",
        source: "client",
        logical_dedup_key: "open_only:1",
        properties: { confirmation_method: "artifact_opened_only" },
      }),
    ).toThrowError(/Opening an artifact is a view signal/);

    // 3. System actor without pre-declared objective_check_spec_id -> REJECTED
    expect(() =>
      ledger.recordEvent({
        event_name: "outcome_confirmed",
        occurred_at: "2026-11-20T10:01:00.000Z",
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: humanPsid,
        source_actor_kind: "system",
        space_domain: "personal",
        space_id: "sp_1",
        object_type: "task",
        object_id: "task_sys_no_spec",
        outcome: "succeeded",
        source: "server",
        logical_dedup_key: "sys_no_spec:1",
      }),
    ).toThrowError(/objective_check_spec_id/);

    // 4. Pre-declared objective check by system IS accepted
    const objectiveRes = ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-20T10:02:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: humanPsid,
      source_actor_kind: "system",
      space_domain: "personal",
      space_id: "sp_1",
      object_type: "task",
      object_id: "task_obj_ok",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "obj_ok:1",
      properties: {
        confirmation_method: "objective_check",
        objective_check_spec_id: "ci_tests_green_v1",
      },
    });
    expect(objectiveRes.inserted).toBe(true);

    // 5. task_completed alone does NOT count toward weekly_effective_delivery_users
    ledger.recordEvent({
      event_name: "task_completed",
      occurred_at: "2026-11-20T10:03:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: humanUnconfirmedPsid,
      source_actor_kind: "bot",
      space_domain: "personal",
      space_id: "sp_2",
      object_type: "task",
      object_id: "task_unconfirmed",
      outcome: "succeeded",
      source: "runner",
      logical_dedup_key: "cmp:task_unconfirmed",
    });

    const metrics = ledger.computeCoreMetrics({
      as_of: "2026-11-21T00:00:00.000Z",
    });
    expect(metrics.weekly_effective_delivery_users.effective_delivery_users).toBe(1);
    expect(
      metrics.weekly_effective_delivery_users.task_completed_only_users_excluded,
    ).toBe(1);
  });

  it("blocks forbidden PII keys, raw message/file content, prompts, and secrets from ever being written into SQLite", () => {
    const db = createMemoryDb();
    const ledger = new BotCampTelemetryLedger(db, {
      pseudonymSalt: "salt-privacy",
    });
    const safeSubject = ledger.pseudonymizeSubject("user_privacy_test");

    const forbiddenCases: readonly {
      readonly label: string;
      readonly mutate: () => void;
    }[] = [
      {
        label: "properties.api_key",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p1",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p1",
            properties: { api_key: "sk-live-secret999999" },
          }),
      },
      {
        label: "properties.message_body",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p2",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p2",
            properties: { message_body: "Confidential merger discussion text" },
          }),
      },
      {
        label: "properties.file_content",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p3",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p3",
            properties: { file_content: "DATABASE_URL=postgres://secret" },
          }),
      },
      {
        label: "properties.system_prompt & prompt",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p4",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p4",
            properties: { system_prompt: "You are a secret agent", prompt: "do x" },
          }),
      },
      {
        label: "properties.body / content / password / token / secret / authorization",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p5",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p5",
            properties: {
              body: "raw",
              content: "raw",
              password: "pw",
              token: "tok",
              secret: "sec",
              authorization: "Basic abc",
            },
          }),
      },
      {
        label: "benign key containing bc_pgrant_ token value",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p6",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p6",
            properties: { diagnostic_ref: "bc_pgrant_topsecret_grant_12345" },
          }),
      },
      {
        label: "benign key containing bc_sess_ session value",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p7",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p7",
            properties: { trace_tag: "bc_sess_sensitive_session_98765" },
          }),
      },
      {
        label: "benign key containing sk- key prefix",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p8",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p8",
            properties: { ref_label: "using sk-proj-abc123456" },
          }),
      },
      {
        label: "raw email passed as subject_pseudonym_id",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: "alice@company.com",
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p9",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p9",
          }),
      },
      {
        label: "oversized free-text string > 256 chars",
        mutate: () =>
          ledger.recordEvent({
            event_name: "task.submitted",
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            object_type: "task",
            object_id: "t_p10",
            outcome: "succeeded",
            source: "client",
            logical_dedup_key: "p10",
            properties: { summary_note: "x".repeat(300) },
          }),
      },
      {
        label: "usage event containing forbidden secret in properties",
        mutate: () =>
          ledger.recordUsageEvent({
            occurred_at: "2026-11-20T10:00:00.000Z",
            environment: "saas_prod",
            is_synthetic: false,
            subject_pseudonym_id: safeSubject,
            space_domain: "personal",
            space_id: "sp_p",
            billing_account_id: "acct_1",
            billing_mode: "platform_metered",
            resource_kind: "tokens",
            quantity: 100,
            unit: "tokens",
            cost_status: "reconciled",
            reconciliation_ref: "rec_1",
            logical_dedup_key: "u_p1",
            properties: { authorization: "Bearer supersecretvalue123" },
          }),
      },
    ];

    for (const testCase of forbiddenCases) {
      let caught: unknown = null;
      try {
        testCase.mutate();
      } catch (err) {
        caught = err;
      }
      expect(caught, `Case "${testCase.label}" must throw`).toBeInstanceOf(
        TelemetryPrivacyViolationError,
      );
      const privErr = caught as TelemetryPrivacyViolationError;
      expect(privErr.code).toBe("TELEMETRY_PRIVACY_VIOLATION");
      expect(privErr.violations.length).toBeGreaterThan(0);
      // Error message itself must never leak secret values
      expect(privErr.message).not.toContain("sk-live-secret999999");
      expect(privErr.message).not.toContain("bc_pgrant_topsecret_grant_12345");
      expect(privErr.message).not.toContain("bc_sess_sensitive_session_98765");
      expect(privErr.message).not.toContain("Confidential merger");
    }

    // Verify ZERO rows persisted in both tables after all blocked attempts
    const eventCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM bc_telemetry_events`).get() as {
        readonly cnt: number;
      }
    ).cnt;
    const usageCount = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM bc_usage_telemetry_events`)
        .get() as { readonly cnt: number }
    ).cnt;
    expect(eventCount).toBe(0);
    expect(usageCount).toBe(0);

    // Safe numeric token counters & benign task-* IDs must NOT trigger false positives
    const cleanRes = ledger.recordEvent({
      event_name: "task_completed",
      occurred_at: "2026-11-20T10:05:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: safeSubject,
      source_actor_kind: "system",
      space_domain: "personal",
      space_id: "sp_p",
      object_type: "task",
      object_id: "task-123",
      outcome: "succeeded",
      source: "runner",
      logical_dedup_key: "clean_numeric_tokens",
      properties: {
        input_tokens: 512,
        output_tokens: 256,
        total_tokens: 768,
        content_id: "post_safe_1",
      },
    });
    expect(cleanRes.inserted).toBe(true);
  });

  it("computes all 8 §7.2 metrics accurately across cohorts, windows, repeat value tracks, collaboration, and unknown costs", () => {
    const db = createMemoryDb();
    const ledger = new BotCampTelemetryLedger(db, {
      pseudonymSalt: "salt-all8",
    });

    const u1 = ledger.pseudonymizeSubject("human_1");
    const u2 = ledger.pseudonymizeSubject("human_2");
    const u3 = ledger.pseudonymizeSubject("human_3");
    const u4 = ledger.pseudonymizeSubject("human_4");
    const u5 = ledger.pseudonymizeSubject("human_5");
    const uContentOnly = ledger.pseudonymizeSubject("human_content_only");
    const uImmature = ledger.pseudonymizeSubject("human_immature_cohort");
    const uExternalCollab = ledger.pseudonymizeSubject("human_external_collab");
    const uClickOnly = ledger.pseudonymizeSubject("human_click_signup_only");

    // -------------------------------------------------------------------------
    // Metric 1 (Onboarding Funnel) + Metric 2 (TTFV) + Metric 6 (Repeat Value Agent)
    // -------------------------------------------------------------------------
    // u1: completes full funnel in 120s (2026-11-01), repeats on Day 9 (2026-11-10) -> mature repeat HIT!
    for (const [idx, step] of [
      "setup_started",
      "prerequisite_ready",
      "auth_verified",
      "connection_verified",
    ].entries()) {
      ledger.recordEvent({
        event_name: "onboarding.step",
        occurred_at: `2026-11-01T10:00:0${String(idx)}.000Z`,
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: u1,
        space_domain: "personal",
        space_id: "sp_u1",
        object_type: "onboarding",
        object_id: "onb_u1",
        outcome: "succeeded",
        source: "server",
        logical_dedup_key: `onb:${step}`,
        cohort_vendor: "antigravity",
        cohort_os: "macos",
        cohort_device: "desktop",
        properties: { step },
      });
    }
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-01T10:02:00.000Z", // +120,000 ms from start
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      source_actor_kind: "human",
      space_domain: "personal",
      space_id: "sp_u1",
      object_type: "task",
      object_id: "t_u1_d0",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_u1_d0",
      cohort_vendor: "antigravity",
      cohort_os: "macos",
      cohort_device: "desktop",
    });
    // Day 9 repeat value for u1 (inside [Day 7, Day 14))
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-10T12:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      source_actor_kind: "human",
      space_domain: "personal",
      space_id: "sp_u1",
      object_type: "task",
      object_id: "t_u1_d9",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_u1_d9",
      cohort_vendor: "antigravity",
      cohort_os: "macos",
      cohort_device: "desktop",
    });

    // u2: completes full funnel in 300s (2026-11-01), NO repeat in Day 7-13 (only repeats on Day 2) -> mature repeat MISS!
    for (const [idx, step] of [
      "setup_started",
      "prerequisite_ready",
      "auth_verified",
      "connection_verified",
    ].entries()) {
      ledger.recordEvent({
        event_name: "onboarding.step",
        occurred_at: `2026-11-01T11:00:0${String(idx)}.000Z`,
        environment: "self_hosted",
        is_synthetic: false,
        subject_pseudonym_id: u2,
        space_domain: "team",
        space_id: "sp_team_1",
        object_type: "onboarding",
        object_id: "onb_u2",
        outcome: "succeeded",
        source: "server",
        logical_dedup_key: `onb:${step}`,
        cohort_vendor: "claude",
        cohort_os: "linux",
        cohort_device: "desktop",
        properties: { step },
      });
    }
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-01T11:05:00.000Z", // +300,000 ms from start
      environment: "self_hosted",
      is_synthetic: false,
      subject_pseudonym_id: u2,
      source_actor_kind: "human",
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "task",
      object_id: "t_u2_d0",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_u2_d0",
      cohort_vendor: "claude",
      cohort_os: "linux",
      cohort_device: "desktop",
    });
    // Day 2 activity (outside Day 7-13 window)
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-03T11:05:00.000Z",
      environment: "self_hosted",
      is_synthetic: false,
      subject_pseudonym_id: u2,
      source_actor_kind: "human",
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "task",
      object_id: "t_u2_d2",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_u2_d2",
      cohort_vendor: "claude",
      cohort_os: "linux",
      cohort_device: "desktop",
    });

    // u3: drops off with no_account
    ledger.recordEvent({
      event_name: "onboarding.step",
      occurred_at: "2026-11-02T10:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u3,
      space_domain: "personal",
      space_id: "sp_u3",
      object_type: "onboarding",
      object_id: "onb_u3",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "onb:setup_started",
      properties: { step: "setup_started" },
    });
    ledger.recordEvent({
      event_name: "onboarding.step",
      occurred_at: "2026-11-02T10:01:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u3,
      space_domain: "personal",
      space_id: "sp_u3",
      object_type: "onboarding",
      object_id: "onb_u3",
      outcome: "blocked_precondition",
      source: "server",
      logical_dedup_key: "onb:prereq_blocked",
      properties: { step: "prerequisite_ready", drop_off_reason: "no_account" },
    });

    // u4: drops off with connect_failed
    ledger.recordEvent({
      event_name: "onboarding.step",
      occurred_at: "2026-11-02T11:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u4,
      space_domain: "personal",
      space_id: "sp_u4",
      object_type: "onboarding",
      object_id: "onb_u4",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "onb:setup_started",
      properties: { step: "setup_started" },
    });
    ledger.recordEvent({
      event_name: "onboarding.step",
      occurred_at: "2026-11-02T11:00:30.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u4,
      space_domain: "personal",
      space_id: "sp_u4",
      object_type: "onboarding",
      object_id: "onb_u4",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "onb:prereq_ok",
      properties: { step: "prerequisite_ready" },
    });
    ledger.recordEvent({
      event_name: "onboarding.step",
      occurred_at: "2026-11-02T11:01:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u4,
      space_domain: "personal",
      space_id: "sp_u4",
      object_type: "onboarding",
      object_id: "onb_u4",
      outcome: "failed",
      source: "runner",
      logical_dedup_key: "onb:connect_fail",
      properties: { step: "connection_verified", drop_off_reason: "connect_failed" },
    });

    // u5: verifies connection, but never gets outcome_confirmed -> no_value drop-off + still_incomplete TTFV
    for (const [idx, step] of [
      "setup_started",
      "prerequisite_ready",
      "auth_verified",
      "connection_verified",
    ].entries()) {
      ledger.recordEvent({
        event_name: "onboarding.step",
        occurred_at: `2026-11-02T12:00:0${String(idx)}.000Z`,
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: u5,
        space_domain: "personal",
        space_id: "sp_u5",
        object_type: "onboarding",
        object_id: "onb_u5",
        outcome: "succeeded",
        source: "server",
        logical_dedup_key: `onb:${step}`,
        properties: { step },
      });
    }

    // uImmature: first confirmed value on 2026-11-15 (only 5 days before as_of=2026-11-20 -> immature repeat cohort,
    // AND counts in weekly_effective_delivery_users for active 7d!)
    ledger.recordEvent({
      event_name: "task.submitted",
      occurred_at: "2026-11-15T09:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uImmature,
      space_domain: "personal",
      space_id: "sp_imm",
      object_type: "task",
      object_id: "t_imm_val",
      outcome: "succeeded",
      source: "client",
      logical_dedup_key: "sub:t_imm_val",
    });
    ledger.recordEvent({
      event_name: "outcome_confirmed",
      occurred_at: "2026-11-15T09:10:00.000Z", // +600,000 ms
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uImmature,
      source_actor_kind: "human",
      space_domain: "personal",
      space_id: "sp_imm",
      object_type: "task",
      object_id: "t_imm_val",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "cnf:t_imm_val",
    });

    // -------------------------------------------------------------------------
    // Metric 4 (Content Reuse) + Metric 6 (Repeat Value Content Track)
    // -------------------------------------------------------------------------
    // uContentOnly: NEVER submits an agent task! Views, saves on Nov 1, immediate refresh (+2m ignored!),
    // genuine reuse on Nov 3 (+2d), and repeat visit on Nov 11 (Day 10 -> mature content repeat HIT!)
    ledger.recordEvent({
      event_name: "content.viewed",
      occurred_at: "2026-11-01T08:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uContentOnly,
      space_domain: "personal",
      space_id: "sp_cnt",
      object_type: "content",
      object_id: "post_guide_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "view:post_guide_1:1",
      cohort_os: "ios",
      cohort_device: "mobile",
    });
    ledger.recordEvent({
      event_name: "content.saved",
      occurred_at: "2026-11-01T08:05:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uContentOnly,
      space_domain: "personal",
      space_id: "sp_cnt",
      object_type: "content",
      object_id: "post_guide_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "save:post_guide_1",
      cohort_os: "ios",
      cohort_device: "mobile",
      properties: { bookmark_mode: "live_citation" },
    });
    // Immediate accidental refresh 2 minutes later -> MUST be ignored!
    ledger.recordEvent({
      event_name: "content.reused",
      occurred_at: "2026-11-01T08:07:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uContentOnly,
      space_domain: "personal",
      space_id: "sp_cnt",
      object_type: "content",
      object_id: "post_guide_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "reuse:post_guide_1:immediate",
      properties: { reuse_path: "bookmark_reopened" },
    });
    // Genuine reuse 2 days later
    ledger.recordEvent({
      event_name: "content.reused",
      occurred_at: "2026-11-03T09:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uContentOnly,
      space_domain: "personal",
      space_id: "sp_cnt",
      object_type: "content",
      object_id: "post_guide_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "reuse:post_guide_1:d2",
      properties: { reuse_path: "cited_in_message" },
    });
    // Day 10 return visit (mature content repeat HIT!)
    ledger.recordEvent({
      event_name: "content.reused",
      occurred_at: "2026-11-11T09:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uContentOnly,
      space_domain: "personal",
      space_id: "sp_cnt",
      object_type: "content",
      object_id: "post_guide_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "reuse:post_guide_1:d10",
      properties: { reuse_path: "bookmark_reopened" },
    });
    // u1 also saves content on Nov 1 but never reuses it -> mature content repeat MISS!
    ledger.recordEvent({
      event_name: "content.saved",
      occurred_at: "2026-11-01T09:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "personal",
      space_id: "sp_u1",
      object_type: "content",
      object_id: "post_guide_2",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "save:post_guide_2",
    });

    // -------------------------------------------------------------------------
    // Metric 5 (End-to-End Delivery Rate by Cohort Window)
    // -------------------------------------------------------------------------
    // Mature batch (2026-11-10, > 24h before as_of=2026-11-20T12:00:00Z):
    // 1) t_m_ok: accepted -> succeeded + outcome_confirmed
    // 2) t_m_fail: accepted -> failed (MUST stay in denominator!)
    // 3) t_m_cancel: accepted -> canceled (MUST stay in denominator!)
    // 4) t_m_timeout: accepted -> never finishes within 24h -> timed_out!
    // 5) t_blocked: blocked_precondition (reported separately!)
    // Immature batch (2026-11-20T06:00:00Z, only 6h before as_of=2026-11-20T12:00:00Z):
    // 6) t_immature_1: accepted -> already completed, STILL isolated as immature_cohort!
    const matureTasks = [
      { id: "t_m_ok", outcome: "succeeded" as const, confirm: true },
      { id: "t_m_fail", outcome: "failed" as const, confirm: false },
      { id: "t_m_cancel", outcome: "canceled" as const, confirm: false },
    ];
    for (const mt of matureTasks) {
      ledger.recordEvent({
        event_name: "task.accepted",
        occurred_at: "2026-11-10T10:00:00.000Z",
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: u1,
        space_domain: "team",
        space_id: "sp_team_1",
        object_type: "task",
        object_id: mt.id,
        outcome: "succeeded",
        source: "server",
        logical_dedup_key: `acc:${mt.id}`,
        cohort_vendor: "antigravity",
      });
      ledger.recordEvent({
        event_name: "task_completed",
        occurred_at: "2026-11-10T10:15:00.000Z",
        environment: "saas_prod",
        is_synthetic: false,
        subject_pseudonym_id: u1,
        source_actor_kind: "system",
        space_domain: "team",
        space_id: "sp_team_1",
        object_type: "task",
        object_id: mt.id,
        outcome: mt.outcome,
        source: "runner",
        logical_dedup_key: `cmp:${mt.id}`,
        cohort_vendor: "antigravity",
      });
      if (mt.confirm) {
        ledger.recordEvent({
          event_name: "outcome_confirmed",
          occurred_at: "2026-11-10T10:20:00.000Z",
          environment: "saas_prod",
          is_synthetic: false,
          subject_pseudonym_id: u1,
          source_actor_kind: "human",
          space_domain: "team",
          space_id: "sp_team_1",
          object_type: "task",
          object_id: mt.id,
          outcome: "succeeded",
          source: "server",
          logical_dedup_key: `cnf:${mt.id}`,
          cohort_vendor: "antigravity",
        });
      }
    }
    // t_m_timeout: accepted on Nov 10, no completion within 24h
    ledger.recordEvent({
      event_name: "task.accepted",
      occurred_at: "2026-11-10T10:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "task",
      object_id: "t_m_timeout",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "acc:t_m_timeout",
      cohort_vendor: "codex",
    });
    // Precondition blocked request (missing vendor account)
    ledger.recordEvent({
      event_name: "task.submitted",
      occurred_at: "2026-11-10T10:30:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u3,
      space_domain: "personal",
      space_id: "sp_u3",
      object_type: "task",
      object_id: "t_blocked_1",
      outcome: "blocked_precondition",
      source: "server",
      logical_dedup_key: "sub:t_blocked_1",
    });
    // Immature batch accepted only 6h before as_of
    ledger.recordEvent({
      event_name: "task.accepted",
      occurred_at: "2026-11-20T06:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "task",
      object_id: "t_immature_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "acc:t_immature_1",
    });
    ledger.recordEvent({
      event_name: "task_completed",
      occurred_at: "2026-11-20T06:10:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      source_actor_kind: "system",
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "task",
      object_id: "t_immature_1",
      outcome: "succeeded",
      source: "runner",
      logical_dedup_key: "cmp:t_immature_1",
    });

    // -------------------------------------------------------------------------
    // Metric 7 (Effective Invited Collaboration)
    // -------------------------------------------------------------------------
    // Share 1: opened by self (excluded!), opened by uClickOnly with signup (separate!),
    // opened by uExternalCollab who completes comment_after_view -> 1 effective collaboration!
    // Share 2: opened by uClickOnly only -> NO effective collaboration!
    ledger.recordEvent({
      event_name: "share.created",
      occurred_at: "2026-11-16T10:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "share",
      object_id: "sh_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "sh:create:1",
    });
    ledger.recordEvent({
      event_name: "share.created",
      occurred_at: "2026-11-16T11:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "share",
      object_id: "sh_2",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "sh:create:2",
    });
    // Self-open + self-collab by creator u1 -> MUST be excluded!
    ledger.recordEvent({
      event_name: "share.opened",
      occurred_at: "2026-11-16T10:01:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "share",
      object_id: "sh_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "sh:open:1:self",
    });
    ledger.recordEvent({
      event_name: "invite.collaboration_completed",
      occurred_at: "2026-11-16T10:02:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      source_actor_kind: "human",
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "share",
      object_id: "sh_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "sh:collab:1:self",
      properties: { collaboration_action: "comment_after_view" },
    });
    // External click + signup ONLY (NOT collaboration!)
    ledger.recordEvent({
      event_name: "share.opened",
      occurred_at: "2026-11-16T12:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uClickOnly,
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "share",
      object_id: "sh_2",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "sh:open:2:click",
      properties: { resulted_in_signup: true },
    });
    // Real external human opens sh_1 and completes task_takeover
    ledger.recordEvent({
      event_name: "share.opened",
      occurred_at: "2026-11-17T09:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uExternalCollab,
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "share",
      object_id: "sh_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "sh:open:1:ext",
      properties: { resulted_in_signup: false },
    });
    ledger.recordEvent({
      event_name: "invite.collaboration_completed",
      occurred_at: "2026-11-17T09:30:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uExternalCollab,
      source_actor_kind: "human",
      space_domain: "team",
      space_id: "sp_team_1",
      object_type: "share",
      object_id: "sh_1",
      outcome: "succeeded",
      source: "server",
      logical_dedup_key: "sh:collab:1:ext",
      properties: { collaboration_action: "task_takeover" },
    });

    // -------------------------------------------------------------------------
    // Metric 8 (Business & Reliability: Reconciled Revenue, Renewal, Refund, Unknown Cost)
    // -------------------------------------------------------------------------
    ledger.recordUsageEvent({
      occurred_at: "2026-11-12T10:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      billing_account_id: "acct_team_1",
      billing_mode: "platform_metered",
      resource_kind: "payment_revenue_cents",
      quantity: 13800,
      unit: "cny_cents",
      cost_status: "reconciled",
      reconciliation_ref: "pay_real_001",
      logical_dedup_key: "pay:1",
    });
    ledger.recordUsageEvent({
      occurred_at: "2026-11-18T10:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      billing_account_id: "acct_team_1",
      billing_mode: "platform_metered",
      resource_kind: "subscription_renewal_cents",
      quantity: 6900,
      unit: "cny_cents",
      cost_status: "reconciled",
      reconciliation_ref: "pay_renew_002",
      logical_dedup_key: "renew:1",
    });
    ledger.recordUsageEvent({
      occurred_at: "2026-11-18T11:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      billing_account_id: "acct_team_1",
      billing_mode: "platform_metered",
      resource_kind: "refund_cents",
      quantity: 2000,
      unit: "cny_cents",
      cost_status: "reconciled",
      reconciliation_ref: "ref_001",
      logical_dedup_key: "refund:1",
    });
    ledger.recordUsageEvent({
      occurred_at: "2026-11-18T12:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      billing_account_id: "acct_team_1",
      billing_mode: "platform_metered",
      resource_kind: "variable_cost_cents",
      quantity: 4500,
      unit: "cny_cents",
      cost_status: "reconciled",
      reconciliation_ref: "cost_cloud_001",
      logical_dedup_key: "cost:1",
    });
    ledger.recordUsageEvent({
      occurred_at: "2026-11-18T13:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: uContentOnly,
      space_domain: "personal",
      space_id: "sp_cnt",
      billing_account_id: null,
      billing_mode: "no_platform_charge",
      resource_kind: "free_subsidy_cents",
      quantity: 300,
      unit: "cny_cents",
      cost_status: "reconciled",
      reconciliation_ref: "subsidy_nov_1",
      logical_dedup_key: "subsidy:1",
    });
    ledger.recordUsageEvent({
      occurred_at: "2026-11-18T14:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "personal",
      space_id: "sp_u1",
      billing_account_id: null,
      billing_mode: "external_unobserved",
      resource_kind: "tokens",
      quantity: null,
      unit: "tokens",
      cost_status: "external_unobserved",
      reconciliation_ref: "ext_runner_1",
      logical_dedup_key: "ext:1",
    });

    const asOf = "2026-11-20T12:00:00.000Z";
    const metricsBeforeUnknown = ledger.computeCoreMetrics({ as_of: asOf });

    // Assert Metric 1: Onboarding Funnel
    expect(metricsBeforeUnknown.onboarding_funnel.denominator_started_users).toBe(5);
    expect(metricsBeforeUnknown.onboarding_funnel.drop_off_reasons).toEqual({
      no_account: 1,
      connect_failed: 1,
      no_value: 1,
      other: 0,
    });
    expect(
      metricsBeforeUnknown.onboarding_funnel.stages.map((s) => [s.step, s.users]),
    ).toEqual([
      ["setup_started", 5],
      ["prerequisite_ready", 4],
      ["auth_verified", 3],
      ["connection_verified", 3],
      ["first_outcome_confirmed", 2],
    ]);

    // Assert Metric 2: Time-to-First-Value (p50/p95 + incomplete/abandoned)
    // Cohort starts: u1 (120s), u2 (300s), u3 (abandoned), u4 (abandoned), u5 (incomplete),
    // uImmature (600s), uContentOnly (started via content.viewed, incomplete for outcome_confirmed)
    expect(metricsBeforeUnknown.time_to_first_value.cohort_users).toBe(7);
    expect(metricsBeforeUnknown.time_to_first_value.succeeded_users).toBe(3);
    expect(
      metricsBeforeUnknown.time_to_first_value.incomplete_or_abandoned_users,
    ).toBe(4);
    expect(
      metricsBeforeUnknown.time_to_first_value.explicitly_abandoned_users,
    ).toBe(2);
    expect(metricsBeforeUnknown.time_to_first_value.still_incomplete_users).toBe(2);
    expect(metricsBeforeUnknown.time_to_first_value.p50_ms).toBe(300_000);
    expect(metricsBeforeUnknown.time_to_first_value.p95_ms).toBe(600_000);

    // Assert Metric 3: Weekly Effective Delivery Users (as_of=Nov 20 -> active window Nov 13..20)
    // Only uImmature confirmed on Nov 15 within (Nov 13T12:00, Nov 20T12:00]
    expect(
      metricsBeforeUnknown.weekly_effective_delivery_users
        .effective_delivery_users,
    ).toBe(1);
    expect(
      metricsBeforeUnknown.weekly_effective_delivery_users.weekly_buckets.length,
    ).toBeGreaterThanOrEqual(3);

    // Assert Metric 4: Content Reuse (separate from Agent)
    expect(metricsBeforeUnknown.content_reuse.saved_users_denominator).toBe(2); // uContentOnly, u1
    expect(metricsBeforeUnknown.content_reuse.reused_users).toBe(1); // uContentOnly
    expect(metricsBeforeUnknown.content_reuse.non_agent_only_reused_users).toBe(1);
    expect(metricsBeforeUnknown.content_reuse.reuse_rate).toBe(0.5);
    expect(metricsBeforeUnknown.content_reuse.ignored_immediate_refreshes).toBe(1);
    expect(metricsBeforeUnknown.content_reuse.reuse_paths).toEqual({
      cited_in_message: 1,
      bookmark_reopened: 1,
    });

    // Assert Metric 5: End-to-End Delivery Rate (failures/cancels/timeouts NEVER dropped; immature isolated!)
    expect(
      metricsBeforeUnknown.end_to_end_delivery_rate.mature_denominator,
    ).toBe(4);
    expect(metricsBeforeUnknown.end_to_end_delivery_rate.succeeded).toBe(1);
    expect(
      metricsBeforeUnknown.end_to_end_delivery_rate.confirmed_succeeded,
    ).toBe(1);
    expect(metricsBeforeUnknown.end_to_end_delivery_rate.failed).toBe(1);
    expect(metricsBeforeUnknown.end_to_end_delivery_rate.canceled).toBe(1);
    expect(metricsBeforeUnknown.end_to_end_delivery_rate.timed_out).toBe(1);
    expect(
      metricsBeforeUnknown.end_to_end_delivery_rate.immature_cohort_count,
    ).toBe(1);
    expect(
      metricsBeforeUnknown.end_to_end_delivery_rate.blocked_precondition_count,
    ).toBe(1);
    expect(metricsBeforeUnknown.end_to_end_delivery_rate.delivery_rate).toBe(
      0.25,
    );

    // Assert Metric 6: Repeat Value (Day 7-13 mature cohort ONLY, split Agent vs Content)
    expect(metricsBeforeUnknown.repeat_value.agent.mature_cohort_users).toBe(2); // u1, u2
    expect(metricsBeforeUnknown.repeat_value.agent.immature_cohort_users).toBe(1); // uImmature
    expect(
      metricsBeforeUnknown.repeat_value.agent.repeat_value_users_d7_d13,
    ).toBe(1); // u1 only
    expect(metricsBeforeUnknown.repeat_value.agent.repeat_value_rate).toBe(0.5);

    expect(metricsBeforeUnknown.repeat_value.content.mature_cohort_users).toBe(2); // uContentOnly, u1
    expect(
      metricsBeforeUnknown.repeat_value.content.repeat_value_users_d7_d13,
    ).toBe(1); // uContentOnly
    expect(metricsBeforeUnknown.repeat_value.content.repeat_value_rate).toBe(0.5);

    // Assert Metric 7: Effective Invited Collaboration (clicks/signups separate, self excluded)
    expect(
      metricsBeforeUnknown.effective_invited_collaboration.shares_created,
    ).toBe(2);
    expect(
      metricsBeforeUnknown.effective_invited_collaboration.share_link_opens,
    ).toBe(2); // uClickOnly + uExternalCollab (self-open excluded)
    expect(
      metricsBeforeUnknown.effective_invited_collaboration
        .invite_signups_separate,
    ).toBe(1);
    expect(
      metricsBeforeUnknown.effective_invited_collaboration
        .effective_collaborations,
    ).toBe(1);
    expect(
      metricsBeforeUnknown.effective_invited_collaboration
        .effective_collaboration_rate,
    ).toBe(0.5);
    expect(
      metricsBeforeUnknown.effective_invited_collaboration
        .self_action_excluded_count,
    ).toBe(2); // self-open + self-collab
    expect(
      metricsBeforeUnknown.effective_invited_collaboration.actions_breakdown,
    ).toEqual({ task_takeover: 1 });

    // Assert Metric 8: Business & Reliability (complete before unknown cost is added)
    expect(
      metricsBeforeUnknown.business_and_reliability.gross_revenue_cents,
    ).toBe(20700); // 13800 + 6900
    expect(
      metricsBeforeUnknown.business_and_reliability.renewal_revenue_cents,
    ).toBe(6900);
    expect(metricsBeforeUnknown.business_and_reliability.renewal_count).toBe(1);
    expect(metricsBeforeUnknown.business_and_reliability.refunds_cents).toBe(
      2000,
    );
    expect(metricsBeforeUnknown.business_and_reliability.net_revenue_cents).toBe(
      18700,
    );
    expect(
      metricsBeforeUnknown.business_and_reliability.reconciled_variable_cost_cents,
    ).toBe(4500);
    expect(metricsBeforeUnknown.business_and_reliability.free_subsidy_cents).toBe(
      300,
    );
    expect(
      metricsBeforeUnknown.business_and_reliability.external_unobserved_event_count,
    ).toBe(1);
    expect(
      metricsBeforeUnknown.business_and_reliability.account_contribution_cents,
    ).toBe(14200); // 18700 - 4500
    expect(
      metricsBeforeUnknown.business_and_reliability.contribution_status,
    ).toBe("complete");

    // Adding an unknown-cost usage event MUST preserve unknown status (account_contribution_cents === null, NEVER 0!)
    ledger.recordUsageEvent({
      occurred_at: "2026-11-19T10:00:00.000Z",
      environment: "saas_prod",
      is_synthetic: false,
      subject_pseudonym_id: u1,
      space_domain: "team",
      space_id: "sp_team_1",
      billing_account_id: "acct_team_1",
      billing_mode: "platform_metered",
      resource_kind: "variable_cost_cents",
      quantity: null,
      unit: "cny_cents",
      cost_status: "unknown",
      reconciliation_ref: "pending_vendor_invoice_nov",
      logical_dedup_key: "cost:unknown:1",
    });

    const metricsWithUnknown = ledger.computeCoreMetrics({ as_of: asOf });
    expect(metricsWithUnknown.business_and_reliability.has_unknown_costs).toBe(
      true,
    );
    expect(
      metricsWithUnknown.business_and_reliability.unknown_cost_event_count,
    ).toBe(1);
    expect(
      metricsWithUnknown.business_and_reliability.account_contribution_cents,
    ).toBeNull();
    expect(
      metricsWithUnknown.business_and_reliability.contribution_status,
    ).toBe("incomplete_unknown_costs");

    // Verify cohort breakdowns & cohort filter
    expect(
      metricsWithUnknown.cohort_breakdowns.by_space_domain.map((c) => c.segment),
    ).toEqual(["personal", "team"]);
    const teamOnly = ledger.computeCoreMetrics({
      as_of: asOf,
      cohort_filter: { space_domain: "team" },
    });
    expect(teamOnly.cohort_breakdowns.by_space_domain).toHaveLength(1);
    expect(teamOnly.cohort_breakdowns.by_space_domain[0]?.segment).toBe("team");
  });

  it("keeps docs/botcamp/BC02/event-schema.json (Draft 2020-12) synchronized with bc-telemetry.ts", () => {
    const schemaPath = path.resolve(
      process.cwd(),
      "docs/botcamp/BC02/event-schema.json",
    );
    const raw = fs.readFileSync(schemaPath, "utf8");
    const parsed = JSON.parse(raw) as {
      readonly $schema: string;
      readonly "x-contract-metadata": { readonly schema_version: string };
      readonly "x-forbidden-pii-and-secret-policy": {
        readonly forbidden_property_keys: readonly string[];
      };
      readonly $defs: {
        readonly TelemetryEventEnvelope: {
          readonly properties: {
            readonly event_name: { readonly enum: readonly string[] };
          };
        };
      };
    };

    expect(parsed.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(parsed["x-contract-metadata"].schema_version).toBe(
      TELEMETRY_SCHEMA_VERSION,
    );
    expect(
      parsed.$defs.TelemetryEventEnvelope.properties.event_name.enum,
    ).toEqual([...TELEMETRY_EVENT_NAMES]);
    expect(
      parsed["x-forbidden-pii-and-secret-policy"].forbidden_property_keys,
    ).toEqual([...FORBIDDEN_TELEMETRY_KEYS]);
  });
});
