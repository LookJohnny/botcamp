import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import {resolve} from "node:path";
import process from "node:process";
import {test} from "node:test";

const tool = resolve(import.meta.dirname, "../../v56-load.mjs");
const env = {PATH:process.env.PATH};
const isolated = ["--environment","isolated"];

test("the local harness accepts no target URL, credentials, unbounded or impossible workload",()=>{
  const refused = [
    [], ["--environment","production"], [...isolated,"--site","https://cn.invalid"],
    [...isolated,"--endpoint","https://cn.invalid"], [...isolated,"--token","synthetic-placeholder"],
    [...isolated,"--concurrency","201"], [...isolated,"--pattern","mixed","--concurrency","2"],
    [...isolated,"--pattern","independent","--concurrency","5"], [...isolated,"--hot-percent","20"],
    [...isolated,"--outage-ms","0","--sse"], [...isolated,"--outage-messages","201"],
  ];
  for (const args of refused) {
    const result = spawnSync(process.execPath,[tool,...args],{env,encoding:"utf8",timeout:5000});
    assert.equal(result.status,1);
    assert.equal(result.stdout,"");
    assert.match(result.stderr,/ERR_ASSERTION|ERR_PARSE_ARGS_UNKNOWN_OPTION/);
  }
});

function load(...args) {
  const report = JSON.parse(execFileSync(process.execPath,[tool,...isolated,...args],{env,encoding:"utf8",timeout:60000}));
  assert.equal(report.ok,true);
  assert.equal(report.synthetic,true);
  assert.equal(report.diagnostics.startedOperations,report.diagnostics.plannedOperations);
  for (const s of Object.values(report.sites)) {
    assert.equal(s.duplicates+s.missing+s.unexpected+s.errors+s.rejected,0);
    assert.equal(s.steady.deliveryToPeer.successes,s.steady.submitted);
    assert.ok(s.steady.deliveryToPeer.p99Ms>=s.steady.deliveryToPeer.p95Ms);
    assert.equal(s.steady.requests,s.steady.submitted+s.steady.repeats+s.steady.latency.sync.successes);
    assert.equal(s.steady.proxy.message.successes,s.steady.submitted+s.steady.repeats);
  }
  return report;
}

test("original shared schedule keeps offline writes out of steady throughput",()=>{
  const run = load();
  assert.equal(run.pattern,"shared");
  assert.equal(run.projects,1);
  assert.equal(run.sites.cn.requests,6);
  assert.equal(run.sites.us.requests,4);
  assert.equal(run.sites.cn.steady.requests,4);
  assert.equal(run.sites.us.steady.requests,4);
  assert.equal(run.recovery.pendingBeforeRestart,1);
  assert.equal(run.recovery.pendingAfterDrain,0);
});

test("one independent login and project per pair; US-only traffic drains on CN",()=>{
  const run = load("--pattern","independent","--site","us","--seconds","2","--outage-ms","0");
  assert.equal(run.projects,2);
  assert.equal(run.sites.us.activeSessions,2);
  assert.equal(run.sites.us.accounts,2);
  assert.equal(run.sites.cn.activeSessions,0);
  assert.equal(run.sites.cn.requests,0);
  assert.equal(run.sites.us.steady.requestsPerSecond,3);
  assert.equal(run.recovery,undefined);
});

test("distinct sessions, a bilateral hotspot, disconnected peer, replay and SSE catchup",()=>{
  const run = load("--pattern","mixed","--concurrency","6","--hot-percent","67",
    "--seconds","2","--outage-messages","3","--outage-ms","300","--sse");
  assert.equal(run.projects,2);
  for (const s of Object.values(run.sites)) {
    assert.equal(s.accounts,2);
    assert.equal(s.activeSessions,3);
    assert.equal(s.steady.hotRequests,6);
    assert.equal(s.steady.hotPercent,66.67);
  }
  assert.equal(run.recovery.pendingBeforeRestart,3);
  assert.equal(run.recovery.deliveryToPeer.successes,3);
  assert.equal(run.recovery.pendingAfterDrain,0);
  assert.ok(run.recovery.sseReconnectMs>0);
  assert.ok(run.recovery.sseCatchupMs>=run.recovery.sseReconnectMs);
});
