import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import {
  assertSafeProviderBaseUrl,
  extractArtifactBlocks,
  type CloudLlmProtocol,
  type WorkspaceArtifactInput,
} from "./platform-store.js";

export interface CloudLlmChatMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export class CloudLlmAbortedError extends Error {
  readonly partialText: string;

  constructor(partialText = "") {
    super("Cloud LLM stream was aborted by caller signal.");
    this.name = "CloudLlmAbortedError";
    this.partialText = partialText;
  }
}

export class CloudLlmStreamTruncatedError extends Error {
  readonly partialText: string;
  readonly retryable = true;

  constructor(message: string, partialText = "") {
    super(message);
    this.name = "CloudLlmStreamTruncatedError";
    this.partialText = partialText;
  }
}

export class CloudLlmStreamError extends Error {
  readonly partialText: string;
  readonly retryable: boolean;

  constructor(message: string, partialText = "", retryable = true) {
    super(message);
    this.name = "CloudLlmStreamError";
    this.partialText = partialText;
    this.retryable = retryable;
  }
}

export interface CloudLlmStreamRequest {
  readonly protocol: CloudLlmProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly systemPrompt: string;
  readonly messages: readonly CloudLlmChatMessage[];
  readonly throttleMs?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onDelta?: (evt: {
    readonly delta: string;
    readonly fullText: string;
  }) => void;
}

export interface CloudLlmStreamResult {
  readonly fullText: string;
  readonly artifacts: readonly WorkspaceArtifactInput[];
  readonly model: string;
  readonly protocol: CloudLlmProtocol;
  readonly chunkCount: number;
}

export interface CloudLlmDriverOptions {
  readonly fetchImpl?: typeof fetch;
  readonly defaultThrottleMs?: number;
  readonly defaultTimeoutMs?: number;
}

const DEFAULT_THROTTLE_MS = 60;
const DEFAULT_TIMEOUT_MS = 60_000;

const SECRET_TOKEN_PREFIXES = [
  "sk-",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "AKIA",
  "xox",
  "bc_",
  "bcc_",
  "bcs_",
  "Bearer ",
  "Basic ",
  "-----BEGIN ",
] as const;

const TRAILING_SECRET_KV_REGEX =
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|client[_-]?secret|private[_-]?key|password|passwd|authorization|cookie)["']?\s*[:=]\s*["']?[^\s"'}\],;]*$/i;

