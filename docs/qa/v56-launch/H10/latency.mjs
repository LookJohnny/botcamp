import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";

// Evaluate the complete two-site report, including completeness of load generation.
// The underlying harness also supports one-site or write-only diagnostic runs.
export function checkLatency(report) {
  assert.equal(report.ok, true, report.failure);
  assert.equal(report.site, "both");
  assert.equal(report.synthetic, true);
  const plan = report.seconds * report.concurrency;
  assert.ok(Number.isSafeInteger(plan) && plan > 0);
  assert.equal(report.diagnostics.plannedOperations, plan);
  assert.equal(report.diagnostics.startedOperations, plan);
  const summary = {};
  for (const site of ["cn","us"]) {
    const server = report.sites[site];
    for (const key of ["duplicates","missing","rejected","unexpected","errors"]) {
      assert.equal(server[key], 0, site+" "+key);
    }
    const {submitted,requests,repeats,errors,deliveryToPeer,latency} = server.steady;
    assert.equal(errors, 0);
    assert.equal(deliveryToPeer.successes, submitted);
    assert.equal(requests, submitted+repeats+latency.sync.successes);
    assert.equal(latency.message.successes, submitted);
    for (const [operation,limit] of [["message",150],["sync",200]]) {
      const {successes,p95Ms} = latency[operation];
      assert.ok(Number.isInteger(successes) && successes > 0, site+" "+operation+" missing samples");
      assert.ok(Number.isFinite(p95Ms) && p95Ms >= 0 && p95Ms <= limit,
        site+" "+operation+" p95 "+p95Ms+" ms (limit "+limit+" ms)");
    }
    summary[site] = {submitted,messageP95:latency.message.p95Ms,syncP95:latency.sync.p95Ms};
  }
  if (report.outage) {
    assert.equal(report.recovery.pendingAfterDrain, 0);
    assert.equal(report.recovery.pendingBeforeRestart, report.outageMessages);
    assert.equal(report.recovery.deliveryToPeer.successes, report.outageMessages);
    if (report.sse) assert.ok(report.recovery.sseReconnectMs>0 &&
      report.recovery.sseCatchupMs>=report.recovery.sseReconnectMs);
  }
  return summary;
}

if (import.meta.main) {
  process.stdout.write(JSON.stringify(checkLatency(JSON.parse(readFileSync(0, "utf8"))))+"\n");
}
