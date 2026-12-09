import { describe, expect, it } from "vitest";
import {
  ConversationSyncEngine,
  SYNC_PACKAGE,
  mergeSyncedMessages,
  purgeRevokedFromProjection,
} from "../src/index.js";

describe("@botcamp/sync 50k monotonic stream, offline catch-up & revocation", () => {
  it("exposes frozen universal package boundary", () => {
    expect(SYNC_PACKAGE.name).toBe("@botcamp/sync");
    expect(SYNC_PACKAGE.contractLifecycle).toBe("frozen");
  });

  it("handles 50,000 message appends with zero sequence gaps and 500-message offline catch-up without duplicates (G0-02, AT-08)", () => {
    const engine = new ConversationSyncEngine();
    const totalMessages = 50_000;

    for (let i = 1; i <= totalMessages; i += 1) {
      const res = engine.appendMessage({
        conversation_id: "conv_bench_50k",
        resource_domain_id: "dom_shared_1",
        sender_principal_id: "pr_human_1",
        client_message_id: `cmsg_${String(i)}`,
        body: `Message #${String(i)}`,
        created_at: "2026-12-04T08:00:00.000Z",
      });
      expect(res.deduplicated).toBe(false);
      expect(res.message.seq).toBe(i);
    }

    // Duplicate retry of an existing client_message_id must not create a new seq
    const retry = engine.appendMessage({
      conversation_id: "conv_bench_50k",
      resource_domain_id: "dom_shared_1",
      sender_principal_id: "pr_human_1",
      client_message_id: "cmsg_49501",
      body: "Message #49501",
    });
    expect(retry.deduplicated).toBe(true);
    expect(retry.message.seq).toBe(49_501);

    // Simulate client offline at seq 49,500 catching up the missing 500 messages
    const replay = engine.replayAfterCursor({
      conversation_id: "conv_bench_50k",
      after_seq: 49_500,
      limit: 500,
      authorizeDomain: (domainId) => domainId === "dom_shared_1",
    });

    expect(replay.messages.length).toBe(500);
    expect(replay.messages[0]?.seq).toBe(49_501);
    expect(replay.messages[499]?.seq).toBe(50_000);
    expect(replay.next_cursor_seq).toBe(50_000);
    expect(replay.has_more).toBe(false);

    // Out-of-order / duplicate merge on client yields strictly monotonic gap-free list
    const firstMsg = replay.messages[0];
    const midMsg = replay.messages[250];
    if (!firstMsg || !midMsg) {
      throw new Error("Expected replay slice to contain index 0 and 250.");
    }
    const reversedWithDuplicates = [
      ...replay.messages.slice().reverse(),
      firstMsg,
      midMsg,
    ];
    const merged = mergeSyncedMessages([], reversedWithDuplicates);
    expect(merged.messages.length).toBe(500);
    expect(merged.deduplicated_count).toBe(2);
    expect(merged.last_applied_seq).toBe(50_000);
    for (let idx = 0; idx < merged.messages.length; idx += 1) {
      expect(merged.messages[idx]?.seq).toBe(49_501 + idx);
    }
  });

  it("blocks unauthorized ResourceDomain cursor reads and purges revoked citations from cached projections (G0-02, AT-11)", () => {
    const engine = new ConversationSyncEngine();
    const appended = engine.appendMessage({
      conversation_id: "conv_org_sec",
      resource_domain_id: "dom_org_secret",
      sender_principal_id: "pr_human_1",
      client_message_id: "cmsg_sec_1",
      body: "Summary of secret doc D1",
      cited_object_ids: ["doc_secret_d1"],
    });

    expect(() =>
      engine.replayAfterCursor({
        conversation_id: "conv_org_sec",
        after_seq: 0,
        authorizeDomain: () => false,
      }),
    ).toThrow(/Sync replay denied/);

    const purged = purgeRevokedFromProjection(
      [appended.message],
      "doc_secret_d1",
    );
    expect(purged[0]?.body).toBe("[引用来源已撤销访问权限]");
    expect(purged[0]?.cited_object_ids).toEqual([]);
  });
});
