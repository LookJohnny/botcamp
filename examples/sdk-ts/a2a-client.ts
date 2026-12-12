/**
 * BotCamp V54 / Step G3-10 Zero-Dependency TypeScript A2A + Reverse MCP SDK.
 *
 * Uses ONLY standard Web `fetch` / `ReadableStream` / `TextDecoder` / `URL` APIs
 * (plus built-in `node:crypto` for webhook HMAC verification and CLI `--self-test`).
 *
 * Security invariants:
 *   - Credentials are NEVER accepted via CLI flags (use `BOTCAMP_A2A_TOKEN` /
 *     `BOTCAMP_REVERSE_MCP_TOKEN` environment variables when running from CLI).
 *   - Outbound requests enforce `redirect: "error"` so `Authorization` headers
 *     are never forwarded across HTTP redirects.
 *
 * Usage:
 *   node examples/sdk-ts/a2a-client.ts --self-test http://127.0.0.1:4100
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

export type A2APermissionProfile =
  | "read_only_probe"
  | "review_comment_only"
  | "managed_workspace"
  | "external_side_effect";

export type A2AWireTaskState =
  | "submitted"
  | "working"
  | "input-required"
  | "completed"
  | "canceled"
  | "failed";

export interface A2AWireTextPart {
  readonly type: "text";
  readonly text: string;
}

export interface A2AWireDataPart {
  readonly type: "data";
  readonly data: Readonly<Record<string, unknown>>;
}

export type A2AWirePart = A2AWireTextPart | A2AWireDataPart;

export interface A2AWireMessage {
  readonly role: "user" | "agent";
  readonly parts: readonly A2AWirePart[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface A2AWireArtifact {
  readonly name: string;
  readonly description?: string;
  readonly parts: readonly A2AWirePart[];
  readonly index: number;
  readonly lastChunk?: boolean;
  readonly sha256?: string;
}

export interface A2AWireTaskStatus {
  readonly state: A2AWireTaskState;
  readonly message?: A2AWireMessage;
  readonly timestamp: string;
}

export interface A2ATaskView {
  readonly id: string;
  readonly sessionId: string;
  readonly traceId?: string;
  readonly targetBotHandle?: string;
  readonly status: A2AWireTaskStatus;
  readonly history: readonly A2AWireMessage[];
  readonly artifacts: readonly A2AWireArtifact[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface A2ATaskEventView {
  readonly event_id: string;
  readonly task_id: string;
  readonly seq: number;
  readonly revision?: number;
  readonly trace_id?: string;
  readonly kind: "status" | "artifact";
  readonly status?: A2AWireTaskStatus;
  readonly artifact?: A2AWireArtifact;
  readonly final: boolean;
  readonly payload_sha256?: string;
  readonly occurred_at: string;
}

export interface A2ASseFrame {
  readonly id: string | null;
  readonly event: string;
  readonly data: A2ATaskEventView | Readonly<Record<string, unknown>>;
  readonly rawData: string;
}

export interface A2AAgentSkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly examples: readonly string[];
  readonly inputModes: readonly string[];
  readonly outputModes: readonly string[];
  readonly requiredPermissionProfile: A2APermissionProfile;
  readonly billingMode: string;
}

export interface A2AAgentCard {
  readonly protocolVersion: string;
  readonly compatVersions?: readonly string[];
  readonly name: string;
  readonly handle: string;
  readonly description: string;
  readonly url: string;
  readonly compatRpcUrl?: string;
  readonly version: string;
  readonly onlineState?: "online" | "offline" | "standby";
  readonly responseSlaSeconds?: number;
  readonly skills: readonly A2AAgentSkill[];
  readonly cardSha256?: string;
}

export type ReverseMcpToolName =
  | "context.read"
  | "artifact.read"
  | "agent.discover"
  | "handoff.propose"
  | "task.escalate"
  | "artifact.submit_version";

export interface ReverseMcpToolDescriptor {
  readonly name: ReverseMcpToolName;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ReverseMcpToolCallResult {
  readonly ok: boolean;
  readonly tool_name: ReverseMcpToolName;
  readonly trace_id: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface BotCampA2AClientOptions {
  readonly baseUrl: string;
  /** Session token or Ed25519 Agent Passport JWS for forward A2A endpoints. */
  readonly bearerToken?: string;
  /** Optional On-Behalf-Of delegation grant JWS (`x-a2a-obo-grant`). */
  readonly oboGrantJws?: string;
  /** Short-lived Ed25519 Reverse MCP grant JWS for `/v1/mcp/reverse*` (held strictly in memory). */
  readonly reverseMcpToken?: string;
  /** Optional per-attempt loopback bridge secret when talking to `LocalReverseMcpBridge`. */
  readonly localBridgeSecret?: string;
  readonly leaseEpoch?: number;
  readonly traceId?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export class A2ASdkError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;
  readonly rpcCode: number | null;

  constructor(
    message: string,
    statusCode = 500,
    errorCode = "A2A_SDK_ERROR",
    rpcCode: number | null = null,
  ) {
    super(message);
    this.name = "A2ASdkError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.rpcCode = rpcCode;
  }
}

class SseIncrementalParser {
  #lastEventId: string | null = null;
  #eventName = "message";
  #dataLines: string[] = [];

  feedLine(rawLine: string): A2ASseFrame | null {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0) {
      return this.flushEvent();
    }
    if (line.startsWith(":")) {
      return null;
    }
    const colonIdx = line.indexOf(":");
    const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
    let value = colonIdx >= 0 ? line.slice(colonIdx + 1) : "";
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "id") {
      if (!value.includes("\0")) {
        this.#lastEventId = value.length > 0 ? value : null;
      }
    } else if (field === "event") {
      this.#eventName = value || "message";
    } else if (field === "data") {
      this.#dataLines.push(value);
    }
    return null;
  }

  flushEvent(): A2ASseFrame | null {
    if (this.#dataLines.length === 0) {
      this.#eventName = "message";
      return null;
    }
    const rawData = this.#dataLines.join("\n");
    const eventName = this.#eventName;
    this.#dataLines = [];
    this.#eventName = "message";

    if (rawData === "[DONE]") {
      return null;
    }

    let parsedData: A2ATaskEventView | Readonly<Record<string, unknown>> = {
      raw: rawData,
    };
    try {
      const candidate = JSON.parse(rawData) as unknown;
      if (
        candidate !== null &&
        typeof candidate === "object" &&
        !Array.isArray(candidate)
      ) {
        const obj = candidate as Record<string, unknown>;
        if (obj["jsonrpc"] === "2.0") {
          if (obj["error"] !== undefined && obj["error"] !== null) {
            const rpcErr =
              typeof obj["error"] === "object"
                ? (obj["error"] as Record<string, unknown>)
                : {};
            throw new A2ASdkError(
              String(rpcErr["message"] ?? "SSE JSON-RPC error"),
              400,
              "SSE_JSONRPC_ERROR",
              typeof rpcErr["code"] === "number" ? rpcErr["code"] : null,
            );
          }
          if (
            obj["result"] !== null &&
            typeof obj["result"] === "object" &&
            !Array.isArray(obj["result"])
          ) {
            parsedData = obj["result"] as Readonly<Record<string, unknown>>;
          } else {
            parsedData = obj as Readonly<Record<string, unknown>>;
          }
        } else {
          parsedData = obj as Readonly<Record<string, unknown>>;
        }
      }
    } catch (err) {
      if (err instanceof A2ASdkError) {
        throw err;
      }
    }

    return Object.freeze({
      id: this.#lastEventId,
      event: eventName,
      data: parsedData,
      rawData,
    });
  }
}

/**
 * Parses W3C Server-Sent Events (`text/event-stream`) text into structured frames.
 * Preserves persistent `lastEventId` across events and ignores unterminated trailing lines.
 */
