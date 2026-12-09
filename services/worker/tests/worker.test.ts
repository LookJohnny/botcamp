import { describe, expect, it } from "vitest";
import { EVENT_ENVELOPE_SCHEMA_VERSION } from "@botcamp/contracts";
import { OutboxInboxWorker, WORKER_SERVICE } from "../src/index.js";

describe("@botcamp/worker Outbox/Inbox idempotent consumer", () => {
  it("exposes frozen service package boundary and deduplicates repeated deliveries per consumer group", async () => {
    expect(WORKER_SERVICE.name).toBe("@botcamp/worker");
    expect(WORKER_SERVICE.contractLifecycle).toBe("frozen");

    const worker = new OutboxInboxWorker();
    const evt = {
      event_id: "evt_task_acc_1",
      schema_version: EVENT_ENVELOPE_SCHEMA_VERSION,
      event_type: "task.accepted",
      resource_domain_id: "dom_1",
      conversation_id: "conv_1",
      object_id: "task_1",
      object_version: 2,
      correlation_id: "corr_1",
      occurred_at: "2026-12-04T10:00:00.000Z",
      task_id: "task_1",
      attempt_id: "att_1",
    };

    worker.enqueueOutbox(evt);
    worker.enqueueOutbox(evt);

    const seen: string[] = [];
    const stats = await worker.drainForConsumerGroup(
      "rewards-consumer",
      async (envelope) => {
        await Promise.resolve();
        seen.push(envelope.event_id);
      },
    );

    expect(stats).toEqual({ processedCount: 1, skippedDuplicates: 1 });
    expect(seen).toEqual(["evt_task_acc_1"]);
  });
});
