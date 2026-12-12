import fs from "node:fs";
import {
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_INDEX_END,
  BOTCAMP_MEMORY_INDEX_SCHEMA,
  BOTCAMP_MEMORY_INDEX_START,
  buildCliMemoryCallbackSummaryZh,
  parseBotcampMemoryMarkdown,
} from "@botcamp/contracts";
import type { CliMemoryService } from "./cli-memory-service.js";
import {
  computeRunnerJobCompleteReceiptSha256,
  type PlatformStore,
} from "./platform-store.js";

/**
 * Repair the old desktop split commit on first import. The local notebook is
 * shared across accounts, so neither its location nor its timestamp identifies
 * an owner. Only replay the exact original artifact, bound to that job's receipt.
 * Called before the local API starts accepting requests, never via an HTTP route.
 */
export function recoverDesktopMemoryPulse(
  store: PlatformStore,
  service: CliMemoryService,
  filePath: string,
): boolean {
  const row = store.getDatabaseHandle().prepare(`
    SELECT j.job_id, j.terminal_receipt_sha256 AS digest
    FROM platform_cli_memory_state s JOIN runner_bot_jobs j
      ON j.job_id = s.active_pulse_job_id AND j.owner_actor_id = s.owner_actor_id
      AND j.thread_id = s.memory_thread_id
    WHERE s.active_pulse_status IN ('queued', 'running') AND s.last_pulsed_at IS NULL
      AND s.memory_markdown = '' AND j.job_kind = 'memory_pulse'
      AND j.claimed_by_device_id = 'macos_desktop_runner'
      AND j.status = 'completed' AND j.terminal_action = 'complete'
      AND j.terminal_receipt_sha256 IS NOT NULL
    ORDER BY j.updated_at DESC LIMIT 1
  `).get() as { job_id: string; digest: string } | undefined;
  if (!row) return false;
  const job = store.getRunnerBotJobOrNull(row.job_id);
  if (!job || !job.memory_pulse_payload_json ||
      JSON.parse(job.memory_pulse_payload_json)?.pulse_mode !== "discover") return false;

  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 4 * 1024 * 1024) return false;
  const content = fs.readFileSync(filePath, "utf8");
  const start = content.lastIndexOf(BOTCAMP_MEMORY_INDEX_START);
  const end = content.indexOf(BOTCAMP_MEMORY_INDEX_END, start);
  if (start < 0 || end <= start) return false;
  const block = content.slice(start + BOTCAMP_MEMORY_INDEX_START.length, end).trim();
  const index = JSON.parse(block.replace(/^\x60{3}json\s*/u, "").replace(/\x60{3}$/u, ""));
  if (index?.schema !== BOTCAMP_MEMORY_INDEX_SCHEMA ||
      index.source_cli_family !== job.oar_runtime_family ||
      !Array.isArray(index.inspected_sources)) return false;

  const { intents } = parseBotcampMemoryMarkdown(content);
  const artifacts = [{ filename: BOTCAMP_MEMORY_FILENAME, language: "markdown", content }];
  // The previous file (hence the number of NEW items) and the return channel
  // weren't stored. Reconstruct only these bounded fields of the original summary.
  for (const channel of ["workspace_file", "assistant_stdout"] as const) {
    for (let newCount = 0; newCount <= intents.length; newCount++) {
      const assistantText = buildCliMemoryCallbackSummaryZh({
        family: job.oar_runtime_family, pulseMode: "discover", intents,
        newCount, inspectedCount: index.inspected_sources.length, channel,
      });
      const digest = computeRunnerJobCompleteReceiptSha256({
        leaseEpoch: job.lease_epoch, assistantText, artifacts,
      });
      if (digest !== row.digest) continue;
      const outcome = store.runAtomicTransaction(() =>
        service.handleMemoryPulseJobCompleted({
          job, assistantText, artifacts,
          rawReceipt: {
            memory_file_path: filePath,
            memory_markdown: content,
            source_cli_family: job.oar_runtime_family,
            inspected_sources: index.inspected_sources,
            intents,
          },
        }),
      );
      outcome.publish();
      return true;
    }
  }
  return false;
}