export function parseSseFrames(rawStreamText: string): readonly A2ASseFrame[] {
  const normalized = rawStreamText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  // Drop trailing empty split slot if ended with `\n`, or drop incomplete unterminated tail line;
  // per WHATWG SSE spec, only an explicit blank line (`""`) dispatches an event!
  const completeLineCount = Math.max(0, lines.length - 1);
  const parser = new SseIncrementalParser();
  const frames: A2ASseFrame[] = [];

  for (let i = 0; i < completeLineCount; i += 1) {
    const line = lines[i] ?? "";
    const frame = parser.feedLine(line);
    if (frame !== null) {
      frames.push(frame);
    }
  }

  return Object.freeze(frames);
}

/**
 * Incrementally yields `A2ASseFrame` items from a Web `ReadableStream<Uint8Array>` without waiting for EOF.
 */
export async function* iterateSseStream(
  body: ReadableStream<Uint8Array>,
  options: { readonly stopOnFinal?: boolean } = {},
): AsyncGenerator<A2ASseFrame, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseIncrementalParser();
  let carry = "";

  const consumeChunk = (rawChunk: string, isEof: boolean): A2ASseFrame[] => {
    const out: A2ASseFrame[] = [];
    let merged = carry + rawChunk;
    // Hold trailing `\r` across chunk boundary so split `\r\n` never becomes two line breaks!
    let heldTrailingCr = false;
    if (!isEof && merged.endsWith("\r")) {
      merged = merged.slice(0, -1);
      heldTrailingCr = true;
    }
    const normalized = merged.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const parts = normalized.split("\n");
    carry = (parts.pop() ?? "") + (heldTrailingCr ? "\r" : "");
    for (const line of parts) {
      const frame = parser.feedLine(line);
      if (frame !== null) {
        out.push(frame);
      }
    }
    return out;
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      const chunkText = decoder.decode(value, { stream: true });
      if (chunkText.length === 0) {
        continue;
      }
      for (const frame of consumeChunk(chunkText, false)) {
        yield frame;
        if (
          options.stopOnFinal === true &&
          (frame.data as { readonly final?: unknown })["final"] === true
        ) {
          await reader.cancel().catch(() => undefined);
          return;
        }
      }
    }

    const tail = decoder.decode();
    if (tail.length > 0 || carry.endsWith("\r")) {
      for (const frame of consumeChunk(tail, true)) {
        yield frame;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Verifies BotCamp A2A push notification webhook HMAC-SHA256 signatures in constant time.
 */
export function verifyA2AWebhookSignature(
  rawBody: string | Uint8Array,
  signatureHeader: string,
  webhookSecret: string,
): boolean {
  const cleanHeader = signatureHeader.trim().replace(/^sha256=/i, "");
  if (!/^[0-9a-f]{64}$/i.test(cleanHeader) || webhookSecret.length === 0) {
    return false;
  }
  const expectedHex = createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");
  return timingSafeEqual(
    Buffer.from(expectedHex, "hex"),
    Buffer.from(cleanHeader.toLowerCase(), "hex"),
  );
}

interface CachedTaskContext {
  readonly sessionId?: string;
  readonly botHandle?: string;
}

export class BotCampA2AClient {
  readonly #baseUrl: string;
  #bearerToken: string;
  #oboGrantJws: string;
  #reverseMcpToken: string;
  #localBridgeSecret: string;
  #leaseEpoch: number;
  #traceId: string;
  readonly #timeoutMs: number;
  readonly #fetchImpl: typeof fetch;
  readonly #taskContext = new Map<string, CachedTaskContext>();
  readonly #knownSecrets = new Set<string>();

  constructor(options: BotCampA2AClientOptions) {
    this.#baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
    this.#bearerToken = (options.bearerToken ?? "").trim();
    this.#oboGrantJws = (options.oboGrantJws ?? "").trim();
    this.#reverseMcpToken = (options.reverseMcpToken ?? "").trim();
    this.#localBridgeSecret = (options.localBridgeSecret ?? "").trim();
    for (const s of [
      this.#bearerToken,
      this.#oboGrantJws,
      this.#reverseMcpToken,
      this.#localBridgeSecret,
    ]) {
      if (s.length >= 6) {
        this.#knownSecrets.add(s);
      }
    }
    this.#leaseEpoch =
      typeof options.leaseEpoch === "number" && Number.isFinite(options.leaseEpoch)
        ? Math.max(0, Math.trunc(options.leaseEpoch))
        : 0;
    this.#traceId = (options.traceId ?? "").trim();
    this.#timeoutMs = Math.max(500, options.timeoutMs ?? 15_000);
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  setBearerToken(token: string, oboGrantJws?: string): void {
    this.#bearerToken = token.trim();
    if (this.#bearerToken.length >= 6) {
      this.#knownSecrets.add(this.#bearerToken);
    }
    if (oboGrantJws !== undefined) {
      this.#oboGrantJws = oboGrantJws.trim();
      if (this.#oboGrantJws.length >= 6) {
        this.#knownSecrets.add(this.#oboGrantJws);
      }
    }
  }

  setReverseMcpGrant(reverseMcpToken: string, leaseEpoch?: number): void {
    this.#reverseMcpToken = reverseMcpToken.trim();
    if (this.#reverseMcpToken.length >= 6) {
      this.#knownSecrets.add(this.#reverseMcpToken);
    }
    if (typeof leaseEpoch === "number" && Number.isFinite(leaseEpoch)) {
      this.#leaseEpoch = Math.max(0, Math.trunc(leaseEpoch));
    }
  }

  #rememberTaskContext(
    task: A2ATaskView,
    fallbackBotHandle?: string,
  ): A2ATaskView {
    const prev = this.#taskContext.get(task.id);
    const botHandle =
      task.targetBotHandle ?? fallbackBotHandle ?? prev?.botHandle;
    const sessionId = task.sessionId || prev?.sessionId;
    this.#taskContext.set(task.id, {
      ...(sessionId ? { sessionId } : {}),
      ...(botHandle ? { botHandle } : {}),
    });
    return task;
  }

  #redactSecrets(message: string): string {
    let clean = message;
    for (const secret of this.#knownSecrets) {
      if (secret.length >= 6 && clean.includes(secret)) {
        clean = clean.split(secret).join("[REDACTED_TOKEN]");
      }
    }
    return clean;
  }

  #forwardHeaders(
    hasBody: boolean,
    extra?: Readonly<Record<string, string>>,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    if (hasBody) {
      headers["content-type"] = "application/json";
    }
    if (this.#bearerToken.length > 0) {
      headers["authorization"] = `Bearer ${this.#bearerToken}`;
    }
    if (this.#oboGrantJws.length > 0) {
      headers["x-a2a-obo-grant"] = this.#oboGrantJws;
    }
    if (this.#traceId.length > 0) {
      headers["x-trace-id"] = this.#traceId;
    }
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        headers[k] = v;
      }
    }
    return headers;
  }

  #reverseHeaders(hasBody: boolean): Record<string, string> {
    if (
      this.#reverseMcpToken.length === 0 &&
      this.#localBridgeSecret.length === 0
    ) {
      throw new A2ASdkError(
        "Reverse MCP calls require an explicit reverseMcpToken or localBridgeSecret.",
        401,
        "MISSING_REVERSE_MCP_GRANT",
      );
    }
    const headers: Record<string, string> = {
      "x-lease-epoch": String(this.#leaseEpoch),
      "x-runner-lease-epoch": String(this.#leaseEpoch),
    };
    if (hasBody) {
      headers["content-type"] = "application/json";
    }
    if (this.#reverseMcpToken.length > 0) {
      headers["authorization"] = `Bearer ${this.#reverseMcpToken}`;
    }
    if (this.#localBridgeSecret.length > 0) {
      headers["x-botcamp-bridge-secret"] = this.#localBridgeSecret;
    }
    if (this.#traceId.length > 0) {
      headers["x-trace-id"] = this.#traceId;
    }
    return headers;
  }

  async #fetchJson<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await this.#fetchImpl(`${this.#baseUrl}${path}`, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (err) {
      throw new A2ASdkError(
        this.#redactSecrets(err instanceof Error ? err.message : String(err)),
        503,
        "NETWORK_ERROR",
      );
    }

    const rawText = await response.text();
    let parsed: unknown = null;
    let parseOk = false;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText) as unknown;
        parseOk = true;
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      let errCode = `HTTP_${String(response.status)}`;
      let errMsg = `Request to ${path} failed with HTTP ${String(response.status)}.`;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if (obj["error"] !== null && typeof obj["error"] === "object") {
          const inner = obj["error"] as Record<string, unknown>;
          if (typeof inner["code"] === "string") errCode = inner["code"];
          if (typeof inner["message"] === "string") errMsg = inner["message"];
        }
      }
      throw new A2ASdkError(
        this.#redactSecrets(errMsg),
        response.status,
        this.#redactSecrets(errCode),
      );
    }

    if (!parseOk || parsed === null || typeof parsed !== "object") {
      throw new A2ASdkError(
        `Invalid or empty JSON response from ${path}.`,
        502,
        "INVALID_JSON_RESPONSE",
      );
    }

    return parsed as T;
  }

  // ─── Pillar 2: Agent Card Discovery & Directory ───────────────────────────

  async discoverGatewayCard(): Promise<A2AAgentCard> {
    try {
      return await this.#fetchJson<A2AAgentCard>("/.well-known/agent.json", {
        method: "GET",
        headers: this.#forwardHeaders(false),
      });
    } catch {
      return this.#fetchJson<A2AAgentCard>("/.well-known/agent-card.json", {
        method: "GET",
        headers: this.#forwardHeaders(false),
      });
    }
  }

  async discoverBotCard(botHandleOrId: string): Promise<A2AAgentCard> {
    const encoded = encodeURIComponent(botHandleOrId);
    try {
      return await this.#fetchJson<A2AAgentCard>(
        `/v1/a2a/bots/${encoded}/agent-card.json`,
        {
          method: "GET",
          headers: this.#forwardHeaders(false),
        },
      );
    } catch {
      return this.#fetchJson<A2AAgentCard>(
        `/v1/a2a/bots/${encoded}/agent.json`,
        {
          method: "GET",
          headers: this.#forwardHeaders(false),
        },
      );
    }
  }

  async fetchJwks(): Promise<{
    readonly keys: readonly Readonly<Record<string, unknown>>[];
  }> {
    return this.#fetchJson("/.well-known/jwks.json", {
      method: "GET",
      headers: this.#forwardHeaders(false),
    });
  }

  async searchDirectory(params: {
    readonly q?: string;
    readonly skill_id?: string;
    readonly tag?: string;
    readonly online_only?: boolean;
    readonly permission_profile?: A2APermissionProfile;
  } = {}): Promise<{ readonly cards: readonly A2AAgentCard[] }> {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.skill_id) qs.set("skill_id", params.skill_id);
    if (params.tag) qs.set("tag", params.tag);
    if (params.online_only !== undefined) {
      qs.set("online_only", params.online_only ? "1" : "0");
    }
    if (params.permission_profile) {
      qs.set("permission_profile", params.permission_profile);
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.#fetchJson(`/v1/a2a/directory${suffix}`, {
      method: "GET",
      headers: this.#forwardHeaders(false),
    });
  }

  // ─── Pillar 2: Open A2A JSON-RPC 2.0 & SSE Wire Protocol ──────────────────

  async rpc<T = unknown>(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    options: {
      readonly botHandleOrId?: string;
      readonly requestId?: string | number;
    } = {},
  ): Promise<T> {
    const endpoint = options.botHandleOrId
      ? `/v1/a2a/bots/${encodeURIComponent(options.botHandleOrId)}/rpc`
      : "/a2a";
    const rpcPayload = {
      jsonrpc: "2.0" as const,
      id: options.requestId ?? `rpc_${randomUUID()}`,
      method,
      params,
    };

    const envelope = await this.#fetchJson<Record<string, unknown>>(endpoint, {
      method: "POST",
      headers: this.#forwardHeaders(true),
      body: JSON.stringify(rpcPayload),
    });

    if (envelope["error"] !== undefined && envelope["error"] !== null) {
      const rpcErr =
        typeof envelope["error"] === "object"
          ? (envelope["error"] as Record<string, unknown>)
          : {};
      throw new A2ASdkError(
        this.#redactSecrets(String(rpcErr["message"] ?? "JSON-RPC error")),
        400,
        "JSONRPC_ERROR",
        typeof rpcErr["code"] === "number" ? rpcErr["code"] : null,
      );
    }

    if (
      envelope["jsonrpc"] !== "2.0" ||
      envelope["id"] !== rpcPayload.id ||
      !Object.prototype.hasOwnProperty.call(envelope, "result") ||
      envelope["result"] === undefined ||
      envelope["result"] === null
    ) {
      throw new A2ASdkError(
        `Invalid JSON-RPC 2.0 response envelope for method "${method}".`,
        502,
        "INVALID_JSONRPC_RESPONSE",
      );
    }

    return envelope["result"] as T;
  }

  async sendTask(input: {
    readonly id?: string;
    readonly sessionId?: string;
    readonly botHandle?: string;
    readonly text?: string;
    readonly message?: A2AWireMessage;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): Promise<A2ATaskView> {
    const taskId = input.id ?? `task_${randomUUID()}`;
    const cached = this.#taskContext.get(taskId);
    const effectiveSessionId = input.sessionId ?? cached?.sessionId;
    const effectiveBotHandle = input.botHandle ?? cached?.botHandle;
    const message: A2AWireMessage =
      input.message ?? {
        role: "user",
        parts: [{ type: "text", text: input.text ?? "" }],
      };
    const params: Record<string, unknown> = {
      id: taskId,
      ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
      ...(effectiveBotHandle ? { targetBotHandle: effectiveBotHandle } : {}),
      message,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };
    const task = await this.rpc<A2ATaskView>(
      "tasks/send",
      params,
      effectiveBotHandle ? { botHandleOrId: effectiveBotHandle } : {},
    );
    return this.#rememberTaskContext(task, effectiveBotHandle);
  }

  /**
   * Continues an `input-required` A2A task on the exact same `task.id` & remembered `sessionId` / `botHandle`.
   */
  async continueInputRequiredTask(
    taskId: string,
    followUpText: string,
    options: {
      readonly sessionId?: string;
      readonly botHandle?: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    } = {},
  ): Promise<A2ATaskView> {
    return this.sendTask({
      id: taskId,
      text: followUpText,
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options.botHandle ? { botHandle: options.botHandle } : {}),
      ...(options.metadata ? { metadata: options.metadata } : {}),
    });
  }

  async getTask(
    taskId: string,
    options: {
      readonly historyLength?: number;
      readonly botHandle?: string;
    } = {},
  ): Promise<A2ATaskView> {
    const effectiveBotHandle =
      options.botHandle ?? this.#taskContext.get(taskId)?.botHandle;
    const task = await this.rpc<A2ATaskView>(
      "tasks/get",
      {
        id: taskId,
        ...(typeof options.historyLength === "number"
          ? { historyLength: options.historyLength }
          : {}),
      },
      effectiveBotHandle ? { botHandleOrId: effectiveBotHandle } : {},
    );
    return this.#rememberTaskContext(task, effectiveBotHandle);
  }

  async cancelTask(
    taskId: string,
    options: { readonly botHandle?: string } = {},
  ): Promise<A2ATaskView> {
    const effectiveBotHandle =
      options.botHandle ?? this.#taskContext.get(taskId)?.botHandle;
    const task = await this.rpc<A2ATaskView>(
      "tasks/cancel",
      { id: taskId },
      effectiveBotHandle ? { botHandleOrId: effectiveBotHandle } : {},
    );
    return this.#rememberTaskContext(task, effectiveBotHandle);
  }

  async setPushNotification(
    taskId: string,
    config: {
      readonly url: string;
      readonly token?: string;
    },
    options: { readonly botHandle?: string } = {},
  ): Promise<Readonly<Record<string, unknown>>> {
    const effectiveBotHandle =
      options.botHandle ?? this.#taskContext.get(taskId)?.botHandle;
    return this.rpc<Readonly<Record<string, unknown>>>(
      "tasks/pushNotification/set",
      {
        id: taskId,
        pushNotificationConfig: config,
      },
      effectiveBotHandle ? { botHandleOrId: effectiveBotHandle } : {},
    );
  }

  /**
   * Incrementally streams `tasks/sendSubscribe` SSE frames as they arrive on the wire.
   */
  async *streamSendSubscribe(input: {
    readonly id?: string;
    readonly sessionId?: string;
    readonly botHandle?: string;
    readonly text: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
    readonly stopOnFinal?: boolean;
  }): AsyncGenerator<A2ASseFrame, void, undefined> {
    const taskId = input.id ?? `task_${randomUUID()}`;
    const cached = this.#taskContext.get(taskId);
    const effectiveBotHandle = input.botHandle ?? cached?.botHandle;
    const effectiveSessionId = input.sessionId ?? cached?.sessionId;
    this.#taskContext.set(taskId, {
      ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
      ...(effectiveBotHandle ? { botHandle: effectiveBotHandle } : {}),
    });
    const subRpcId = `sub_${randomUUID()}`;
    const rememberSseFrame = (frame: A2ASseFrame): A2ASseFrame => {
      const d = frame.data as Record<string, unknown>;
      if (
        d["jsonrpc"] === "2.0" &&
        d["id"] !== undefined &&
        d["id"] !== subRpcId
      ) {
        return frame;
      }
      const inner =
        d["jsonrpc"] === "2.0" &&
        d["result"] !== null &&
        typeof d["result"] === "object" &&
        !Array.isArray(d["result"])
          ? (d["result"] as Record<string, unknown>)
          : d;
      const frameTaskId =
        typeof inner["id"] === "string"
          ? inner["id"]
          : typeof inner["task_id"] === "string"
            ? inner["task_id"]
            : typeof d["task_id"] === "string"
              ? d["task_id"]
              : undefined;
      if (frameTaskId !== undefined && frameTaskId !== taskId) {
        return frame;
      }
      const prev = this.#taskContext.get(taskId);
      const frameSession =
        typeof inner["sessionId"] === "string" && inner["sessionId"].length > 0
          ? inner["sessionId"]
          : typeof inner["session_id"] === "string" &&
              inner["session_id"].length > 0
            ? inner["session_id"]
            : typeof d["sessionId"] === "string" && d["sessionId"].length > 0
              ? d["sessionId"]
              : typeof d["session_id"] === "string" &&
                  d["session_id"].length > 0
                ? d["session_id"]
                : (prev?.sessionId ?? effectiveSessionId);
      const frameBot =
        typeof inner["targetBotHandle"] === "string" &&
        inner["targetBotHandle"].length > 0
          ? inner["targetBotHandle"]
          : typeof d["targetBotHandle"] === "string" &&
              d["targetBotHandle"].length > 0
            ? d["targetBotHandle"]
            : (prev?.botHandle ?? effectiveBotHandle);
      this.#taskContext.set(taskId, {
        ...(frameSession ? { sessionId: frameSession } : {}),
        ...(frameBot ? { botHandle: frameBot } : {}),
      });
      return frame;
    };
    const endpoint = effectiveBotHandle
      ? `/v1/a2a/bots/${encodeURIComponent(effectiveBotHandle)}/rpc`
      : "/a2a";
    const rpcPayload = {
      jsonrpc: "2.0" as const,
      id: subRpcId,
      method: "tasks/sendSubscribe",
      params: {
        id: taskId,
        ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
        ...(effectiveBotHandle ? { targetBotHandle: effectiveBotHandle } : {}),
        message: {
          role: "user",
          parts: [{ type: "text", text: input.text }],
        },
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
    };

    const response = await this.#fetchImpl(`${this.#baseUrl}${endpoint}`, {
      method: "POST",
      headers: this.#forwardHeaders(true, {
        accept: "text/event-stream, application/json",
      }),
      body: JSON.stringify(rpcPayload),
      redirect: "error",
      signal: AbortSignal.timeout(this.#timeoutMs),
    });

    if (!response.ok) {
      throw new A2ASdkError(
        `tasks/sendSubscribe failed with HTTP ${String(response.status)}.`,
        response.status,
      );
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("text/event-stream")) {
      try {
        if (response.body) {
          for await (const frame of iterateSseStream(response.body, {
            stopOnFinal: input.stopOnFinal ?? true,
          })) {
            yield rememberSseFrame(frame);
          }
          return;
        }
        const rawText = await response.text();
        for (const frame of parseSseFrames(rawText)) {
          yield rememberSseFrame(frame);
        }
        return;
      } catch (err) {
        if (err instanceof A2ASdkError) {
          throw new A2ASdkError(
            this.#redactSecrets(err.message),
            err.statusCode,
            err.errorCode,
            err.rpcCode,
          );
        }
        throw new A2ASdkError(
          this.#redactSecrets(err instanceof Error ? err.message : String(err)),
        );
      }
    }

    const rawText = await response.text();
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (parsed["error"] !== undefined && parsed["error"] !== null) {
      const rpcErr =
        typeof parsed["error"] === "object"
          ? (parsed["error"] as Record<string, unknown>)
          : {};
      throw new A2ASdkError(
        this.#redactSecrets(
          String(rpcErr["message"] ?? "tasks/sendSubscribe error"),
        ),
        400,
        "JSONRPC_ERROR",
        typeof rpcErr["code"] === "number" ? rpcErr["code"] : null,
      );
    }
    if (
      parsed["jsonrpc"] !== "2.0" ||
      parsed["id"] !== subRpcId ||
      parsed["result"] === undefined ||
      parsed["result"] === null ||
      typeof parsed["result"] !== "object" ||
      Array.isArray(parsed["result"])
    ) {
      throw new A2ASdkError(
        "Invalid JSON-RPC response from tasks/sendSubscribe.",
        502,
        "INVALID_JSONRPC_RESPONSE",
      );
    }
    const resultData = parsed["result"] as Readonly<Record<string, unknown>>;
    const respTaskId =
      typeof resultData["id"] === "string"
        ? resultData["id"]
        : typeof resultData["task_id"] === "string"
          ? resultData["task_id"]
          : undefined;
    if (respTaskId !== undefined && respTaskId !== taskId) {
      throw new A2ASdkError(
        "tasks/sendSubscribe returned mismatched task ID.",
        502,
        "INVALID_JSONRPC_RESPONSE",
      );
    }
    yield rememberSseFrame(
      Object.freeze({
        id: "1",
        event: "status",
        data: resultData,
        rawData: JSON.stringify(resultData),
      }),
    );
  }

  async sendSubscribe(input: {
    readonly id?: string;
    readonly sessionId?: string;
    readonly botHandle?: string;
    readonly text: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): Promise<readonly A2ASseFrame[]> {
    const frames: A2ASseFrame[] = [];
    for await (const frame of this.streamSendSubscribe({
      ...input,
      stopOnFinal: true,
    })) {
      frames.push(frame);
    }
    return Object.freeze(frames);
  }

  /**
   * Incrementally streams durable SSE events from `GET /v1/a2a/tasks/{taskId}/events`.
   */
  async *iterateTaskEvents(
    taskId: string,
    options: {
      readonly afterSeq?: number;
      readonly lastEventId?: string;
      readonly stopOnFinal?: boolean;
    } = {},
  ): AsyncGenerator<A2ASseFrame, void, undefined> {
    const qs = new URLSearchParams();
    if (typeof options.afterSeq === "number" && options.afterSeq >= 0) {
      qs.set("after_seq", String(Math.trunc(options.afterSeq)));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const extraHeaders: Record<string, string> = {
      accept: "text/event-stream",
    };
    if (options.lastEventId) {
      extraHeaders["Last-Event-ID"] = options.lastEventId;
    }

    const response = await this.#fetchImpl(
      `${this.#baseUrl}/v1/a2a/tasks/${encodeURIComponent(taskId)}/events${suffix}`,
      {
        method: "GET",
        headers: this.#forwardHeaders(false, extraHeaders),
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
      },
    );
    if (!response.ok) {
      throw new A2ASdkError(
        `SSE stream /v1/a2a/tasks/${taskId}/events failed with HTTP ${String(response.status)}.`,
        response.status,
      );
    }
    try {
      if (response.body) {
        for await (const frame of iterateSseStream(response.body, {
          stopOnFinal: options.stopOnFinal ?? true,
        })) {
          yield frame;
        }
        return;
      }
      const rawText = await response.text();
      for (const frame of parseSseFrames(rawText)) {
        yield frame;
      }
    } catch (err) {
      if (err instanceof A2ASdkError) {
        throw new A2ASdkError(
          this.#redactSecrets(err.message),
          err.statusCode,
          err.errorCode,
          err.rpcCode,
        );
      }
      throw new A2ASdkError(
        this.#redactSecrets(err instanceof Error ? err.message : String(err)),
      );
    }
  }

  async streamTaskEvents(
    taskId: string,
    options: {
      readonly afterSeq?: number;
      readonly lastEventId?: string;
    } = {},
  ): Promise<readonly A2ASseFrame[]> {
    const frames: A2ASseFrame[] = [];
    for await (const frame of this.iterateTaskEvents(taskId, {
      ...options,
      stopOnFinal: true,
    })) {
      frames.push(frame);
    }
    return Object.freeze(frames);
  }

  // ─── Pillar 3: Reverse MCP Tool Bridge ────────────────────────────────────

  async listReverseTools(): Promise<readonly ReverseMcpToolDescriptor[]> {
    const res = await this.#fetchJson<{
      readonly tools?: unknown;
    }>("/v1/mcp/reverse/tools", {
      method: "GET",
      headers: this.#reverseHeaders(false),
    });
    if (!Array.isArray(res.tools)) {
      throw new A2ASdkError(
        "Reverse MCP tools endpoint did not return a tools array.",
        502,
        "INVALID_UPSTREAM_RESPONSE",
      );
    }
    return res.tools as readonly ReverseMcpToolDescriptor[];
  }

  async callReverseTool(
    toolName: ReverseMcpToolName,
    args: Readonly<Record<string, unknown>> = {},
    options: {
      readonly idempotencyKey?: string;
      readonly useJsonRpc?: boolean;
    } = {},
  ): Promise<ReverseMcpToolCallResult> {
    if (options.useJsonRpc) {
      const mcpReqId = `mcp_${randomUUID()}`;
      const rpcRes = await this.#fetchJson<Record<string, unknown>>(
        "/v1/mcp/reverse",
        {
          method: "POST",
          headers: this.#reverseHeaders(true),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: mcpReqId,
            method: "tools/call",
            params: {
              name: toolName,
              arguments: args,
              ...(options.idempotencyKey
                ? { idempotency_key: options.idempotencyKey }
                : {}),
            },
          }),
        },
      );
      if (rpcRes["error"] !== undefined && rpcRes["error"] !== null) {
        const errObj =
          typeof rpcRes["error"] === "object"
            ? (rpcRes["error"] as Record<string, unknown>)
            : {};
        throw new A2ASdkError(
          this.#redactSecrets(String(errObj["message"] ?? "Reverse MCP error")),
          400,
          "REVERSE_MCP_RPC_ERROR",
          typeof errObj["code"] === "number" ? errObj["code"] : null,
        );
      }
      if (
        rpcRes["jsonrpc"] !== "2.0" ||
        rpcRes["id"] !== mcpReqId ||
        rpcRes["result"] === null ||
        typeof rpcRes["result"] !== "object" ||
        Array.isArray(rpcRes["result"]) ||
        Object.keys(rpcRes["result"] as Record<string, unknown>).length === 0
      ) {
        throw new A2ASdkError(
          `Invalid Reverse MCP JSON-RPC response for "${toolName}".`,
          502,
          "INVALID_JSONRPC_RESPONSE",
        );
      }
      const r = rpcRes["result"] as Record<string, unknown>;
      if (
        (r["tool_name"] !== undefined && r["tool_name"] !== toolName) ||
        !(
          (r["structuredContent"] !== null &&
            typeof r["structuredContent"] === "object" &&
            !Array.isArray(r["structuredContent"])) ||
          (r["data"] !== null &&
            typeof r["data"] === "object" &&
            !Array.isArray(r["data"])) ||
          Array.isArray(r["content"])
        )
      ) {
        throw new A2ASdkError(
          `Invalid Reverse MCP JSON-RPC result payload for "${toolName}".`,
          502,
          "INVALID_JSONRPC_RESPONSE",
        );
      }
      const data =
        r["structuredContent"] !== null &&
        typeof r["structuredContent"] === "object" &&
        !Array.isArray(r["structuredContent"])
          ? (r["structuredContent"] as Readonly<Record<string, unknown>>)
          : r["data"] !== null &&
              typeof r["data"] === "object" &&
              !Array.isArray(r["data"])
            ? (r["data"] as Readonly<Record<string, unknown>>)
            : r;
      return Object.freeze({
        ok: r["isError"] !== true && r["ok"] !== false,
        tool_name: toolName,
        trace_id: typeof r["trace_id"] === "string" ? r["trace_id"] : "",
        data,
      });
    }

    const res = await this.#fetchJson<Record<string, unknown>>(
      "/v1/mcp/reverse",
      {
        method: "POST",
        headers: this.#reverseHeaders(true),
        body: JSON.stringify({
          tool_name: toolName,
          arguments: args,
          ...(options.idempotencyKey
            ? { idempotency_key: options.idempotencyKey }
            : {}),
        }),
      },
    );
    if (
      typeof res["ok"] !== "boolean" ||
      res["data"] === null ||
      typeof res["data"] !== "object" ||
      Array.isArray(res["data"]) ||
      (res["tool_name"] !== undefined && res["tool_name"] !== toolName)
    ) {
      throw new A2ASdkError(
        `Invalid Reverse MCP response envelope for "${toolName}".`,
        502,
        "INVALID_UPSTREAM_RESPONSE",
      );
    }
    return Object.freeze({
      ok: res["ok"],
      tool_name: toolName,
      trace_id: typeof res["trace_id"] === "string" ? res["trace_id"] : "",
      data: res["data"] as Readonly<Record<string, unknown>>,
    });
  }

  readContext(args: {
    readonly task_id?: string;
    readonly thread_id?: string;
    readonly max_messages?: number;
  } = {}): Promise<ReverseMcpToolCallResult> {
    return this.callReverseTool("context.read", args);
  }

  readArtifact(args: {
    readonly task_id?: string;
    readonly artifact_id?: string;
    readonly filename?: string;
    readonly revision?: number;
  }): Promise<ReverseMcpToolCallResult> {
    return this.callReverseTool("artifact.read", args);
  }

  proposeHandoff(args: {
    readonly task_id: string;
    readonly target_bot_handle: string;
    readonly goal_summary: string;
    readonly permission_profile?: A2APermissionProfile;
    readonly allowed_paths?: readonly string[];
    readonly max_tokens?: number;
    readonly idempotency_key?: string;
  }): Promise<ReverseMcpToolCallResult> {
    const idempotencyKey = args.idempotency_key ?? `idem_${randomUUID()}`;
    return this.callReverseTool(
      "handoff.propose",
      { ...args, idempotency_key: idempotencyKey },
      { idempotencyKey },
    );
  }

  submitArtifactVersion(args: {
    readonly task_id?: string;
    readonly filename: string;
    readonly content: string;
    readonly language?: string;
    readonly summary?: string;
    readonly expected_base_sha256?: string | null;
    readonly idempotency_key?: string;
  }): Promise<ReverseMcpToolCallResult> {
    const idempotencyKey = args.idempotency_key ?? `idem_${randomUUID()}`;
    return this.callReverseTool(
      "artifact.submit_version",
      { ...args, idempotency_key: idempotencyKey },
      { idempotencyKey },
    );
  }
}

