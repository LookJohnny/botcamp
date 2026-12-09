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

function extractOpenAiDelta(parsed: unknown): string {
  if (parsed === null || typeof parsed !== "object") {
    return "";
  }
  const obj = parsed as Record<string, unknown>;
  const choices = obj["choices"];
  if (!Array.isArray(choices) || choices.length === 0) {
    return "";
  }
  const first = choices[0];
  if (first === null || typeof first !== "object") {
    return "";
  }
  const firstObj = first as Record<string, unknown>;
  const delta = firstObj["delta"];
  if (delta !== null && typeof delta === "object") {
    const content = (delta as Record<string, unknown>)["content"];
    if (typeof content === "string") {
      return content;
    }
  }
  const message = firstObj["message"];
  if (message !== null && typeof message === "object") {
    const content = (message as Record<string, unknown>)["content"];
    if (typeof content === "string") {
      return content;
    }
  }
  return "";
}

function extractAnthropicDelta(parsed: unknown): {
  readonly text: string;
  readonly errorMessage: string | null;
} {
  if (parsed === null || typeof parsed !== "object") {
    return { text: "", errorMessage: null };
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
    return { text: "", errorMessage: msg };
  }

  if (type === "content_block_delta") {
    const delta = obj["delta"];
    if (delta !== null && typeof delta === "object") {
      const deltaObj = delta as Record<string, unknown>;
      if (
        deltaObj["type"] === "text_delta" &&
        typeof deltaObj["text"] === "string"
      ) {
        return { text: deltaObj["text"], errorMessage: null };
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
    return { text: parts.join(""), errorMessage: null };
  }

  return { text: "", errorMessage: null };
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
      throw new Error(
        `Cloud LLM request failed (${req.protocol}): ${scrubSecretKey(rawMsg, req.apiKey)}`,
        { cause: error },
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
          const extracted = extractAnthropicDelta(rawJson);
          if (extracted.errorMessage) {
            throw new Error(scrubSecretKey(extracted.errorMessage, req.apiKey));
          }
          text = extracted.text;
        } else {
          text = extractOpenAiDelta(rawJson);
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
      let pendingDelta = "";
      let chunkCount = 0;
      let lastEmitMs = 0;

      const cancelReaderOnAbort = (): void => {
        void reader.cancel().catch(() => undefined);
      };
      req.signal?.addEventListener("abort", cancelReaderOnAbort, { once: true });

      const emitPending = (force: boolean): void => {
        if (pendingDelta.length === 0 || req.signal?.aborted) {
          return;
        }
        const nowMs = Date.now();
        if (!force && nowMs - lastEmitMs < throttleMs) {
          return;
        }
        lastEmitMs = nowMs;
        const deltaToEmit = pendingDelta;
        pendingDelta = "";
        req.onDelta?.({
          delta: deltaToEmit,
          fullText: scrubSecretKey(fullText, req.apiKey),
        });
      };

      const processLine = (rawLine: string): boolean => {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith(":") || line.startsWith("event:")) {
          return false;
        }
        if (!line.startsWith("data:")) {
          return false;
        }
        const dataStr = line.slice(5).trim();
        if (dataStr.length === 0) {
          return false;
        }
        if (dataStr === "[DONE]") {
          return true;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(dataStr) as unknown;
        } catch {
          return false;
        }

        let piece: string;
        if (req.protocol === "anthropic_messages") {
          const extracted = extractAnthropicDelta(parsed);
          if (extracted.errorMessage) {
            throw new Error(scrubSecretKey(extracted.errorMessage, req.apiKey));
          }
          piece = extracted.text;
        } else {
          piece = extractOpenAiDelta(parsed);
        }

        if (piece.length > 0) {
          chunkCount += 1;
          fullText += piece;
          pendingDelta += piece;
          emitPending(false);
        }
        return false;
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
            break;
          }
          lineBuffer += decoder.decode(value, { stream: true });
          let newlineIdx = lineBuffer.indexOf("\n");
          while (newlineIdx !== -1) {
            const line = lineBuffer.slice(0, newlineIdx);
            lineBuffer = lineBuffer.slice(newlineIdx + 1);
            if (processLine(line)) {
              doneStream = true;
              break;
            }
            newlineIdx = lineBuffer.indexOf("\n");
          }
        }
      } catch (readErr) {
        if (readErr instanceof CloudLlmAbortedError) {
          throw readErr;
        }
        if (req.signal?.aborted) {
          throw new CloudLlmAbortedError(scrubSecretKey(fullText, req.apiKey));
        }
        throw readErr;
      } finally {
        req.signal?.removeEventListener("abort", cancelReaderOnAbort);
      }

      if (req.signal?.aborted) {
        throw new CloudLlmAbortedError(scrubSecretKey(fullText, req.apiKey));
      }

      const trailing = decoder.decode();
      if (trailing.length > 0) {
        lineBuffer += trailing;
      }
      if (lineBuffer.trim().length > 0) {
        processLine(lineBuffer);
      }

      emitPending(true);

      const safeFullText = scrubSecretKey(fullText, req.apiKey);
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
