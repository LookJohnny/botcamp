import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import {
  ControlledOarAdapter,
  probeLocalEnvironment,
  runManagedWorkspaceSmoke,
  type ControlledRuntimeProbeSummary,
} from "../packages/oar-host/src/index.js";
import { DomesticOfficeAgentAdapter } from "../packages/runtime-extensions/src/index.js";
import {
  AdapterContractGuard,
  BC_CAPABILITY_KEYS,
  BC_CAPABILITY_STATUSES,
  BC_CAPABILITY_STATUS_LABELS_ZH,
  BC_EVIDENCE_SCOPES,
  BotCampCapabilityError,
  ConnectorCapabilityRegistry,
  DEFAULT_CONNECTOR_CAPABILITY_REGISTRY,
  SimulatedContractAdapter,
  TRUTHFUL_CONNECTION_BADGES,
  assertConnectorActionAllowed,
  mapOarProbeToConnectionState,
  resolveTruthfulConnectionState,
  validateConnectorEntry,
  type CapabilityMatrixSnapshot,
  type ConnectorCapabilityEntry,
} from "../services/api/src/bc-capabilities.js";
import {
  CloudLlmAbortedError,
  CloudLlmDriver,
} from "../services/api/src/cloud-llm-driver.js";

function withHostLocalBinEnv(): Readonly<Record<string, string | null>> {
  const localBin = path.join(os.homedir(), ".local", "bin");
  const currentPath =
    process.env["PATH"] ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
  const segments = currentPath.split(path.delimiter);
  const fullPath = segments.includes(localBin)
    ? currentPath
    : `${localBin}${path.delimiter}${currentPath}`;
  return { PATH: fullPath };
}

function createLocalSseFetch(testSecretKey: string): typeof fetch {
  const encoder = new TextEncoder();

  const streamFromChunks = (
    chunks: readonly string[],
    signal?: AbortSignal | null,
    holdOpenAfterFirstChunk = false,
  ): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const closeSafe = (): void => {
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // ignore already-closed stream
            }
          }
        };

        if (signal?.aborted) {
          controller.error(new DOMException("Aborted", "AbortError"));
          return;
        }

        if (holdOpenAfterFirstChunk) {
          const first = chunks[0];
          if (first !== undefined) {
            controller.enqueue(encoder.encode(first));
          }
          const onAbort = (): void => {
            if (!closed) {
              closed = true;
              try {
                controller.error(new DOMException("Aborted", "AbortError"));
              } catch {
                // ignore
              }
            }
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            closeSafe();
          }, 5_000);
          timer.unref();
          return;
        }

        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        closeSafe();
      },
    });

  return async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);

    if (parsed.pathname === "/v1/chat/completions") {
      return new Response(
        streamFromChunks(
          [
            'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"BC04\\n```artifact:report.md\\n# Ok\\n```"}}]}\n\n',
            "data: [DONE]\n\n",
          ],
          init?.signal,
        ),
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        },
      );
    }

    if (parsed.pathname === "/v1/messages") {
      return new Response(
        streamFromChunks(
          [
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Anthropic "}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"SSE ok"}}\n\n',
          ],
          init?.signal,
        ),
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        },
      );
    }

    if (parsed.pathname === "/slow/chat/completions") {
      return new Response(
        streamFromChunks(
          ['data: {"choices":[{"delta":{"content":"partial-chunk"}}]}\n\n'],
          init?.signal,
          true,
        ),
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        },
      );
    }

    return new Response(`Unauthorized key ${testSecretKey}`, {
      status: 401,
      headers: { "content-type": "text/plain" },
    });
  };
}