export interface A2ASelfTestSummary {
  readonly ok: true;
  readonly gatewayHandle: string;
  readonly targetBotHandle: string;
  readonly taskId: string;
  readonly multiTurnContinued: true;
  readonly sseEventCount: number;
  readonly replayEventCount: number;
  readonly canceledState: "canceled";
  readonly reverseToolCount: number;
  readonly handoffProposalDispatched: boolean;
  readonly submittedArtifactVersion: true;
}

/**
 * Runs a strict end-to-end forward + reverse A2A self-test against a live BotCamp server or test harness.
 * Never claims jobs or mutates preauthorizations on pre-existing caller accounts.
 */
function extractGrantClaimsFromJws(
  token: string,
): { readonly taskId?: string; readonly leaseEpoch?: number } {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return {};
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    return {
      ...(typeof decoded["task_id"] === "string" && decoded["task_id"]
        ? { taskId: decoded["task_id"] }
        : {}),
      ...(typeof decoded["lease_epoch"] === "number" &&
      Number.isFinite(decoded["lease_epoch"])
        ? { leaseEpoch: decoded["lease_epoch"] }
        : {}),
    };
  } catch {
    return {};
  }
}

export async function runA2ASelfTest(
  baseUrl: string,
  options: {
    readonly bearerToken?: string;
    readonly reverseMcpToken?: string;
    readonly reverseTaskId?: string;
    readonly botHandle?: string;
    readonly leaseEpoch?: number;
    readonly fetchImpl?: typeof fetch;
  } = {},
): Promise<A2ASelfTestSummary> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const explicitReverseTokenProvided = options.reverseMcpToken !== undefined;
  const explicitReverseTaskProvided =
    typeof options.reverseTaskId === "string" &&
    options.reverseTaskId.trim().length > 0;
  let bearerToken =
    options.bearerToken ?? process.env["BOTCAMP_A2A_TOKEN"] ?? "";
  let reverseToken =
    options.reverseMcpToken ?? process.env["BOTCAMP_REVERSE_MCP_TOKEN"] ?? "";
  let reverseTaskId =
    options.reverseTaskId ?? process.env["BOTCAMP_REVERSE_MCP_TASK_ID"] ?? "";
  let leaseEpoch =
    options.leaseEpoch ??
    (process.env["BOTCAMP_LEASE_EPOCH"]
      ? Number(process.env["BOTCAMP_LEASE_EPOCH"])
      : 1);
  let targetBotHandle =
    options.botHandle ?? process.env["BOTCAMP_A2A_BOT"] ?? "";
  let peerBotHandle = "";
  let isIsolatedEphemeralOwner = false;
  const ephemeralBotHandles: string[] = [];
  let ephemeralPreauthBots: {
    readonly sourceBot: string;
    readonly targetBot: string;
  } | null = null;
  let claimedRunnerJob: {
    readonly jobId: string;
    readonly deviceCredential: string;
    readonly taskGrantToken: string;
    readonly leaseEpoch: number;
  } | null = null;

  const selfTestSecrets = new Set<string>();
  const trackSecret = (val: string | undefined): void => {
    if (typeof val === "string" && val.trim().length >= 6) {
      selfTestSecrets.add(val.trim());
    }
  };
  trackSecret(bearerToken);
  trackSecret(reverseToken);
  trackSecret(process.env["BOTCAMP_A2A_TOKEN"]);
  trackSecret(process.env["BOTCAMP_REVERSE_MCP_TOKEN"]);

  const redactSelfTestDiag = (msg: string): string => {
    let out = msg;
    for (const s of selfTestSecrets) {
      if (out.includes(s)) {
        out = out.split(s).join("[REDACTED_TOKEN]");
      }
    }
    return out;
  };

  // Auto-bootstrap an isolated ephemeral account with a random one-time password ONLY when no caller bearerToken was provided
  if (bearerToken.length === 0) {
    const suffix = randomUUID().slice(0, 8);
    const ephemeralPassword = `Ephem_${randomUUID()}!9A`;
    trackSecret(ephemeralPassword);
    try {
      const regRes = await fetchFn(`${cleanBase}/v1/platform/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        redirect: "error",
        body: JSON.stringify({
          handle: `ts_sdk_${suffix}`,
          display_name: "TS A2A SDK Self-Test",
          password: ephemeralPassword,
        }),
      });
      if (regRes.ok) {
        const regBody = (await regRes.json()) as {
          readonly session_token?: string;
        };
        if (typeof regBody.session_token === "string") {
          bearerToken = regBody.session_token;
          trackSecret(bearerToken);
          isIsolatedEphemeralOwner = true;
          // Ignore ambient env reverse grants when an isolated ephemeral owner was created!
          if (!explicitReverseTokenProvided && !explicitReverseTaskProvided) {
            reverseToken = "";
            reverseTaskId = "";
          }
        }
      }
    } catch {
      // Non-gateway mock servers do not expose /v1/platform/auth/register
    }
  }

  // Guard against mutating an existing real task via ambient env JWS grant without explicit `--task-id` confirmation!
  if (!explicitReverseTokenProvided && reverseToken.length > 0) {
    const ambientClaims = extractGrantClaimsFromJws(reverseToken);
    if (
      typeof ambientClaims.taskId === "string" &&
      ambientClaims.taskId.length > 0 &&
      (!explicitReverseTaskProvided ||
        options.reverseTaskId?.trim() !== ambientClaims.taskId)
    ) {
      throw new A2ASdkError(
        "Refusing to run mutating Reverse MCP self-test with ambient BOTCAMP_REVERSE_MCP_TOKEN without explicit matching --task-id.",
        400,
        "AMBIENT_GRANT_TASK_PROTECTION",
      );
    }
  }

  const client = new BotCampA2AClient({
    baseUrl: cleanBase,
    bearerToken,
    reverseMcpToken: reverseToken,
    leaseEpoch,
    fetchImpl: fetchFn,
  });

  try {
    // 1. Discovery
    const gatewayCard = await client.discoverGatewayCard();
    await client.fetchJwks();
    const directory = await client.searchDirectory();

    if (isIsolatedEphemeralOwner && targetBotHandle.length === 0) {
      const suffix = randomUUID().slice(0, 8);
      const botARes = await fetchFn(`${cleanBase}/v1/platform/bots`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearerToken}`,
        },
        redirect: "error",
        body: JSON.stringify({
          handle: `ts_agent_${suffix}`,
          display_name: "TS A2A Primary Bot",
          bot_engine: "local_oar",
          oar_runtime_family: "codex",
        }),
      });
      if (botARes.ok) {
        const aJson = (await botARes.json()) as {
          readonly bot?: { readonly handle?: string };
        };
        if (aJson.bot?.handle) {
          targetBotHandle = aJson.bot.handle;
          ephemeralBotHandles.push(targetBotHandle);
        }
      }
      const botBRes = await fetchFn(`${cleanBase}/v1/platform/bots`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearerToken}`,
        },
        redirect: "error",
        body: JSON.stringify({
          handle: `ts_peer_${suffix}`,
          display_name: "TS A2A Peer Auditor Bot",
          bot_engine: "local_oar",
          oar_runtime_family: "codex",
        }),
      });
      if (botBRes.ok) {
        const bJson = (await botBRes.json()) as {
          readonly bot?: { readonly handle?: string };
        };
        if (bJson.bot?.handle) {
          peerBotHandle = bJson.bot.handle;
          ephemeralBotHandles.push(peerBotHandle);
        }
      }
      if (targetBotHandle.length === 0 || peerBotHandle.length === 0) {
        throw new A2ASdkError(
          "Failed to bootstrap isolated ephemeral bots for self-test.",
        );
      }
    }

    if (targetBotHandle.length === 0) {
      targetBotHandle = directory.cards[0]?.handle ?? gatewayCard.handle;
    }
    if (peerBotHandle.length === 0) {
      peerBotHandle =
        directory.cards.find((c) => c.handle !== targetBotHandle)?.handle ??
        targetBotHandle;
    }

    await client.discoverBotCard(targetBotHandle);

    // 2. Forward `tasks/send` -> `input-required` -> multi-turn continuation on same `task.id` & `sessionId`
    const sentTask = await client.sendTask({
      botHandle: targetBotHandle,
      text: "[NEED_INPUT] 请评估我们的微服务网关升级方案（暂未说明具体 QPS 与预算，请先向我追问确认）",
      metadata: {
        request_input_required: true,
        require_clarification: true,
      },
    });
    if (sentTask.status.state !== "input-required") {
      throw new A2ASdkError(
        redactSelfTestDiag(
          `Expected initial task state "input-required", got "${sentTask.status.state}".`,
        ),
      );
    }

    // Exercise stateful continuation (remembered sessionId & botHandle)
    const continued = await client.continueInputRequiredTask(
      sentTask.id,
      "峰值 5,000 QPS，预算 6 万元，交付周期 3 周，请给出最终方案。",
    );
    if (continued.id !== sentTask.id) {
      throw new A2ASdkError(
        "Multi-turn continuation failed to preserve task.id.",
      );
    }
    if (continued.sessionId !== sentTask.sessionId) {
      throw new A2ASdkError(
        "Multi-turn continuation failed to preserve sessionId.",
      );
    }

    const fetchedTask = await client.getTask(sentTask.id);
    if (
      fetchedTask.id !== sentTask.id ||
      fetchedTask.sessionId !== sentTask.sessionId
    ) {
      throw new A2ASdkError("tasks/get returned mismatched task or sessionId.");
    }

    // 3. Forward `tasks/sendSubscribe` + durable `/events` SSE replay
    const sseTaskId = `task_sse_${randomUUID()}`;
    const subFrames = await client.sendSubscribe({
      id: sseTaskId,
      botHandle: targetBotHandle,
      text: "生成一份简短的 A2A 互操作检查清单。",
    });
    if (subFrames.length < 1) {
      throw new A2ASdkError(
        "Expected >= 1 SSE frame from tasks/sendSubscribe.",
      );
    }
    const replayFrames = await client.streamTaskEvents(sseTaskId, {
      afterSeq: 0,
    });
    if (replayFrames.length < 1) {
      throw new A2ASdkError(
        "Expected >= 1 replayed SSE frame from GET /v1/a2a/tasks/:id/events.",
      );
    }

    // 4. Forward `tasks/cancel`
    const cancelCandidate = await client.sendTask({
      botHandle: targetBotHandle,
      text: "[NEED_INPUT] 待取消的长耗时巡检任务（请保持挂起等待补充参数）",
      metadata: {
        request_input_required: true,
        require_clarification: true,
        hold_for_cancel: true,
      },
    });
    const canceledTask = await client.cancelTask(cancelCandidate.id);
    if (canceledTask.status.state !== "canceled") {
      throw new A2ASdkError(
        `Expected canceled task state "canceled", got "${canceledTask.status.state}".`,
      );
    }

    // 5. Mint an isolated Reverse MCP grant ONLY within our fresh ephemeral owner queue
    if (reverseToken.length === 0 && isIsolatedEphemeralOwner) {
      const intentRes = await fetchFn(
        `${cleanBase}/v1/platform/runner/pair-intents`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${bearerToken}`,
          },
          redirect: "error",
          body: JSON.stringify({ device_label: "TS SDK Ephemeral Runner" }),
        },
      );
      if (intentRes.ok) {
        const intent = (await intentRes.json()) as {
          readonly short_code: string;
        };
        const exchRes = await fetchFn(`${cleanBase}/v1/runner/pair-exchange`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          redirect: "error",
          body: JSON.stringify({
            short_code: intent.short_code,
            device_label: "TS SDK Ephemeral Runner",
          }),
        });
        if (exchRes.ok) {
          const exch = (await exchRes.json()) as {
            readonly credential_token: string;
          };
          trackSecret(exch.credential_token);
          await fetchFn(`${cleanBase}/v1/runner/heartbeat`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-device-credential": exch.credential_token,
            },
            redirect: "error",
            body: JSON.stringify({
              paused_locally: false,
              active_workspace_roots: [],
              runtime_inspections: [],
            }),
          });

          const preauthRes = await fetchFn(
            `${cleanBase}/v1/platform/a2a/preauthorizations`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${bearerToken}`,
              },
              redirect: "error",
              body: JSON.stringify({
                source_bot_handle: targetBotHandle,
                target_bot_handle: peerBotHandle,
                enabled: true,
              }),
            },
          );
          if (preauthRes.ok) {
            ephemeralPreauthBots = {
              sourceBot: targetBotHandle,
              targetBot: peerBotHandle,
            };
          }

          let expectedDagTaskId = "";
          let expectedDagNodeId = "";
          let expectedDagTraceId = "";
          const dagRes = await fetchFn(`${cleanBase}/v1/platform/a2a/dags`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${bearerToken}`,
            },
            redirect: "error",
            body: JSON.stringify({
              title: "TS SDK Self-Test DAG",
              total_budget_tokens: 4000,
              nodes: [
                {
                  node_key: "n1",
                  label: "Primary Node",
                  primary_bot_handle: targetBotHandle,
                  permission_profile: "managed_workspace",
                  prompt: "Run Reverse MCP verification.",
                },
              ],
            }),
          });
          if (dagRes.ok) {
            const dagJson = (await dagRes.json()) as {
              readonly run?: {
                readonly root_task_id?: string;
                readonly trace_id?: string;
                readonly nodes?: readonly { readonly node_id?: string }[];
              };
            };
            expectedDagTaskId = dagJson.run?.root_task_id ?? "";
            expectedDagTraceId = dagJson.run?.trace_id ?? "";
            expectedDagNodeId = dagJson.run?.nodes?.[0]?.node_id ?? "";
          }
          if (expectedDagTaskId.length === 0 || expectedDagNodeId.length === 0) {
            throw new A2ASdkError(
              "Failed to create ephemeral self-test DAG run for Reverse MCP grant bootstrap.",
            );
          }

          const claimRes = await fetchFn(`${cleanBase}/v1/runner/jobs/claim`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-device-credential": exch.credential_token,
            },
            redirect: "error",
            body: JSON.stringify({}),
          });
          if (claimRes.ok) {
            const claimJson = (await claimRes.json()) as {
              readonly job?: {
                readonly job_id: string;
                readonly job_kind?: string;
                readonly bot_handle?: string;
                readonly task_id?: string | null;
                readonly dag_node_id?: string | null;
                readonly trace_id?: string | null;
                readonly reverse_mcp_token?: string | null;
                readonly task_grant_token?: string | null;
                readonly lease_epoch?: number;
              } | null;
            };
            const job = claimJson.job;
            if (job) {
              // Strictly verify exact dag_node_id + trace_id + bot_handle + job_kind correlation before touching or completing!
              if (
                job.job_kind !== "a2a_execute" ||
                job.bot_handle !== targetBotHandle ||
                job.dag_node_id !== expectedDagNodeId ||
                (expectedDagTraceId.length > 0 &&
                  job.trace_id !== expectedDagTraceId)
              ) {
                throw new A2ASdkError(
                  `Claimed job did not match expected ephemeral self-test DAG correlation (kind=${String(job.job_kind)}, bot=${String(job.bot_handle)} vs ${targetBotHandle}, dagNode=${String(job.dag_node_id)} vs ${expectedDagNodeId}, trace=${String(job.trace_id)} vs ${expectedDagTraceId}).`,
                );
              }
              leaseEpoch = job.lease_epoch ?? 1;
              const taskGrantToken = job.task_grant_token ?? "";
              trackSecret(taskGrantToken);
              claimedRunnerJob = {
                jobId: job.job_id,
                deviceCredential: exch.credential_token,
                taskGrantToken,
                leaseEpoch,
              };
              if (!job.reverse_mcp_token) {
                throw new A2ASdkError(
                  "Claimed ephemeral a2a_execute job did not include a reverse_mcp_token.",
                );
              }
              reverseToken = job.reverse_mcp_token;
              trackSecret(reverseToken);
              reverseTaskId = job.task_id ?? expectedDagTaskId;
            }
          }
        }
      }
    }

    if (reverseToken.length > 0) {
      const jwsClaims = extractGrantClaimsFromJws(reverseToken);
      if (jwsClaims.taskId && options.reverseTaskId === undefined) {
        reverseTaskId = jwsClaims.taskId;
      }
      if (
        jwsClaims.leaseEpoch !== undefined &&
        options.leaseEpoch === undefined
      ) {
        leaseEpoch = jwsClaims.leaseEpoch;
      }
      client.setReverseMcpGrant(reverseToken, leaseEpoch);
    }

    // 6. Reverse MCP Tool Calls (`tools/list`, `handoff.propose`, `artifact.submit_version`)
    const reverseTools = await client.listReverseTools();
    if (reverseTools.length < 1) {
      throw new A2ASdkError(
        "Expected >= 1 authorized Reverse MCP tool from /v1/mcp/reverse/tools.",
      );
    }
    const effectiveReverseTaskId = reverseTaskId || sentTask.id;

    const proposalRes = await client.proposeHandoff({
      task_id: effectiveReverseTaskId,
      target_bot_handle: peerBotHandle,
      goal_summary: "Perform read-only security audit on gateway upgrade plan.",
      permission_profile: "read_only_probe",
    });
    if (!proposalRes.ok) {
      throw new A2ASdkError("Reverse MCP handoff.propose returned ok=false.");
    }

    const proposalStatus =
      typeof proposalRes.data["status"] === "string"
        ? proposalRes.data["status"]
        : typeof (
              proposalRes.data["proposal"] as
                | { readonly status?: unknown }
                | undefined
            )?.status === "string"
          ? String(
              (proposalRes.data["proposal"] as { readonly status: string })
                .status,
            )
          : "auto_dispatched";
    const handoffDispatched =
      proposalStatus === "auto_dispatched" || proposalStatus === "approved";
    if (
      proposalStatus === "rejected" ||
      proposalStatus === "denied_by_policy" ||
      (ephemeralPreauthBots !== null && !handoffDispatched)
    ) {
      throw new A2ASdkError(
        redactSelfTestDiag(
          `Reverse MCP handoff.propose not dispatched (${proposalStatus}).`,
        ),
      );
    }

    const versionRes = await client.submitArtifactVersion({
      task_id: effectiveReverseTaskId,
      filename: "a2a-selftest-deliverable.md",
      content: "# A2A Self-Test Deliverable\n\nForward + Reverse MCP verified.\n",
      language: "markdown",
      summary: "SDK self-test deliverable artifact",
    });
    if (!versionRes.ok) {
      throw new A2ASdkError(
        "Reverse MCP artifact.submit_version returned ok=false.",
      );
    }

    if (claimedRunnerJob !== null) {
      const completeRes = await fetchFn(
        `${cleanBase}/v1/runner/jobs/${encodeURIComponent(claimedRunnerJob.jobId)}/complete`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-device-credential": claimedRunnerJob.deviceCredential,
            "x-runner-lease-epoch": String(claimedRunnerJob.leaseEpoch),
            ...(claimedRunnerJob.taskGrantToken.length > 0
              ? { "x-task-grant-token": claimedRunnerJob.taskGrantToken }
              : {}),
          },
          redirect: "error",
          body: JSON.stringify({
            assistant_text: "Completed SDK self-test a2a_execute job.",
            artifacts: [],
            unified_diff: null,
            diff_sha256: null,
            has_source_changes: false,
            lease_epoch: claimedRunnerJob.leaseEpoch,
          }),
        },
      );
      if (!completeRes.ok) {
        throw new A2ASdkError(
          `Failed to complete ephemeral self-test runner job (HTTP ${String(completeRes.status)}).`,
          completeRes.status,
        );
      }
      claimedRunnerJob = null;
    }

    return Object.freeze({
      ok: true,
      gatewayHandle: gatewayCard.handle,
      targetBotHandle,
      taskId: sentTask.id,
      multiTurnContinued: true,
      sseEventCount: subFrames.length,
      replayEventCount: replayFrames.length,
      canceledState: "canceled",
      reverseToolCount: reverseTools.length,
      handoffProposalDispatched: handoffDispatched,
      submittedArtifactVersion: true,
    });
  } catch (err) {
    if (err instanceof A2ASdkError) {
      throw new A2ASdkError(
        redactSelfTestDiag(err.message),
        err.statusCode,
        redactSelfTestDiag(err.errorCode),
        err.rpcCode,
      );
    }
    throw new A2ASdkError(
      redactSelfTestDiag(err instanceof Error ? err.message : String(err)),
    );
  } finally {
    if (claimedRunnerJob !== null) {
      await fetchFn(
        `${cleanBase}/v1/runner/jobs/${encodeURIComponent(claimedRunnerJob.jobId)}/fail`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-device-credential": claimedRunnerJob.deviceCredential,
            "x-runner-lease-epoch": String(claimedRunnerJob.leaseEpoch),
          },
          redirect: "error",
          body: JSON.stringify({
            error_message: "SDK self-test aborted before completion.",
            lease_epoch: claimedRunnerJob.leaseEpoch,
          }),
        },
      ).catch(() => undefined);
    }
    if (ephemeralPreauthBots !== null && bearerToken.length > 0) {
      await fetchFn(`${cleanBase}/v1/platform/a2a/preauthorizations`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearerToken}`,
        },
        redirect: "error",
        body: JSON.stringify({
          source_bot_handle: ephemeralPreauthBots.sourceBot,
          target_bot_handle: ephemeralPreauthBots.targetBot,
          enabled: false,
        }),
      }).catch(() => undefined);
    }
    if (isIsolatedEphemeralOwner && bearerToken.length > 0) {
      for (const h of ephemeralBotHandles) {
        await fetchFn(
          `${cleanBase}/v1/platform/bots/${encodeURIComponent(h)}`,
          {
            method: "DELETE",
            headers: { authorization: `Bearer ${bearerToken}` },
            redirect: "error",
          },
        ).catch(() => undefined);
      }
      await fetchFn(`${cleanBase}/v1/platform/auth/logout-all`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearerToken}`,
        },
        redirect: "error",
        body: JSON.stringify({}),
      }).catch(() => undefined);
    }
  }
}

