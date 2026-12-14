import { createHash } from "node:crypto";
import type { V55ManagedBudget, V55Side } from "@botcamp/contracts";

const maxBytes = 256 * 1024;
export const managedTimeoutMs = 90_000;

/** A single inference slot is common on local hosts. Parallelism needs explicit opt-in. */
export function managedConcurrency() {
  return process.env["BOTCAMP_PROJECT_LOCAL_CONCURRENCY"]?.trim() === "2" ? 2 : 1;
}

/** Opt-in for a site operator's local, no-auth, no-billing model only.
 * Never infer permission to use cloud or Runner credentials from a project grant. */
function endpoint() {
  const model = process.env["BOTCAMP_PROJECT_LOCAL_MODEL"]?.trim();
  const port = Number(process.env["BOTCAMP_PROJECT_LOCAL_PORT"]);
  if (!model || model.length > 160 || !Number.isInteger(port) || port < 1 || port > 65535) return;
  const url = "http://127.0.0.1:" + port + "/v1/chat/completions";
  const configId = createHash("sha256").update(JSON.stringify([model, url])).digest("hex");
  return { model, url, configId };
}

export function managedBudget(side: V55Side): V55ManagedBudget | undefined {
  const config = endpoint();
  if (!config) return;
  return {
    model: config.model, configId: config.configId, maxCalls: side === "host" ? 3 : 2,
    maxOutputTokens: 1536, maxInputChars: 64_000,
  };
}

export function sameBudget(value: unknown, limit: V55ManagedBudget) {
  if (!value || Array.isArray(value) || typeof value !== "object") return false;
  const fields = value as Record<string, unknown>;
  return Object.keys(fields).length === Object.keys(limit).length &&
    Object.entries(limit).every(([key, item]) => fields[key] === item);
}

export async function managedReply(prompt: string, budget: V55ManagedBudget, abort: AbortSignal, deadline: number) {
  const config = endpoint();
  if (!config || config.configId !== budget.configId || prompt.length > budget.maxInputChars) {
    throw new Error("Model configuration changed");
  }
  const remaining = Math.min(managedTimeoutMs, deadline - Date.now());
  if (!(remaining > 0)) throw new DOMException("Deadline elapsed", "TimeoutError");
  const res = await fetch(config.url, {
    method: "POST", redirect: "error", credentials: "omit",
    signal: AbortSignal.any([abort, AbortSignal.timeout(remaining)]),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.model, stream: false, cache_prompt: false, temperature: 0,
      max_tokens: budget.maxOutputTokens, messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error("Model unavailable");
  }
  // Do not retain or show a model server's diagnostics, chain of thought, or tool calls.
  const reader = res.body.getReader();
  let length = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > maxBytes) {
      await reader.cancel();
      throw new Error("Oversized reply");
    }
    chunks.push(value);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    choices?: { finish_reason?: string; message?: { content?: unknown; tool_calls?: unknown; function_call?: unknown } }[];
    usage?: { completion_tokens?: number };
  };
  const choice = data.choices?.[0];
  const msg = choice?.message;
  if (choice?.finish_reason !== "stop" || !msg || msg.tool_calls || msg.function_call ||
      typeof msg.content !== "string" || /<think>/i.test(msg.content) ||
      (data.usage?.completion_tokens ?? 0) > budget.maxOutputTokens) {
    throw new Error("Invalid model response");
  }
  return msg.content;
}
