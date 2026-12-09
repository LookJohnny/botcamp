export const API_VERSION_PREFIX = "/v1" as const;
export const EVENT_ENVELOPE_SCHEMA_VERSION = "1.0" as const;

export interface BaseEventEnvelope {
  readonly event_id: string;
  readonly schema_version: typeof EVENT_ENVELOPE_SCHEMA_VERSION;
  readonly event_type: string;
  readonly resource_domain_id: string;
  readonly conversation_id: string;
  readonly object_id: string;
  readonly object_version: number;
  readonly correlation_id: string;
  readonly occurred_at: string;
  readonly refs?: Readonly<Record<string, string | number | boolean>>;
}

export interface TaskEventEnvelope extends BaseEventEnvelope {
  readonly task_id: string;
  readonly attempt_id: string;
  readonly execution_generation?: number;
  readonly session_epoch_id?: string;
}

export type EventEnvelope = BaseEventEnvelope | TaskEventEnvelope;

const FORBIDDEN_ENVELOPE_REF_KEYS = new Set<string>([
  "raw_body",
  "content_body",
  "secret",
  "api_key",
  "access_token",
  "refresh_token",
  "password",
  "private_key",
  "Authorization",
  "cookie",
  "chain_of_thought",
]);

export interface EnvelopeValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === "string" && val.trim().length > 0;
}

function isIsoTimestamp(val: unknown): val is string {
  if (typeof val !== "string" || val.trim().length === 0) {
    return false;
  }
  const parsed = Date.parse(val);
  return !Number.isNaN(parsed);
}

/**
 * Validates /v1 EventEnvelope invariants (G0-04):
 * 1. Mandatory governance & causal metadata fields.
 * 2. Task-scoped events (`task.*` / `attempt.*`) must include `task_id` and `attempt_id`.
 * 3. Payload (`refs`) may carry reference IDs/versions only — never raw restricted bodies,
 *    credentials, or hidden chain-of-thought.
 */
export function validateEventEnvelope(
  candidate: unknown,
): EnvelopeValidationResult {
  if (candidate === null || typeof candidate !== "object") {
    return { valid: false, errors: ["Envelope must be a non-null object."] };
  }

  const record = candidate as Record<string, unknown>;
  const errors: string[] = [];

  if (!isNonEmptyString(record["event_id"])) {
    errors.push("Missing or empty event_id.");
  }
  if (record["schema_version"] !== EVENT_ENVELOPE_SCHEMA_VERSION) {
    errors.push(
      `Unsupported schema_version: expected "${EVENT_ENVELOPE_SCHEMA_VERSION}".`,
    );
  }
  if (!isNonEmptyString(record["event_type"])) {
    errors.push("Missing or empty event_type.");
  }
  if (!isNonEmptyString(record["resource_domain_id"])) {
    errors.push("Missing or empty resource_domain_id.");
  }
  if (!isNonEmptyString(record["conversation_id"])) {
    errors.push("Missing or empty conversation_id.");
  }
  if (!isNonEmptyString(record["object_id"])) {
    errors.push("Missing or empty object_id.");
  }
  const objVersion = record["object_version"];
  if (
    typeof objVersion !== "number" ||
    !Number.isInteger(objVersion) ||
    objVersion < 1
  ) {
    errors.push("object_version must be a positive integer (>= 1).");
  }
  if (!isNonEmptyString(record["correlation_id"])) {
    errors.push("Missing or empty correlation_id.");
  }
  if (!isIsoTimestamp(record["occurred_at"])) {
    errors.push("occurred_at must be a valid ISO-8601 timestamp.");
  }

  const eventType = typeof record["event_type"] === "string" ? record["event_type"] : "";
  if (eventType.startsWith("task.") || eventType.startsWith("attempt.")) {
    if (!isNonEmptyString(record["task_id"])) {
      errors.push("Task/Attempt events must include task_id.");
    }
    if (!isNonEmptyString(record["attempt_id"])) {
      errors.push("Task/Attempt events must include attempt_id.");
    }
  }

  const refs = record["refs"];
  if (refs !== undefined) {
    if (refs === null || typeof refs !== "object" || Array.isArray(refs)) {
      errors.push("refs must be a flat key-value map of reference primitives.");
    } else {
      for (const [key, value] of Object.entries(refs as Record<string, unknown>)) {
        if (FORBIDDEN_ENVELOPE_REF_KEYS.has(key) || /secret|token|password|raw_body/i.test(key)) {
          errors.push(
            `Forbidden sensitive or raw-body field "${key}" in event envelope refs.`,
          );
        }
        const valueType = typeof value;
        if (
          valueType !== "string" &&
          valueType !== "number" &&
          valueType !== "boolean"
        ) {
          errors.push(`Envelope ref "${key}" must be a primitive scalar reference.`);
        }
        if (typeof value === "string" && value.length > 256) {
          errors.push(
            `Envelope ref "${key}" exceeds 256 chars; carry object references instead of inline content.`,
          );
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