describe("BC04: Connector Capability Matrix, Server Enforcement & Adapter Contract", () => {
  it("(a) validates every matrix cell in capabilities.json and registry uses ONLY the 5 allowed Guide §6.3 statuses and cites version + evidence", () => {
    const jsonPath = path.resolve(
      process.cwd(),
      "docs/botcamp/BC04/capabilities.json",
    );
    expect(fs.existsSync(jsonPath)).toBe(true);

    const diskSnapshot = JSON.parse(
      fs.readFileSync(jsonPath, "utf8"),
    ) as CapabilityMatrixSnapshot;
    const registrySnapshot =
      DEFAULT_CONNECTOR_CAPABILITY_REGISTRY.exportMatrixSnapshot(
        diskSnapshot.generated_at,
      );

    // Zero drift between code registry and machine-readable JSON artifact
    expect(diskSnapshot).toEqual(registrySnapshot);
    expect(DEFAULT_CONNECTOR_CAPABILITY_REGISTRY.validateAll()).toEqual([]);

    const allowedStatuses = new Set<string>(BC_CAPABILITY_STATUSES);
    const allowedScopes = new Set<string>(BC_EVIDENCE_SCOPES);

    expect([...allowedStatuses]).toEqual([
      "doc_declared",
      "mock_passed",
      "real_passed",
      "unsupported",
      "unverified",
    ]);

    // Required connectors must all be present
    const connectorIds = new Set(
      diskSnapshot.connectors.map((entry) => entry.connector_id),
    );
    for (const requiredId of [
      "oar-antigravity-local",
      "oar-claude-local",
      "oar-codex-local",
      "cloud-openai-compatible",
      "cloud-anthropic-messages",
      "workbuddy-office",
      "qianwen-office",
      "doubao-work",
      "qianwen-office-desktop",
      "builtin-deterministic-wizard",
    ]) {
      expect(connectorIds.has(requiredId)).toBe(true);
    }

    for (const connector of diskSnapshot.connectors) {
      expect(validateConnectorEntry(connector)).toEqual([]);
      expect(allowedStatuses.has(connector.probe_record.status)).toBe(true);
      expect(allowedScopes.has(connector.probe_record.evidence_scope)).toBe(
        true,
      );
      expect(connector.probe_record.evidence_ref.trim().length).toBeGreaterThan(
        0,
      );

      // Verify session_modes cells
      for (const modeKey of [
        "create_new_session",
        "takeover_existing_session",
      ] as const) {
        const modeCell = connector.session_modes[modeKey];
        expect(allowedStatuses.has(modeCell.status)).toBe(true);
        expect(modeCell.status_label_zh).toBe(
          BC_CAPABILITY_STATUS_LABELS_ZH[modeCell.status],
        );
        expect(allowedScopes.has(modeCell.evidence_scope)).toBe(true);
        expect(modeCell.verified_version.trim().length).toBeGreaterThan(0);
        expect(modeCell.evidence_ref.trim().length).toBeGreaterThan(0);
      }

      // Verify all 11 Guide §6.3 capabilities exist and obey evidence-scope discipline
      expect(Object.keys(connector.capabilities).sort()).toEqual(
        [...BC_CAPABILITY_KEYS].sort(),
      );
      for (const capKey of BC_CAPABILITY_KEYS) {
        const capCell = connector.capabilities[capKey];
        expect(allowedStatuses.has(capCell.status)).toBe(true);
        expect(capCell.status_label_zh).toBe(
          BC_CAPABILITY_STATUS_LABELS_ZH[capCell.status],
        );
        expect(allowedScopes.has(capCell.evidence_scope)).toBe(true);
        expect(capCell.verified_version.trim().length).toBeGreaterThan(0);
        expect(capCell.evidence_ref.trim().length).toBeGreaterThan(0);

        if (capCell.status === "real_passed") {
          expect(capCell.evidence_scope).toBe("E2");
        }
        if (capCell.status === "mock_passed") {
          expect(capCell.evidence_scope).toBe("E1");
        }
        if (
          capCell.status === "doc_declared" ||
          capCell.status === "unverified"
        ) {
          expect(capCell.evidence_scope).toBe("E0");
        }
      }
    }

    const agyEntry =
      DEFAULT_CONNECTOR_CAPABILITY_REGISTRY.getOrThrow(
        "oar-antigravity-local",
      );
    for (const verifiedCap of [
      "launch",
      "completion_status",
      "file_access",
      "clean_exit",
      "credential_storage",
    ] as const) {
      expect(agyEntry.capabilities[verifiedCap].status).toBe("real_passed");
      expect(agyEntry.capabilities[verifiedCap].evidence_scope).toBe("E2");
      expect(agyEntry.capabilities[verifiedCap].verified_version).toBe(
        "0.143.0 (antigravity/1.5.21)",
      );
      expect(agyEntry.capabilities[verifiedCap].evidence_ref).toContain(
        "BC07/first-delivery-evidence.md",
      );
    }

    // Registry rejects invalid cells (e.g., claiming real_passed with E1 evidence or Model API pretending to be Native Office Agent)
    const sampleCloud =
      DEFAULT_CONNECTOR_CAPABILITY_REGISTRY.getOrThrow(
        "cloud-openai-compatible",
      );
    const badModelApiAsOffice: ConnectorCapabilityEntry = {
      ...sampleCloud,
      connector_id: "bad-model-as-office",
      native_office_agent: true,
    };
    expect(() =>
      new ConnectorCapabilityRegistry().register(badModelApiAsOffice),
    ).toThrow(/official_model_api connectors must NEVER declare native_office_agent: true/);

    const badRealWithE1: ConnectorCapabilityEntry = {
      ...sampleCloud,
      connector_id: "bad-real-with-e1",
      capabilities: {
        ...sampleCloud.capabilities,
        launch: {
          ...sampleCloud.capabilities.launch,
          status: "real_passed",
          status_label_zh: "真实通过",
          evidence_scope: "E1",
        },
      },
    };
    expect(() =>
      new ConnectorCapabilityRegistry().register(badRealWithE1),
    ).toThrow(/Status "real_passed" requires evidence_scope "E2"/);
  });

  it("(b) strictly separates Model API vs Native Office Agent and create_new_session vs takeover_existing_session", () => {
    const modelApis = DEFAULT_CONNECTOR_CAPABILITY_REGISTRY.listModelApis();
    const officeAgents =
      DEFAULT_CONNECTOR_CAPABILITY_REGISTRY.listNativeOfficeAgents();

    expect(modelApis.map((c) => c.connector_id).sort()).toEqual([
      "cloud-anthropic-messages",
      "cloud-openai-compatible",
    ]);
    for (const apiConn of modelApis) {
      expect(apiConn.integration_channel).toBe("official_model_api");
      expect(apiConn.native_office_agent).toBe(false);
      expect(apiConn.capabilities.file_access.status).toBe("unsupported");
      expect(apiConn.session_modes.takeover_existing_session.status).toBe(
        "unsupported",
      );
    }

    expect(officeAgents.map((c) => c.connector_id).sort()).toEqual([
      "doubao-work",
      "qianwen-office",
      "qianwen-office-desktop",
      "workbuddy-office",
    ]);
    for (const officeConn of officeAgents) {
      expect(officeConn.native_office_agent).toBe(true);
      expect(officeConn.qualification_state).toBe("pending_qualification");
      expect(officeConn.session_modes.create_new_session.status).toBe(
        "unverified",
      );
      expect(officeConn.session_modes.takeover_existing_session.status).toBe(
        "unsupported",
      );
      // Every single capability on unverified domestic office agents must be unverified or unsupported
      for (const capKey of BC_CAPABILITY_KEYS) {
        expect(["unverified", "unsupported"]).toContain(
          officeConn.capabilities[capKey].status,
        );
      }
    }

    // Desktop automation channel explicitly documents fragility points & forbids seamless-integration claims
    const qianwenDesktop = DEFAULT_CONNECTOR_CAPABILITY_REGISTRY.getOrThrow(
      "qianwen-office-desktop",
    );
    expect(qianwenDesktop.integration_channel).toBe("desktop_automation");
    expect(qianwenDesktop.desktop_automation_risks).toBeDefined();
    expect(
      qianwenDesktop.desktop_automation_risks?.fragility_points.length,
    ).toBeGreaterThanOrEqual(4);
    expect(
      qianwenDesktop.desktop_automation_risks
        ?.seamless_integration_claim_forbidden,
    ).toBe(true);

    // Calling generic Model API cannot be claimed as 千问办公 / 豆包工作 / WorkBuddy
    for (const modelConnId of [
      "cloud-openai-compatible",
      "cloud-anthropic-messages",
    ]) {
      expect(() =>
        assertConnectorActionAllowed(
          modelConnId,
          "claim_native_office_integration",
          { requestedProductLabel: "千问办公" },
        ),
      ).toThrowError(BotCampCapabilityError);

      try {
        assertConnectorActionAllowed(modelConnId, "dispatch_task", {
          executionMode: "simulation",
          claimNativeOfficeAgent: true,
          requestedProductLabel: "豆包工作",
        });
        expect.unreachable("Expected BotCampCapabilityError");
      } catch (err) {
        expect(err).toBeInstanceOf(BotCampCapabilityError);
        const capErr = err as BotCampCapabilityError;
        expect(capErr.statusCode).toBe(422);
        expect(capErr.code).toBe("CONNECTOR_CAPABILITY_UNSUPPORTED");
        expect(capErr.recoveryHint).toContain("原生办公 Agent");
      }
    }
  });

  it("(c) assertConnectorActionAllowed rejects unsupported actions (422) and resolveTruthfulConnectionState never reports fake connected states", () => {
    const guard = new AdapterContractGuard();

    // 1. takeover_existing_session MUST fail with 422 across all connectors even in simulation
    for (const connector of DEFAULT_CONNECTOR_CAPABILITY_REGISTRY.list()) {
      expect(() =>
        guard.assertActionAllowed(
          connector.connector_id,
          "takeover_existing_session",
          { executionMode: "simulation" },
        ),
      ).toThrowError(BotCampCapabilityError);

      try {
        assertConnectorActionAllowed(
          connector.connector_id,
          "takeover_existing_session",
        );
        expect.unreachable("Expected 422 for takeover_existing_session");
      } catch (err) {
        const capErr = err as BotCampCapabilityError;
        expect(capErr.statusCode).toBe(422);
        expect(capErr.code).toBe("CONNECTOR_CAPABILITY_UNSUPPORTED");
        expect(capErr.recoveryHint.length).toBeGreaterThan(0);
        const envelope = capErr.toEnvelope("corr_bc04_test");
        expect(envelope.error.status_code).toBe(422);
        expect(envelope.error.code).toBe("CONNECTOR_CAPABILITY_UNSUPPORTED");
        expect(envelope.error.correlation_id).toBe("corr_bc04_test");
      }
    }

    // 2. file_access on cloud-only LLM APIs MUST be rejected in both live and simulation modes
    for (const cloudId of [
      "cloud-openai-compatible",
      "cloud-anthropic-messages",
    ]) {
      for (const mode of ["live", "simulation"] as const) {
        try {
          assertConnectorActionAllowed(cloudId, "file_access", {
            executionMode: mode,
          });
          expect.unreachable("Expected 422 for cloud file_access");
        } catch (err) {
          expect(err).toBeInstanceOf(BotCampCapabilityError);
          const capErr = err as BotCampCapabilityError;
          expect(capErr.statusCode).toBe(422);
          expect(capErr.code).toBe("CONNECTOR_CAPABILITY_UNSUPPORTED");
          expect(capErr.capabilityStatus).toBe("unsupported");
          expect(capErr.recoveryHint).toContain("无本机文件读写能力");
        }
      }
    }

    // 3. Unverified domestic office agents MUST be rejected in both live and simulation modes
    for (const officeId of [
      "workbuddy-office",
      "qianwen-office",
      "doubao-work",
      "qianwen-office-desktop",
    ]) {
      for (const action of [
        "dispatch_task",
        "create_new_session",
        "launch",
        "claim_native_office_integration",
      ] as const) {
        try {
          assertConnectorActionAllowed(officeId, action, {
            executionMode: "simulation",
          });
          expect.unreachable(
            `Expected 422 for ${officeId}.${action}`,
          );
        } catch (err) {
          expect(err).toBeInstanceOf(BotCampCapabilityError);
          const capErr = err as BotCampCapabilityError;
          expect(capErr.statusCode).toBe(422);
          expect(capErr.code).toBe("CONNECTOR_CAPABILITY_UNSUPPORTED");
        }
      }
    }

    // 4. mock_passed capabilities MUST fail in live mode, but pass in explicit simulation mode
    expect(() =>
      assertConnectorActionAllowed("oar-codex-local", "launch", {
        executionMode: "live",
      }),
    ).toThrowError(BotCampCapabilityError);

    const simOk = assertConnectorActionAllowed("oar-codex-local", "launch", {
      executionMode: "simulation",
    });
    expect(simOk.allowed).toBe(true);
    expect(simOk.status).toBe("mock_passed");
    expect(simOk.evidence_scope).toBe("E1");

    // 5. Truthful connection badge coverage across all 6 permitted badges; NEVER "connected"
    const allowedBadges = new Set<string>(TRUTHFUL_CONNECTION_BADGES);
    expect(allowedBadges.has("connected")).toBe(false);

    // Runner offline -> runner_offline_unknown (even if cached flags were true!)
    const offlineState = resolveTruthfulConnectionState({
      connectorId: "oar-antigravity-local",
      runnerOnline: false,
      runtimeInstalled: true,
      authenticated: true,
      lastConfirmedAt: "2026-12-05T20:21:55Z",
    });
    expect(offlineState.badge).toBe("runner_offline_unknown");
    expect(offlineState.can_dispatch_live).toBe(false);
    expect(offlineState.can_claim_connected).toBe(false);
    expect(offlineState.last_confirmed_at).toBe("2026-12-05T20:21:55Z");

    // Mock-only verification MUST NEVER produce verified_ready
    const mockOnlyOar = resolveTruthfulConnectionState({
      connectorId: "oar-antigravity-local",
      runnerOnline: true,
      runtimeInstalled: true,
      authenticated: true,
      verificationContext: "mock_only",
    });
    expect(mockOnlyOar.badge).toBe("unverified_product");
    expect(mockOnlyOar.can_dispatch_live).toBe(false);
    expect(mockOnlyOar.can_claim_connected).toBe(false);
    expect(mockOnlyOar.is_mock_only).toBe(true);

    // Live host verified OAR -> verified_ready
    const readyOar = resolveTruthfulConnectionState({
      connectorId: "oar-antigravity-local",
      runnerOnline: true,
      runtimeInstalled: true,
      authenticated: true,
      detectedVersion: "1.5.21",
      verificationContext: "live_probe",
    });
    expect(readyOar.badge).toBe("verified_ready");
    expect(readyOar.can_dispatch_live).toBe(true);

    // Installed but unauthenticated -> needs_login
    const claudeNeedsLogin = resolveTruthfulConnectionState({
      connectorId: "oar-claude-local",
      runnerOnline: true,
      runtimeInstalled: true,
      authenticated: false,
      detectedVersion: "2.1.318",
      verificationContext: "live_probe",
    });
    expect(claudeNeedsLogin.badge).toBe("needs_login");
    expect(claudeNeedsLogin.can_dispatch_live).toBe(false);

    // Not installed -> not_installed
    const codexNotInstalled = resolveTruthfulConnectionState({
      connectorId: "oar-codex-local",
      runnerOnline: true,
      runtimeInstalled: false,
      authenticated: false,
      verificationContext: "live_probe",
    });
    expect(codexNotInstalled.badge).toBe("not_installed");
    expect(codexNotInstalled.can_dispatch_live).toBe(false);

    // Cloud API without key -> missing_api_key; with mock-only key -> unverified_product
    const cloudMissingKey = resolveTruthfulConnectionState({
      connectorId: "cloud-openai-compatible",
      apiKeyConfigured: false,
    });
    expect(cloudMissingKey.badge).toBe("missing_api_key");
    expect(cloudMissingKey.can_dispatch_live).toBe(false);

    const cloudMockOnlyKey = resolveTruthfulConnectionState({
      connectorId: "cloud-openai-compatible",
      apiKeyConfigured: true,
      apiKeyLiveVerified: false,
      verificationContext: "mock_only",
    });
    expect(cloudMockOnlyKey.badge).toBe("unverified_product");
    expect(cloudMockOnlyKey.can_dispatch_live).toBe(false);

    // Domestic office agents -> always unverified_product
    for (const officeId of [
      "workbuddy-office",
      "qianwen-office",
      "doubao-work",
      "qianwen-office-desktop",
    ]) {
      const officeState = resolveTruthfulConnectionState({
        connectorId: officeId,
        authenticated: true,
      });
      expect(officeState.badge).toBe("unverified_product");
      expect(officeState.can_dispatch_live).toBe(false);
    }
  });

  it("(d) E1 mock adapter contract passes full lifecycle (inspect -> create -> resume -> stream -> stop -> artifact -> crash reconcile) plus local HTTP SSE server & OAR/domestic extension checks", async () => {
    const guard = new AdapterContractGuard();
    const rawSim = new SimulatedContractAdapter({
      connector_id: "oar-antigravity-local",
      guard,
    });
    const guarded = guard.wrapAdapter(rawSim, "simulation");

    // 1. inspect: explicitly simulated and NEVER reports verified_ready
    const inspection = await guarded.inspect();
    expect(inspection.is_simulated).toBe(true);
    expect(inspection.connection_state.badge).toBe("unverified_product");
    expect(inspection.connection_state.can_dispatch_live).toBe(false);

    // 2. createSession rejects takeover_existing_session via guard (422)
    await expect(
      guarded.createSession({
        task_id: "task_bc04_bad_mode",
        attempt_id: "att_1",
        idempotency_key: "idem_bad_mode",
        session_mode: "takeover_existing_session",
        prompt: "attach to existing terminal",
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: "CONNECTOR_CAPABILITY_UNSUPPORTED",
    });

    // 3. createSession with create_new_session succeeds and is idempotent on same key
    const handle = await guarded.createSession({
      task_id: "task_bc04_sim_1",
      attempt_id: "att_1",
      idempotency_key: "idem_bc04_sim_1",
      session_mode: "create_new_session",
      prompt: "Summarize BC04 matrix",
      allow_file_access: true,
    });
    expect(handle.is_simulated).toBe(true);
    expect(handle.status).toBe("running");

    const duplicateHandle = await guarded.createSession({
      task_id: "task_bc04_sim_1",
      attempt_id: "att_1",
      idempotency_key: "idem_bc04_sim_1",
      session_mode: "create_new_session",
      prompt: "Summarize BC04 matrix",
      allow_file_access: true,
    });
    expect(duplicateHandle.execution_id).toBe(handle.execution_id);

    // 4. resumeSession works for tracked ID and refuses unknown ID without creating blank session
    const resumed = await guarded.resumeSession(
      handle.execution_id,
      handle.native_session_id,
    );
    expect(resumed.execution_id).toBe(handle.execution_id);
    await expect(
      guarded.resumeSession(handle.execution_id, "native_does_not_exist"),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: "CONNECTOR_CAPABILITY_UNSUPPORTED",
    });

    // 5. streamEvents returns structured events
    const events = await guarded.streamEvents(handle.execution_id);
    expect(events.map((e) => e.kind)).toEqual([
      "started",
      "text_delta",
      "artifact_ready",
    ]);

    // 6. requestApproval is blocked by guard because approval_request is unsupported on oar-antigravity-local
    await expect(
      guarded.requestApproval(handle.execution_id, {
        approval_id: "apr_1",
        action_summary: "Native tool approval",
        parameter_hash: "sha256_abc",
        decision: "approve",
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: "CONNECTOR_CAPABILITY_UNSUPPORTED",
    });

    // 7. collectArtifacts returns versioned artifact metadata
    const artifacts = await guarded.collectArtifacts(handle.execution_id);
    expect(artifacts.length).toBe(1);
    expect(artifacts[0]?.filename).toBe("bc04-simulated-summary.md");
    expect(artifacts[0]?.version).toBe(1);

    // 8. Offline/crashed requestStop MUST stay stop_requested (NEVER fake stopped) and reconcileAfterCrash -> outcome_unknown
    rawSim.simulateCrashWithoutReceipt(handle.execution_id);
    const offlineStop = await guarded.requestStop(handle.execution_id);
    expect(offlineStop.resulting_state).toBe("stop_requested");
    expect(offlineStop.confirmed_stopped_by_executor).toBe(false);
    expect(offlineStop.side_effect_disclaimer).toContain("不伪报已停止");

    const crashReconcile = await guarded.reconcileAfterCrash(
      handle.execution_id,
      "idem_bc04_sim_1",
    );
    expect(crashReconcile.state).toBe("outcome_unknown");
    expect(crashReconcile.safe_to_auto_retry).toBe(false);

    // 9. Online healthy execution stop confirms stopped + includes side-effect disclaimer
    const healthyHandle = await guarded.createSession({
      task_id: "task_bc04_sim_2",
      attempt_id: "att_2",
      idempotency_key: "idem_bc04_sim_2",
      session_mode: "create_new_session",
      prompt: "Healthy stop check",
    });
    const onlineStop = await guarded.requestStop(healthyHandle.execution_id);
    expect(onlineStop.resulting_state).toBe("stopped");
    expect(onlineStop.confirmed_stopped_by_executor).toBe(true);
    expect(onlineStop.side_effect_disclaimer).toContain("不代表撤销");

    const postStopReconcile = await guarded.reconcileAfterCrash(
      healthyHandle.execution_id,
      "idem_bc04_sim_2",
    );
    expect(postStopReconcile.state).toBe("stopped");

    // 10. E1 local HTTP SSE test fixture for CloudLlmDriver (openai_compatible + anthropic_messages + cancel + key redaction)
    const testSecretKey = "sk-bc04-local-sse-secret-9876543210";
    const mockBaseUrl = "http://127.0.0.1:40999";
    const driver = new CloudLlmDriver({
      fetchImpl: createLocalSseFetch(testSecretKey),
      defaultThrottleMs: 0,
    });

    const openAiDeltas: string[] = [];
    const openAiResult = await driver.streamCompletion({
      protocol: "openai_compatible",
      baseUrl: `${mockBaseUrl}/v1`,
      apiKey: testSecretKey,
      model: "mock-gpt",
      systemPrompt: "You are a test fixture.",
      messages: [{ role: "user", content: "Ping" }],
      onDelta: ({ delta }) => openAiDeltas.push(delta),
    });
    expect(openAiResult.fullText).toContain("Hello BC04");
    expect(openAiResult.artifacts.length).toBe(1);
    expect(openAiResult.artifacts[0]?.filename).toBe("report.md");
    expect(openAiDeltas.length).toBeGreaterThanOrEqual(1);

    const anthropicResult = await driver.streamCompletion({
      protocol: "anthropic_messages",
      baseUrl: `${mockBaseUrl}/v1`,
      apiKey: testSecretKey,
      model: "mock-claude",
      systemPrompt: "You are a test fixture.",
      messages: [{ role: "user", content: "Ping" }],
    });
    expect(anthropicResult.fullText).toBe("Anthropic SSE ok");

    // Mid-stream abort cancels cleanly with CloudLlmAbortedError
    const abortController = new AbortController();
    await expect(
      driver.streamCompletion({
        protocol: "openai_compatible",
        baseUrl: `${mockBaseUrl}/slow`,
        apiKey: testSecretKey,
        model: "mock-gpt",
        systemPrompt: "",
        messages: [{ role: "user", content: "Slow" }],
        signal: abortController.signal,
        onDelta: () => abortController.abort(),
      }),
    ).rejects.toBeInstanceOf(CloudLlmAbortedError);

    // Error responses scrub API key completely
    try {
      await driver.streamCompletion({
        protocol: "openai_compatible",
        baseUrl: `${mockBaseUrl}/fail`,
        apiKey: testSecretKey,
        model: "mock-gpt",
        systemPrompt: "",
        messages: [{ role: "user", content: "Fail" }],
      });
      expect.unreachable("Expected 401 failure");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).not.toContain(testSecretKey);
      expect(msg).toContain("[REDACTED_API_KEY]");
    }

    // SSRF guard blocks metadata hosts before any fetch executes
    await expect(
      driver.streamCompletion({
        protocol: "openai_compatible",
        baseUrl: "http://169.254.169.254/latest/meta-data",
        apiKey: testSecretKey,
        model: "mock-gpt",
        systemPrompt: "",
        messages: [{ role: "user", content: "SSRF" }],
      }),
    ).rejects.toMatchObject({
      code: API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      httpStatus: 400,
    });

    // 11. E1 managed_workspace smoke via @botcamp/oar-host & DomesticOfficeAgentAdapter pending_qualification gate
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bc04-e1-ws-"));
    try {
      const workspaceDir = path.join(tmpBase, "managed");
      fs.mkdirSync(workspaceDir, { recursive: true });
      const smoke = await runManagedWorkspaceSmoke({
        workspaceDir,
        prompt: "Write a marker inside managed_workspace",
        launchConfig: {
          managedWorkspaceRoot: tmpBase,
        },
        executeWorkspaceTask: (dir) => {
          fs.writeFileSync(path.join(dir, "bc04.txt"), "ok\n", "utf8");
          return "Wrote bc04.txt inside managed_workspace";
        },
      });
      expect(smoke.turnKind).toBe("ended");
      expect(smoke.permissionProfile).toBe("managed_workspace");
      expect(fs.readFileSync(path.join(workspaceDir, "bc04.txt"), "utf8")).toBe(
        "ok\n",
      );
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }

    const domesticPending = new DomesticOfficeAgentAdapter({
      extensionId: "qwen-office-cloud",
      upstream: {
        createTask: async () => ({
          remote_task_id: "rem_1",
          idempotency_key: "k1",
          status: "running",
          summary: "mock",
        }),
        queryTaskByIdempotencyKey: async () => null,
      },
    });
    expect(domesticPending.describe().qualification_state).toBe(
      "pending_qualification",
    );
    await expect(
      domesticPending.openExecution({
        task_id: "t1",
        attempt_id: "a1",
        execution_generation: 1,
        session_mode: "new",
        idempotency_key: "k1",
      }),
    ).rejects.toMatchObject({
      code: API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
      httpStatus: 403,
    });
  });

  it(
    "(e) E2 live local @botcamp/oar-host probe runs cleanly and maps installed, unauthenticated, and uninstalled runtimes truthfully",
    async () => {
      const hostEnv = withHostLocalBinEnv();
      const snapshot = await probeLocalEnvironment({
        runtimes: ["antigravity", "claude", "codex"],
        depth: "local",
        env: hostEnv,
        timeoutMs: 15_000,
      });

      expect(snapshot.depth).toBe("local");
      expect(snapshot.runtimes.length).toBe(3);

      const byId = new Map<string, ControlledRuntimeProbeSummary>(
        snapshot.runtimes.map((entry) => [entry.id, entry]),
      );

      // 1. Live antigravity probe mapping (depth=local skips account auth -> must NEVER return verified_ready!)
      const agyProbe = byId.get("antigravity") ?? null;
      expect(agyProbe).not.toBeNull();
      const agyMapped = mapOarProbeToConnectionState(
        "oar-antigravity-local",
        agyProbe,
        { runnerOnline: true, lastConfirmedAt: snapshot.observedAt },
      );
      if (agyProbe?.installed) {
        expect(agyProbe.detectedVersion).toBeTruthy();
        expect(agyMapped.badge).toBe("needs_login");
        expect(agyMapped.can_dispatch_live).toBe(false);
        expect(agyMapped.detected_version).toBe(agyProbe.detectedVersion);
      } else {
        expect(agyMapped.badge).toBe("not_installed");
        expect(agyMapped.can_dispatch_live).toBe(false);
      }

      // 2. Live claude probe mapping (sandbox query failure or unauthenticated -> never verified_ready)
      const claudeProbe = byId.get("claude") ?? null;
      expect(claudeProbe).not.toBeNull();
      const claudeMapped = mapOarProbeToConnectionState(
        "oar-claude-local",
        claudeProbe,
        { runnerOnline: true, lastConfirmedAt: snapshot.observedAt },
      );
      expect(["needs_login", "not_installed"]).toContain(claudeMapped.badge);
      expect(claudeMapped.can_dispatch_live).toBe(false);

      // Also verify host Runner claude/2.1.318 unauthenticated probe maps strictly to needs_login
      const claudeHostUnauthFixture: ControlledRuntimeProbeSummary = {
        id: "claude",
        installationProbeKind: "ok",
        installationKind: "available",
        installed: true,
        installationVia: "executable",
        executableCommand: "/opt/homebrew/bin/claude",
        detectedVersion: "2.1.318",
        installationReason: null,
        authProbeKind: "ok",
        authKind: "logged_out",
        authenticated: false,
        authSkippedBecause: null,
        authDetail: "Not signed in",
      };
      const claudeHostMapped = mapOarProbeToConnectionState(
        "oar-claude-local",
        claudeHostUnauthFixture,
        { runnerOnline: true, lastConfirmedAt: snapshot.observedAt },
      );
      expect(claudeHostMapped.badge).toBe("needs_login");
      expect(claudeHostMapped.can_dispatch_live).toBe(false);

      // 3. Live codex probe mapping (absent on host -> not_installed)
      const codexProbe = byId.get("codex") ?? null;
      expect(codexProbe).not.toBeNull();
      const codexMapped = mapOarProbeToConnectionState(
        "oar-codex-local",
        codexProbe,
        { runnerOnline: true, lastConfirmedAt: snapshot.observedAt },
      );
      if (!codexProbe?.installed) {
        expect(codexMapped.badge).toBe("not_installed");
        expect(codexMapped.can_dispatch_live).toBe(false);
      }

      // 4. Runner offline ALWAYS overrides even a verified live probe into runner_offline_unknown
      const offlineOverride = mapOarProbeToConnectionState(
        "oar-antigravity-local",
        agyProbe,
        { runnerOnline: false, lastConfirmedAt: snapshot.observedAt },
      );
      expect(offlineOverride.badge).toBe("runner_offline_unknown");
      expect(offlineOverride.can_dispatch_live).toBe(false);

      // 5. Cross-check ControlledOarAdapter live gate rejects execution when depth=local (unauthenticated)
      const agyAdapter = new ControlledOarAdapter({
        runtimeFamily: "antigravity",
        orientDepth: "local",
        launchConfig: { cwd: process.cwd(), env: hostEnv },
      });
      await expect(
        agyAdapter.openExecution({
          task_id: "task_bc04_live_gate",
          attempt_id: "att_1",
          execution_generation: 1,
          session_mode: "new",
          idempotency_key: "idem_bc04_live_gate",
          allow_simulation: false,
        }),
      ).rejects.toMatchObject({
        code: API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
        httpStatus: 409,
      });
    },
    25_000,
  );
});