const TRAILING_ACTIVE_SECRET_TOKEN_REGEX =
  /(?:^|[\s"'=:,;({[])(?:sk-[A-Za-z0-9_-]*|gh[pousr]_[A-Za-z0-9]*|AKIA[0-9A-Z]*|xox[baprs]-[A-Za-z0-9-]*|bc[cs]?_[A-Za-z0-9_-]*|Bearer\s+[A-Za-z0-9._~+/=-]*|Basic\s+[A-Za-z0-9+/=-]*|-----BEGIN [A-Z0-9 -]*)$/i;

function computeSecretTailHoldbackLength(
  rawText: string,
  apiKey: string,
): number {
  if (rawText.length === 0) {
    return 0;
  }
  let holdback = 0;

  const trimmedKey = apiKey.trim();
  if (trimmedKey.length > 0) {
    const maxOverlap = Math.min(rawText.length, trimmedKey.length - 1);
    for (let k = maxOverlap; k >= 1; k -= 1) {
      if (rawText.endsWith(trimmedKey.slice(0, k))) {
        holdback = Math.max(holdback, k);
        break;
      }
    }
  }

  const tailWindow = rawText.slice(-160);
  const kvMatch = TRAILING_SECRET_KV_REGEX.exec(tailWindow);
  if (kvMatch) {
    holdback = Math.max(holdback, tailWindow.length - kvMatch.index);
  }

  const tokenMatch = TRAILING_ACTIVE_SECRET_TOKEN_REGEX.exec(tailWindow);
  if (tokenMatch) {
    holdback = Math.max(holdback, tailWindow.length - tokenMatch.index);
  }

  for (const prefix of SECRET_TOKEN_PREFIXES) {
    const maxLen = Math.min(tailWindow.length, prefix.length - 1);
    for (let k = maxLen; k >= 2; k -= 1) {
      const candidate = prefix.slice(0, k);
      if (tailWindow.endsWith(candidate)) {
        const beforeIdx = tailWindow.length - k - 1;
        const beforeChar = beforeIdx >= 0 ? (tailWindow[beforeIdx] ?? "") : "";
        if (beforeChar === "" || !/[A-Za-z0-9_]/.test(beforeChar)) {
          holdback = Math.max(holdback, k);
        }
        break;
      }
    }
  }

  return Math.min(rawText.length, holdback);
}

function scrubSecretKey(text: string, apiKey: string): string {
  const withoutKey =
    apiKey.trim().length > 0 ? text.split(apiKey).join("[REDACTED_API_KEY]") : text;
  return redactSensitiveDiagnostics(withoutKey);
}

function buildEndpointUrl(
  safeBaseUrl: string,
  protocol: CloudLlmProtocol,
): string {
  if (protocol === "anthropic_messages") {
    return safeBaseUrl.endsWith("/messages")
      ? safeBaseUrl
      : `${safeBaseUrl}/messages`;
  }
  return safeBaseUrl.endsWith("/chat/completions")
    ? safeBaseUrl
    : `${safeBaseUrl}/chat/completions`;
}

function extractOpenAiEvent(parsed: unknown): {
  readonly text: string;
  readonly finishReason: string | null;
} {
  if (parsed === null || typeof parsed !== "object") {
    return { text: "", finishReason: null };
  }
  const obj = parsed as Record<string, unknown>;
  const choices = obj["choices"];
  if (!Array.isArray(choices) || choices.length === 0) {
    return { text: "", finishReason: null };
  }
  const first = choices[0];
  if (first === null || typeof first !== "object") {
    return { text: "", finishReason: null };
  }
  const firstObj = first as Record<string, unknown>;
  const finishReason =
    typeof firstObj["finish_reason"] === "string" &&
    firstObj["finish_reason"].trim().length > 0
      ? firstObj["finish_reason"].trim()
      : null;
  const delta = firstObj["delta"];
  if (delta !== null && typeof delta === "object") {
    const content = (delta as Record<string, unknown>)["content"];
    if (typeof content === "string") {
      return { text: content, finishReason };
    }
  }
  const message = firstObj["message"];
  if (message !== null && typeof message === "object") {
    const content = (message as Record<string, unknown>)["content"];
    if (typeof content === "string") {
      return { text: content, finishReason };
    }
  }
  return { text: "", finishReason };
}

function extractAnthropicEvent(parsed: unknown): {
  readonly text: string;
  readonly errorMessage: string | null;
  readonly sawStart: boolean;
  readonly sawStop: boolean;
} {
  if (parsed === null || typeof parsed !== "object") {
    return { text: "", errorMessage: null, sawStart: false, sawStop: false };
  }
  const obj = parsed as Record<string, unknown>;
  const type = obj["type"];

  if (type === "error") {
    const errObj = obj["error"];
    const msg =
      errObj !== null &&
      typeof errObj === "object" &&
      typeof (errObj as Record<string, unknown>)["message"] === "string"
        ? ((errObj as Record<string, unknown>)["message"] as string)
        : "Anthropic stream error";
    return { text: "", errorMessage: msg, sawStart: false, sawStop: false };
  }

  if (type === "message_start" || type === "content_block_start") {
    return { text: "", errorMessage: null, sawStart: true, sawStop: false };
  }

  if (type === "message_stop") {
    return { text: "", errorMessage: null, sawStart: false, sawStop: true };
  }

  if (type === "message_delta") {
    const delta = obj["delta"];
    const stopReason =
      delta !== null &&
      typeof delta === "object" &&
      typeof (delta as Record<string, unknown>)["stop_reason"] === "string" &&
      ((delta as Record<string, unknown>)["stop_reason"] as string).trim().length >
        0
        ? ((delta as Record<string, unknown>)["stop_reason"] as string)
        : null;
    return {
      text: "",
      errorMessage: null,
      sawStart: false,
      sawStop: stopReason !== null,
    };
  }

  if (type === "content_block_delta") {
    const delta = obj["delta"];
    if (delta !== null && typeof delta === "object") {
      const deltaObj = delta as Record<string, unknown>;
      if (
        deltaObj["type"] === "text_delta" &&
        typeof deltaObj["text"] === "string"
      ) {
        return {
          text: deltaObj["text"],
          errorMessage: null,
          sawStart: false,
          sawStop: false,
        };
      }
    }
  }

  // Non-streamed Anthropic JSON fallback (`{ content: [{ type: "text", text: "..." }] }`)
  if (Array.isArray(obj["content"])) {
    const parts: string[] = [];
    for (const block of obj["content"]) {
      if (
        block !== null &&
        typeof block === "object" &&
        typeof (block as Record<string, unknown>)["text"] === "string"
      ) {
        parts.push((block as Record<string, unknown>)["text"] as string);
      }
    }
    return {
      text: parts.join(""),
      errorMessage: null,
      sawStart: false,
      sawStop: true,
    };
  }

  return { text: "", errorMessage: null, sawStart: false, sawStop: false };
}

/**
 * Dual-protocol Cloud LLM SSE Streaming Driver (`TASK-V08-STEP2`):
 * - Supports `openai_compatible` (`POST /chat/completions`, OpenAI / DeepSeek / Ollama / OpenRouter)
 *   and `anthropic_messages` (`POST /messages`, Anthropic Claude).
 * - Throttles `onDelta` callbacks (~60ms) for smooth real-time typewriter updates over SSE.
 * - Extracts fenced ```` ```artifact:filename ```` deliverables automatically.
 */
export class CloudLlmDriver {
  private readonly fetchImpl: typeof fetch;
  private readonly hasCustomFetchImpl: boolean;
  private readonly defaultThrottleMs: number;
  private readonly defaultTimeoutMs: number;

  constructor(options?: CloudLlmDriverOptions) {
    this.fetchImpl = options?.fetchImpl ?? globalThis.fetch;
    this.hasCustomFetchImpl = options?.fetchImpl !== undefined;
    this.defaultThrottleMs = options?.defaultThrottleMs ?? DEFAULT_THROTTLE_MS;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async streamCompletion(
    req: CloudLlmStreamRequest,
  ): Promise<CloudLlmStreamResult> {
    const safeBaseUrl = assertSafeProviderBaseUrl(req.baseUrl, {
      allowLoopback: this.hasCustomFetchImpl,
    });
    const endpoint = buildEndpointUrl(safeBaseUrl, req.protocol);
    const throttleMs = req.throttleMs ?? this.defaultThrottleMs;
    const timeoutMs = req.timeoutMs ?? this.defaultTimeoutMs;

    const headers: Record<string, string> =
      req.protocol === "anthropic_messages"
        ? {
            "content-type": "application/json",
            accept: "text/event-stream",
            "x-api-key": req.apiKey,
            "anthropic-version": "2023-06-01",
          }
        : {
            "content-type": "application/json",
            accept: "text/event-stream",
            authorization: `Bearer ${req.apiKey}`,
          };

    const bodyPayload =
      req.protocol === "anthropic_messages"
        ? {
            model: req.model,
            max_tokens: 2048,
            stream: true,
            system: req.systemPrompt,
            messages: req.messages.map((m) => ({
              role: m.role,
              content: m.content,
            })),
          }
        : {
            model: req.model,
            stream: true,
            messages: [
              ...(req.systemPrompt.trim().length > 0
                ? [{ role: "system", content: req.systemPrompt }]
                : []),
              ...req.messages.map((m) => ({
                role: m.role,
                content: m.content,
              })),
            ],
          };

    if (req.signal?.aborted) {
      throw new CloudLlmAbortedError("");
    }

    const controller = new AbortController();
    const onExternalAbort = (): void => {
      controller.abort();
    };
    req.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
    timeoutHandle.unref();

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
        redirect: "error",
      });
    } catch (error) {
      clearTimeout(timeoutHandle);
      req.signal?.removeEventListener("abort", onExternalAbort);
      if (req.signal?.aborted) {
        throw new CloudLlmAbortedError("");
      }
      const rawMsg = error instanceof Error ? error.message : String(error);
      throw new CloudLlmStreamError(
        `Cloud LLM request failed (${req.protocol}): ${scrubSecretKey(rawMsg, req.apiKey)}`,
        "",
        true,
      );
    }

    try {
      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        throw new Error(
          `Cloud LLM HTTP ${String(response.status)}: ${scrubSecretKey(errorText.slice(0, 300) || response.statusText, req.apiKey)}`,
        );
      }

      const contentType = (
        response.headers.get("content-type") ?? ""
      ).toLowerCase();

      // Non-streamed JSON fallback (if an upstream proxy ignores `stream: true`)
      if (contentType.includes("application/json") || !response.body) {
        const rawJson = (await response.json()) as unknown;
        if (req.signal?.aborted) {
          throw new CloudLlmAbortedError("");
        }
        let text = "";
        if (req.protocol === "anthropic_messages") {
          const extracted = extractAnthropicEvent(rawJson);
          if (extracted.errorMessage) {
            throw new Error(scrubSecretKey(extracted.errorMessage, req.apiKey));
          }
          text = extracted.text;
        } else {
          text = extractOpenAiEvent(rawJson).text;
        }
        const safeText = scrubSecretKey(text, req.apiKey);
        if (safeText.length > 0) {
          req.onDelta?.({ delta: safeText, fullText: safeText });
        }
        return Object.freeze({
          fullText: safeText,
          artifacts: extractArtifactBlocks(safeText),
          model: req.model,
          protocol: req.protocol,
          chunkCount: safeText.length > 0 ? 1 : 0,
        });
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let lineBuffer = "";
      let fullText = "";
      let emittedRawCursor = 0;
      let emittedSafeFullText = "";
      let chunkCount = 0;
      let lastEmitMs = 0;
      let sawCompletionSignal = false;
      let sawAnthropicStart = false;
      let pendingEventHeader = false;
      let readerExhausted = false;

      const cancelReaderOnAbort = (): void => {
        void reader.cancel().catch(() => undefined);
      };
      req.signal?.addEventListener("abort", cancelReaderOnAbort, { once: true });

      const emitPending = (force: boolean): void => {
        if (req.signal?.aborted) {
          return;
        }
        const nowMs = Date.now();
        if (!force && nowMs - lastEmitMs < throttleMs) {
          return;
        }
        const holdback = force
          ? 0
          : computeSecretTailHoldbackLength(fullText, req.apiKey);
        const safePrefixEnd = Math.max(emittedRawCursor, fullText.length - holdback);
        if (safePrefixEnd <= emittedRawCursor) {
          return;
        }
        const rawSlice = fullText.slice(emittedRawCursor, safePrefixEnd);
        emittedRawCursor = safePrefixEnd;
        const safeDelta = scrubSecretKey(rawSlice, req.apiKey);
        emittedSafeFullText += safeDelta;
        lastEmitMs = nowMs;
        if (safeDelta.length > 0) {
          req.onDelta?.({
            delta: safeDelta,
            fullText: emittedSafeFullText,
          });
        }
      };

      const processLine = (rawLine: string, isTrailing = false): boolean => {
        const line = rawLine.trim();
        if (line.length === 0) {
          return false;
        }
        if (line.startsWith(":")) {
          return false;
        }
        if (line.startsWith("event:")) {
          const evtName = line.slice(6).trim();
          pendingEventHeader = true;
          if (
            req.protocol === "anthropic_messages" &&
            (evtName === "message_start" || evtName === "content_block_start")
          ) {
            sawAnthropicStart = true;
          }
          if (req.protocol === "anthropic_messages" && evtName === "message_stop") {
            sawCompletionSignal = true;
          }
          if (isTrailing && evtName !== "message_stop") {
            throw new CloudLlmStreamTruncatedError(
              `Cloud LLM SSE stream ended with incomplete trailing event header (${req.protocol}).`,
              scrubSecretKey(fullText, req.apiKey),
            );
          }
          return false;
        }
        if (!line.startsWith("data:")) {
          if (isTrailing) {
            throw new CloudLlmStreamTruncatedError(
              `Cloud LLM SSE stream ended with incomplete trailing frame (${req.protocol}).`,
              scrubSecretKey(fullText, req.apiKey),
            );
          }
          return false;
        }
        pendingEventHeader = false;
        const dataStr = line.slice(5).trim();
        if (dataStr.length === 0) {
          if (isTrailing) {
            throw new CloudLlmStreamTruncatedError(
              `Cloud LLM SSE stream ended with empty trailing data frame (${req.protocol}).`,
              scrubSecretKey(fullText, req.apiKey),
            );
          }
          return false;
        }
        if (dataStr === "[DONE]") {
          sawCompletionSignal = true;
          return true;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(dataStr) as unknown;
        } catch {
          throw new CloudLlmStreamTruncatedError(
            `Cloud LLM SSE stream contained an incomplete or malformed JSON frame (${req.protocol}).`,
            scrubSecretKey(fullText, req.apiKey),
          );
        }

        let piece: string;
        let finishedFrame = false;
        if (req.protocol === "anthropic_messages") {
          const extracted = extractAnthropicEvent(parsed);
          if (extracted.errorMessage) {
            throw new Error(scrubSecretKey(extracted.errorMessage, req.apiKey));
          }
          if (extracted.sawStart) {
            sawAnthropicStart = true;
          }
          if (extracted.sawStop) {
            sawCompletionSignal = true;
            if (
              parsed !== null &&
              typeof parsed === "object" &&
              (parsed as Record<string, unknown>)["type"] === "message_stop"
            ) {
              finishedFrame = true;
            }
          }
          piece = extracted.text;
        } else {
          const extracted = extractOpenAiEvent(parsed);
          if (extracted.finishReason !== null) {
            sawCompletionSignal = true;
          }
          piece = extracted.text;
        }

        if (piece.length > 0) {
          chunkCount += 1;
          fullText += piece;
          emitPending(false);
        }
        return finishedFrame;
      };

      let doneStream = false;
      try {
        while (!doneStream) {
          if (req.signal?.aborted) {
            throw new CloudLlmAbortedError(scrubSecretKey(fullText, req.apiKey));
          }
          const { done, value } = await reader.read();
          if (req.signal?.aborted) {
            throw new CloudLlmAbortedError(scrubSecretKey(fullText, req.apiKey));
          }
          if (done) {
            readerExhausted = true;
            break;
          }
          lineBuffer += decoder.decode(value, { stream: true });
          let newlineIdx = lineBuffer.indexOf("\n");
          while (newlineIdx !== -1) {
            const line = lineBuffer.slice(0, newlineIdx);
            lineBuffer = lineBuffer.slice(newlineIdx + 1);
            if (processLine(line, false)) {
              doneStream = true;
              break;
            }
            newlineIdx = lineBuffer.indexOf("\n");
          }
        }
      } catch (readErr) {
        if (
          readErr instanceof CloudLlmAbortedError ||
          readErr instanceof CloudLlmStreamTruncatedError ||
          readErr instanceof CloudLlmStreamError
        ) {
          throw readErr;
        }
        if (req.signal?.aborted) {
          throw new CloudLlmAbortedError(scrubSecretKey(fullText, req.apiKey));
        }
        const safePartial = scrubSecretKey(fullText, req.apiKey);
        const rawErrMsg =
          readErr instanceof Error ? readErr.message : String(readErr);
        throw new CloudLlmStreamError(
          `Cloud LLM SSE stream read failed (${req.protocol}): ${scrubSecretKey(rawErrMsg, req.apiKey)}`,
          safePartial,
          true,
        );
      } finally {
        req.signal?.removeEventListener("abort", cancelReaderOnAbort);
        if (!readerExhausted) {
          await reader.cancel().catch(() => undefined);
        }
        try {
          reader.releaseLock();
        } catch {
          // Ignore already-released reader lock
        }
      }

      if (req.signal?.aborted) {
        throw new CloudLlmAbortedError(scrubSecretKey(fullText, req.apiKey));
      }

      if (!doneStream) {
        const trailing = decoder.decode();
        if (trailing.length > 0) {
          lineBuffer += trailing;
        }
        if (lineBuffer.trim().length > 0) {
          const trailingLines = lineBuffer.split("\n");
          for (const trailingLine of trailingLines) {
            if (trailingLine.trim().length > 0) {
              if (processLine(trailingLine, true)) {
                doneStream = true;
                break;
              }
            }
          }
        }
      }

      const safeFullText = scrubSecretKey(fullText, req.apiKey);
      const missingOpenAiCompletion =
        req.protocol === "openai_compatible" && !sawCompletionSignal;
      const missingAnthropicCompletion =
        req.protocol === "anthropic_messages" &&
        !sawCompletionSignal &&
        (sawAnthropicStart || pendingEventHeader || chunkCount === 0);

      if (missingOpenAiCompletion || missingAnthropicCompletion) {
        throw new CloudLlmStreamTruncatedError(
          `Cloud LLM SSE stream terminated prematurely before completion marker (${req.protocol}).`,
          safeFullText,
        );
      }

      emitPending(true);

      return Object.freeze({
        fullText: safeFullText,
        artifacts: extractArtifactBlocks(safeFullText),
        model: req.model,
        protocol: req.protocol,
        chunkCount,
      });
    } finally {
      clearTimeout(timeoutHandle);
      req.signal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
