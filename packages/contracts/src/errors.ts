export const API_ERROR_CODES = Object.freeze({
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN_RESOURCE_DOMAIN: "FORBIDDEN_RESOURCE_DOMAIN",
  FORBIDDEN_EXTERNAL_COLLABORATION: "FORBIDDEN_EXTERNAL_COLLABORATION",
  PRINCIPAL_IMPERSONATION_BLOCKED: "PRINCIPAL_IMPERSONATION_BLOCKED",
  IDEMPOTENCY_KEY_REQUIRED: "IDEMPOTENCY_KEY_REQUIRED",
  IDEMPOTENCY_PARAMETER_CONFLICT: "IDEMPOTENCY_PARAMETER_CONFLICT",
  CONNECTOR_NOT_VERIFIED: "CONNECTOR_NOT_VERIFIED",
  RUNNER_OFFLINE: "RUNNER_OFFLINE",
  CAPABILITY_NOT_SUPPORTED: "CAPABILITY_NOT_SUPPORTED",
  POLICY_VIOLATION: "POLICY_VIOLATION",
  INVALID_STATE_TRANSITION: "INVALID_STATE_TRANSITION",
  APPROVAL_BINDING_MISMATCH: "APPROVAL_BINDING_MISMATCH",
  WORKSPACE_WRITEBACK_CONFLICT: "WORKSPACE_WRITEBACK_CONFLICT",
  OUTCOME_UNKNOWN_RECONCILE_REQUIRED: "OUTCOME_UNKNOWN_RECONCILE_REQUIRED",
  STALE_EXECUTION_GENERATION: "STALE_EXECUTION_GENERATION",
  DELEGATION_CIRCUIT_BROKEN: "DELEGATION_CIRCUIT_BROKEN",
  PUBLICATION_SOURCE_RESTRICTED: "PUBLICATION_SOURCE_RESTRICTED",
  SSRF_TARGET_BLOCKED: "SSRF_TARGET_BLOCKED",
  WEBHOOK_SIGNATURE_INVALID: "WEBHOOK_SIGNATURE_INVALID",
  REGION_MISMATCH: "REGION_MISMATCH",
  REGISTRATION_CLOSED: "REGISTRATION_CLOSED",
  INVITATION_INVALID: "INVITATION_INVALID",
  RATE_LIMITED: "RATE_LIMITED",
  VALIDATION_FAILED: "VALIDATION_FAILED",
  NOT_FOUND: "NOT_FOUND",
} as const);

export type ApiErrorCode =
  (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

export interface ApiErrorEnvelope {
  readonly error: {
    readonly code: ApiErrorCode;
    readonly message: string;
    readonly http_status: number;
    readonly correlation_id: string;
    readonly retryable: boolean;
  };
}

export class BotCampApiError extends Error {
  readonly code: ApiErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;

  constructor(
    code: ApiErrorCode,
    httpStatus: number,
    message: string,
    retryable = false,
  ) {
    super(message);
    this.name = "BotCampApiError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = retryable;
  }

  toEnvelope(correlationId: string): ApiErrorEnvelope {
    return Object.freeze({
      error: Object.freeze({
        code: this.code,
        message: this.message,
        http_status: this.httpStatus,
        correlation_id: correlationId,
        retryable: this.retryable,
      }),
    });
  }
}