function parseCliFlag(argv: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === flag && typeof argv[i + 1] === "string") {
      return argv[i + 1];
    }
    if (typeof arg === "string" && arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

function hasForbiddenCredentialCliFlag(argv: readonly string[]): boolean {
  return argv.some(
    (arg) =>
      arg === "--token" ||
      arg.startsWith("--token=") ||
      arg === "--reverse-mcp-token" ||
      arg.startsWith("--reverse-mcp-token="),
  );
}

const invokedPath = process.argv[1];
if (
  typeof invokedPath === "string" &&
  import.meta.url === pathToFileURL(invokedPath).href
) {
  const cliArgs = process.argv.slice(2);
  if (hasForbiddenCredentialCliFlag(cliArgs)) {
    process.stderr.write(
      "Security error: credentials must not be passed via CLI arguments. Use BOTCAMP_A2A_TOKEN and BOTCAMP_REVERSE_MCP_TOKEN environment variables instead.\n",
    );
    process.exit(2);
  }
  const selfTestUrl = parseCliFlag(cliArgs, "--self-test");
  if (!selfTestUrl) {
    process.stderr.write(
      "Usage: node examples/sdk-ts/a2a-client.ts --self-test <base_url> [--bot <handle>] [--task-id <reverse_task_id>] [--lease-epoch <n>]\n",
    );
    process.exit(1);
  }
  const botOpt = parseCliFlag(cliArgs, "--bot");
  const taskOpt = parseCliFlag(cliArgs, "--task-id");
  const epochOpt = parseCliFlag(cliArgs, "--lease-epoch");

  runA2ASelfTest(selfTestUrl, {
    ...(botOpt ? { botHandle: botOpt } : {}),
    ...(taskOpt ? { reverseTaskId: taskOpt } : {}),
    ...(epochOpt ? { leaseEpoch: Number(epochOpt) } : {}),
  })
    .then((summary) => {
      process.stdout.write(`${JSON.stringify(summary)}\n`);
      process.exit(0);
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`A2A TS SDK self-test failed: ${msg}\n`);
      process.exit(1);
    });
}
