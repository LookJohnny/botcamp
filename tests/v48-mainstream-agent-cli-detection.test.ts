import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  OAR_RUNTIME_CATALOG,
  OAR_RUNTIME_FAMILIES,
  connectorIdForOarFamily,
  isOarRuntimeFamily,
  resolveOarRuntimeCatalogEntry,
  type OarRuntimeFamily,
} from "../packages/contracts/src/index.js";
import {
  ControlledOarAdapter,
  buildAugmentedHostProbeEnv,
  clearHostAgentCliEnvCache,
  collectKnownHostCliBinDirs,
  createControlledScriptedRuntime,
  evaluateSupplementalRuntimeAuth,
  probeLocalEnvironment,
  runLiveOarTurn,
} from "../packages/oar-host/src/index.js";
import { LocalBotJobWorker } from "../apps/runner/src/index.js";
import { BotCampApiGateway, PlatformStore } from "../services/api/src/index.js";
import {
  buildFirstRunDetectedAssistants,
  classifyLocalRuntimeHonestFailure,
  resolveFirstRunAssistantName,
} from "../apps/web/src/client/ux-state.js";
import { engineLabelForBot } from "../apps/web/src/client/utils.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearHostAgentCliEnvCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore temp dir cleanup errors
      }
    }
  }
});

function createGatewayFetchBridge(gateway: BotCampApiGateway): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    let body: unknown;
    if (typeof init?.body === "string" && init.body.length > 0) {
      body = JSON.parse(init.body);
    }
    const res = await gateway.dispatch({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
      path: `${parsed.pathname}${parsed.search}`,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("v1.5.1 Installed Desktop Local CLI Detection & All 18 Mainstream Agent CLIs", () => {
  it("1) discovers real host Agent CLIs under macOS launchd minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin) and covers all 18 mainstream CLI contracts", async () => {
    expect(OAR_RUNTIME_FAMILIES).toHaveLength(18);
    expect(OAR_RUNTIME_CATALOG).toHaveLength(18);

    for (const family of OAR_RUNTIME_FAMILIES) {
      expect(isOarRuntimeFamily(family)).toBe(true);
      const entry = resolveOarRuntimeCatalogEntry(family);
      expect(entry).not.toBeNull();
      if (!entry) throw new Error(`Missing catalog entry for ${family}`);
      expect(entry.connectorId).toBe(`oar-${family}-local`);
      expect(resolveFirstRunAssistantName(entry.connectorId)).toBe(
        entry.shortName,
      );
      expect(engineLabelForBot("local_oar", family, null)).toContain("BOT ·");
    }

    // Simulate Finder / LaunchServices GUI `.app` minimal PATH
    const savedPath = process.env["PATH"];
    process.env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin";
    try {
      clearHostAgentCliEnvCache();
      const knownDirs = collectKnownHostCliBinDirs(os.homedir());
      expect(knownDirs.length).toBeGreaterThan(0);

      const augmented = await buildAugmentedHostProbeEnv();
      const augmentedPath = augmented["PATH"] ?? "";
      expect(augmentedPath.length).toBeGreaterThan(
        "/usr/bin:/bin:/usr/sbin:/sbin".length,
      );

      // Probe all 18 mainstream Agent CLIs at `account` depth under launchd minimal process.env.PATH!
      const snap = await probeLocalEnvironment({
        runtimes: OAR_RUNTIME_FAMILIES,
        depth: "account",
        timeoutMs: 15_000,
      });
      expect(snap.runtimes).toHaveLength(18);
      const returnedIds = snap.runtimes.map((r) => r.id);
      expect(returnedIds).toEqual([...OAR_RUNTIME_FAMILIES]);
      // Internal OAR JS harnesses (`bottega`, `pi`) must NEVER leak into user CLI detections
      expect(returnedIds).not.toContain("bottega");
      expect(returnedIds).not.toContain("pi");

      // If `codex`, `agy`, or `claude` exist in ~/.local/bin on this host, they MUST be found even when process.env.PATH lacked ~/.local/bin!
      const localBin = path.join(os.homedir(), ".local", "bin");
      for (const [bin, family] of [
        ["codex", "codex"],
        ["agy", "antigravity"],
        ["claude", "claude"],
      ] as const) {
        if (fs.existsSync(path.join(localBin, bin))) {
          const hit = snap.runtimes.find((r) => r.id === family);
          expect(hit?.installed, `Expected ${family} (${bin}) to be detected under minimal launchd PATH`).toBe(
            true,
          );
          expect(hit?.installationVia).toBe("executable");
          expect(hit?.detectedVersion).toBeTruthy();
        }
      }
    } finally {
      if (savedPath !== undefined) {
        process.env["PATH"] = savedPath;
      }
    }
  }, 25_000);

  it.skipIf(process.platform === "win32")("selects the newer bundled or standalone Codex while respecting explicit overrides", async () => {
    const home = makeTempDir("bc-v48-dual-codex-");
    const localBin = path.join(home, ".local", "bin");
    const bundledBin = path.join(
      home, "Applications", "ChatGPT.app", "Contents", "Resources",
      "codex-cli", "CodexCLI.app", "Contents", "MacOS",
    );
    const legacyBin = path.join(home, "Applications", "Codex.app", "Contents", "Resources");
    const install = (dir: string, version: string): void => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "codex"), `#!/bin/sh
case "$*" in
  "--version") echo "codex-cli ${version}" ;;
  "app-server --help") echo "Usage: codex app-server" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    };
    install(localBin, "0.174.0");
    install(bundledBin, "0.177.1");
    install(legacyBin, "0.99.0");
    expect(collectKnownHostCliBinDirs(home)).toEqual(
      expect.arrayContaining([localBin, bundledBin, legacyBin]),
    );

    const base = { HOME: home, OAR_CODEX_BIN: null };
    const detected = async (env: Readonly<Record<string, string | null>>) => {
      const snap = await probeLocalEnvironment({ runtimes: ["codex"], depth: "local", env });
      return snap.runtimes[0]?.detectedVersion;
    };
    expect(await detected(base)).toContain("0.177.1");
    expect(await detected({ ...base, OAR_CODEX_BIN: path.join(localBin, "codex") }))
      .toContain("0.174.0");
    const explicit = { ...base, PATH: localBin };
    expect(await buildAugmentedHostProbeEnv(explicit)).toBe(explicit);
    expect(await detected(explicit)).toContain("0.174.0");

    install(localBin, "0.177.10");
    expect(await detected(base)).toContain("0.177.10");
    install(bundledBin, "unknown");
    expect(await detected(base)).toContain("0.177.10");
  });

  // Six adapters launch multiple Node processes in sequence. Allow for cold
  // starts under parallel CI while retaining the individual turn deadlines.
  it("2) probes, authenticates, and executes controlled turns for all 6 custom mainstream CLI adapters (gemini, cursor, aider, copilot, goose, cline) installed in NVM bin", { timeout: 20_000 }, async () => {
    const fakeHome = makeTempDir("bc-v48-fake-home-");
    const nvmBinDir = path.join(
      fakeHome,
      ".nvm",
      "versions",
      "node",
      "v24.99.0",
      "bin",
    );
    const customFamilies = [
      { family: "gemini", bin: "gemini", version: "0.31.4" },
      { family: "cursor", bin: "cursor-agent", version: "1.6.2" },
      { family: "aider", bin: "aider", version: "0.85.1" },
      { family: "copilot", bin: "copilot", version: "1.2.0" },
      { family: "goose", bin: "goose", version: "1.12.0" },
      { family: "cline", bin: "cline", version: "3.9.0" },
    ] as const;

    // Phase A: Empty fakeHome -> all 6 uninstalled (`disconnected`)
    const emptyEnv = await buildAugmentedHostProbeEnv({ HOME: fakeHome });
    const emptySnap = await probeLocalEnvironment({
      runtimes: customFamilies.map((c) => c.family),
      depth: "account",
      env: emptyEnv,
    });
    for (const item of emptySnap.runtimes) {
      expect(item.installed).toBe(false);
      expect(item.installationKind).toBe("not_found");
    }

    // Phase B: Install real executable CLI scripts inside `~/.nvm/versions/node/v24.99.0/bin` (omitted from /usr/bin:/bin!)
    fs.mkdirSync(nvmBinDir, { recursive: true });
    for (const spec of customFamilies) {
      const binPath = path.join(nvmBinDir, spec.bin);
      const script = `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes("--version") || args.includes("-v")) {
  console.log("${spec.bin} v${spec.version}");
  process.exit(0);
}
if (args[0] === "status") {
  console.log("Not logged in.");
  process.exit(1);
}
const leakCheck = [
  process.env.BOTCAMP_DEVICE_CREDENTIAL,
  process.env.BOTCAMP_TASK_GRANT_TOKEN,
  process.env.BOTCAMP_SESSION_TOKEN,
].filter(Boolean);
if (leakCheck.length > 0) {
  console.error("SECRET_LEAKED");
  process.exit(2);
}
console.log("CLI_OK:${spec.family}:" + JSON.stringify({ cwd: process.cwd(), args }));
`;
      fs.writeFileSync(binPath, script, { mode: 0o755 });
    }

    // Build augmented env for `fakeHome` WITHOUT passing explicit PATH -> must auto-discover NVM bin!
    const cleanNoKeyEnv: Record<string, string | null> = {
      HOME: fakeHome,
      OPENAI_API_KEY: null,
      ANTHROPIC_API_KEY: null,
      ANTHROPIC_AUTH_TOKEN: null,
      GEMINI_API_KEY: null,
      GOOGLE_API_KEY: null,
      GOOGLE_GENERATIVE_AI_API_KEY: null,
      GOOGLE_APPLICATION_CREDENTIALS: null,
      CURSOR_API_KEY: null,
      COPILOT_GITHUB_TOKEN: null,
      GH_TOKEN: null,
      GITHUB_TOKEN: null,
      CLINE_API_KEY: null,
      DEEPSEEK_API_KEY: null,
      OPENROUTER_API_KEY: null,
      DASHSCOPE_API_KEY: null,
      MOONSHOT_API_KEY: null,
      XAI_API_KEY: null,
      AZURE_OPENAI_API_KEY: null,
      OLLAMA_API_BASE: null,
      OLLAMA_HOST: null,
    };
    const installedUnauthEnv = await buildAugmentedHostProbeEnv(cleanNoKeyEnv);
    expect(installedUnauthEnv["PATH"]).toContain(nvmBinDir);

    for (const spec of customFamilies) {
      const adapter = new ControlledOarAdapter({
        runtimeFamily: spec.family,
        orientDepth: "account",
        launchConfig: { cwd: os.tmpdir(), env: installedUnauthEnv },
      });
      const conn = await adapter.inspectConnection();
      expect(conn.connector_id).toBe(`oar-${spec.family}-local`);
      expect(conn.runtime_installed).toBe(true);
      expect(conn.authenticated).toBe(false);
      expect(conn.state).toBe("needs_login");
      expect(conn.runtime_version).toContain(spec.version);

      const diag = classifyLocalRuntimeHonestFailure(conn, true, false);
      expect(diag.failureCode).toBe("needs_login");
      expect(diag.ready).toBe(false);
    }

    // Phase C: Write official local auth/config files in `fakeHome` -> all 6 upgrade to `available`!
    fs.mkdirSync(path.join(fakeHome, ".gemini"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".gemini", "oauth_creds.json"),
      JSON.stringify({ refresh_token: "oauth_ref_ok", scope: "cloud-platform" }),
    );
    fs.mkdirSync(path.join(fakeHome, ".cursor"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".cursor", "auth.json"),
      JSON.stringify({ accessToken: "cur_tok_ok", email: "dev@example.com" }),
    );
    fs.writeFileSync(
      path.join(fakeHome, ".aider.conf.yml"),
      "model: sonnet\ndark-mode: true\n",
    );
    fs.mkdirSync(path.join(fakeHome, ".copilot"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".copilot", "config.json"),
      JSON.stringify({ logged_in_users: ["johnny"] }),
    );
    fs.mkdirSync(path.join(fakeHome, ".config", "goose"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".config", "goose", "config.yaml"),
      "GOOSE_PROVIDER: openai\nGOOSE_MODEL: gpt-4o\n",
    );
    fs.mkdirSync(path.join(fakeHome, ".cline", "data"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".cline", "data", "secrets.json"),
      JSON.stringify({ apiKey: "configured" }),
    );

    const workspaceRoot = makeTempDir("bc-v48-managed-ws-");
    process.env["BOTCAMP_DEVICE_CREDENTIAL"] = "bcc_should_never_leak_to_cli";
    try {
      for (const spec of customFamilies) {
        const adapter = new ControlledOarAdapter({
          runtimeFamily: spec.family,
          orientDepth: "account",
          launchConfig: { cwd: workspaceRoot, env: installedUnauthEnv },
        });
        const conn = await adapter.inspectConnection();
        expect(conn.state, `Expected ${spec.family} to be available`).toBe(
          "available",
        );
        expect(conn.runtime_installed).toBe(true);
        expect(conn.authenticated).toBe(true);
        expect(conn.model_ready).toBe(true);

        // Phase D: Execute real controlled turn inside `managed_workspace`!
        const subCwd = path.join(workspaceRoot, spec.family);
        fs.mkdirSync(subCwd, { recursive: true });
        const turnRes = await runLiveOarTurn({
          runtimeFamily: spec.family,
          prompt: ` summarize-${spec.family} `,
          launchConfig: {
            cwd: subCwd,
            permissionProfile: "managed_workspace",
            managedWorkspaceRoot: workspaceRoot,
            env: installedUnauthEnv,
          },
          timeoutMs: 10_000,
        });
        expect(turnRes.turnKind).toBe("ended");
        expect(turnRes.assistantText).toContain(`CLI_OK:${spec.family}:`);
        expect(turnRes.assistantText).toContain(`summarize-${spec.family}`);
      }
    } finally {
      delete process.env["BOTCAMP_DEVICE_CREDENTIAL"];
    }
  });

  it("3) verifies supplemental auth store/env readiness for opencode, dsh, claude settings.json, qwen, and kimi without leaking secrets", () => {
    const fakeHome = makeTempDir("bc-v48-supp-auth-");
    const baseNullEnv: Record<string, string | null> = {
      HOME: fakeHome,
      XDG_CONFIG_HOME: path.join(fakeHome, ".config"),
      XDG_DATA_HOME: path.join(fakeHome, ".local", "share"),
      OPENCODE_API_KEY: null,
      OPENAI_API_KEY: null,
      ANTHROPIC_API_KEY: null,
      ANTHROPIC_AUTH_TOKEN: null,
      CLAUDE_CODE_OAUTH_TOKEN: null,
      GEMINI_API_KEY: null,
      GOOGLE_API_KEY: null,
      GOOGLE_GENERATIVE_AI_API_KEY: null,
      DEEPSEEK_API_KEY: null,
      OPENROUTER_API_KEY: null,
      DASHSCOPE_API_KEY: null,
      QWEN_API_KEY: null,
      QWEN_TOKEN_PLAN_API_KEY: null,
      KIMI_API_KEY: null,
      MOONSHOT_API_KEY: null,
      XAI_API_KEY: null,
      AZURE_OPENAI_API_KEY: null,
      OLLAMA_API_BASE: null,
      OLLAMA_HOST: null,
    };

    for (const fam of ["opencode", "dsh", "claude", "qwen", "kimi"] as const) {
      expect(evaluateSupplementalRuntimeAuth(fam, baseNullEnv).authenticated).toBe(
        false,
      );
    }

    // 1. OpenCode via ~/.local/share/opencode/auth.json
    fs.mkdirSync(path.join(fakeHome, ".local", "share", "opencode"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(fakeHome, ".local", "share", "opencode", "auth.json"),
      JSON.stringify({ anthropic: { type: "oauth" } }),
    );
    expect(
      evaluateSupplementalRuntimeAuth("opencode", baseNullEnv).authenticated,
    ).toBe(true);

    // 2. DeepSeek CLI (dsh) via ~/.dsh/.credentials.yaml
    fs.mkdirSync(path.join(fakeHome, ".dsh"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".dsh", ".credentials.yaml"),
      "api_key: configured_locally\n",
    );
    expect(
      evaluateSupplementalRuntimeAuth("dsh", baseNullEnv).authenticated,
    ).toBe(true);

    // 3. Claude Code via ~/.claude/settings.json `env.ANTHROPIC_AUTH_TOKEN`
    fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".claude", "settings.json"),
      JSON.stringify({
        env: { ANTHROPIC_AUTH_TOKEN: " proxy_token_not_echoed " },
      }),
    );
    const claudeSupp = evaluateSupplementalRuntimeAuth("claude", baseNullEnv);
    expect(claudeSupp.authenticated).toBe(true);
    expect(claudeSupp.source).toBe("claude/settings.json(ANTHROPIC_AUTH_TOKEN)");
    expect(claudeSupp.source).not.toContain("proxy_token_not_echoed");

    // 4. Qwen Code via ~/.qwen/oauth_creds.json & Kimi via KIMI_API_KEY
    fs.mkdirSync(path.join(fakeHome, ".qwen"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, ".qwen", "oauth_creds.json"),
      JSON.stringify({ access_token: "qwen_oauth_ok" }),
    );
    expect(
      evaluateSupplementalRuntimeAuth("qwen", baseNullEnv).authenticated,
    ).toBe(true);
    expect(
      evaluateSupplementalRuntimeAuth("kimi", {
        ...baseNullEnv,
        KIMI_API_KEY: "kimi_key_present",
      }).authenticated,
    ).toBe(true);
  });

  it("4) routes reprobe/pause/resume & local_oar job execution across ALL 18 CLI families for a newly registered non-alice desktop user under allowDevImpersonation=false", async () => {
    const dbDir = makeTempDir("bc-v48-desktop-gw-");
    const workspacesDir = makeTempDir("bc-v48-worker-ws-");
    const desktopSecret = "bcc_mac_0123456789abcdef0123456789abcdef0123456789abcdef";

    // Simulate installed `BotCamp.app` under NODE_ENV=production:
    // `allowDevImpersonation: false`, `shareBootstrapDeviceOnLocalWorkstation: true`, `cleanWorkspaceBootstrap: true`
    const gateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(dbDir, "platform.sqlite"),
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: false,
      shareBootstrapDeviceOnLocalWorkstation: true,
      devBootstrapDeviceCredential: {
        device_id: "macos_desktop_runner",
        owner_principal_id: "pr_alice",
        raw_token: desktopSecret,
      },
    });

    try {
      // 1. Embedded desktop Runner sends heartbeat reporting all 18 mainstream Agent CLIs
      const all18Inspections = OAR_RUNTIME_FAMILIES.map((family, idx) => ({
        connector_id: connectorIdForOarFamily(family),
        state: idx < 12 ? ("available" as const) : ("needs_login" as const),
        runtime_installed: true,
        authenticated: idx < 12,
        model_ready: idx < 12,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控隔离工作区副本执行",
        adapter_version: "0.2.0",
        runtime_version: `0.143.0 (${family}/1.0.0)`,
        observed_at: new Date().toISOString(),
      }));

      const hbRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/heartbeat",
        headers: { "x-device-credential": desktopSecret },
        body: {
          paused_locally: false,
          active_workspace_roots: [],
          runtime_inspections: all18Inspections,
        },
      });
      expect(hbRes.status).toBe(200);

      // 2. Real user registers a brand-new account `@johnny` (NOT `@alice`!)
      const regRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/auth/register",
        body: {
          handle: "johnny",
          display_name: "Johnny",
          password: "DesktopUserPass!2026",
        },
      });
      expect(regRes.status).toBe(201);
      const johnnyToken = (regRes.body as { session_token: string }).session_token;
      const johnnyHeaders = { authorization: `Bearer ${johnnyToken}` };

      // 3. `@johnny` immediately sees `macos_desktop_runner` online + all 18 runtimes!
      const statusRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/runner/status",
        headers: johnnyHeaders,
      });
      expect(statusRes.status).toBe(200);
      const statusBody = statusRes.body as {
        runner_online: boolean;
        device_id: string;
        local_oar_runtimes: readonly { connector_id: string; state: string }[];
      };
      expect(statusBody.runner_online).toBe(true);
      expect(statusBody.device_id).toBe("macos_desktop_runner");
      expect(statusBody.local_oar_runtimes).toHaveLength(18);

      const firstRunItems = buildFirstRunDetectedAssistants(
        statusBody.local_oar_runtimes as never,
        statusBody.runner_online,
      );
      expect(firstRunItems).toHaveLength(18);
      expect(firstRunItems.filter((i) => i.tone === "ready")).toHaveLength(12);
      expect(firstRunItems.filter((i) => i.tone === "needs_login")).toHaveLength(6);

      // 4. `@johnny` clicks "重新探测 CLI" (`action: "reprobe"`) -> MUST queue & deliver to `macos_desktop_runner`!
      const reprobeCtrl = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/runner/control",
        headers: johnnyHeaders,
        body: { action: "reprobe" },
      });
      expect(reprobeCtrl.status).toBe(200);
      expect((reprobeCtrl.body as { queued: boolean }).queued).toBe(true);

      const claimDrained = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": desktopSecret },
        body: {},
      });
      expect(claimDrained.status).toBe(200);
      expect(
        (claimDrained.body as { control_directives: readonly string[] })
          .control_directives,
      ).toContain("reprobe");

      // 5. `@johnny` pauses and resumes `macos_desktop_runner`
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/runner/control",
        headers: johnnyHeaders,
        body: { action: "pause" },
      });
      const pausedClaim = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": desktopSecret },
        body: {},
      });
      expect((pausedClaim.body as { paused: boolean }).paused).toBe(true);

      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/runner/control",
        headers: johnnyHeaders,
        body: { action: "resume" },
      });

      // 6. `@johnny` creates a `local_oar` Bot for ALL 18 mainstream Agent CLIs and runs self-test on each!
      const createdHandlesByFamily = new Map<OarRuntimeFamily, string>();
      for (const entry of OAR_RUNTIME_CATALOG) {
        const createBotRes = await gateway.dispatch({
          method: "POST",
          path: "/v1/platform/bots",
          headers: johnnyHeaders,
          body: {
            handle: `cli_${entry.family}_bot`,
            display_name: `${entry.shortName} 专家`,
            bot_engine: "local_oar",
            oar_runtime_family: entry.family,
            default_permission_profile: "managed_workspace",
          },
        });
        expect(
          createBotRes.status,
          `Failed creating bot for ${entry.family}: ${JSON.stringify(createBotRes.body)}`,
        ).toBe(201);
        const createdActor = (
          createBotRes.body as {
            bot: {
              handle: string;
              oar_runtime_family: string;
              connector_id: string;
            };
          }
        ).bot;
        expect(createdActor.oar_runtime_family).toBe(entry.family);
        expect(createdActor.connector_id).toBe(entry.connectorId);
        createdHandlesByFamily.set(entry.family, createdActor.handle);

        const selfTestRes = await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/bots/${createdActor.handle}/test`,
          headers: johnnyHeaders,
          body: {},
        });
        expect(selfTestRes.status).toBe(200);
        const stBody = selfTestRes.body as {
          ok: boolean;
          state: string;
          action_hint: string | null;
        };
        const isReadyInFixture =
          OAR_RUNTIME_FAMILIES.indexOf(entry.family) < 12;
        if (isReadyInFixture) {
          expect(stBody.ok).toBe(true);
          expect(stBody.state).toBe("available");
        } else {
          expect(stBody.ok).toBe(false);
          expect(stBody.state).toBe("needs_login");
          expect(stBody.action_hint).toContain(entry.loginCmd);
        }
      }

      // 7. End-to-end `LocalBotJobWorker` execution for `@johnny` across newly added CLI families (`gemini`, `cursor`, `opencode`, `qwen`)!
      const customRuntimes: Partial<
        Record<OarRuntimeFamily, ReturnType<typeof createControlledScriptedRuntime>>
      > = {};
      for (const family of ["gemini", "cursor", "opencode", "qwen"] as const) {
        customRuntimes[family] = createControlledScriptedRuntime({
          id: family,
          onTurn: async ({ cwd, prompt }) => {
            fs.writeFileSync(
              path.join(cwd, `${family}-output.md`),
              `# Delivered by ${family}\n\nPrompt: ${prompt.slice(0, 80)}\n`,
              "utf8",
            );
            return `已完成 ${family} 本机 CLI 任务交付。`;
          },
        });
      }

      const worker = new LocalBotJobWorker({
        apiUrl: "http://127.0.0.1:4020",
        deviceCredential: desktopSecret,
        workspacesBaseDir: workspacesDir,
        fetchImpl: createGatewayFetchBridge(gateway),
        customRuntimes,
      });

      for (const family of ["gemini", "cursor", "opencode", "qwen"] as const) {
        const botHandle = createdHandlesByFamily.get(family) ?? "";
        expect(botHandle.length).toBeGreaterThan(0);
        const dmRes = await gateway.dispatch({
          method: "POST",
          path: "/v1/platform/im/threads",
          headers: johnnyHeaders,
          body: { thread_kind: "direct", target_handle: botHandle },
        });
        expect([200, 201]).toContain(dmRes.status);
        const threadId = (dmRes.body as { thread: { thread_id: string } }).thread
          .thread_id;

        const msgRes = await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/im/threads/${threadId}/messages`,
          headers: johnnyHeaders,
          body: { body: `请用 ${family} 帮我生成一份架构检查摘要` },
        });
        expect(msgRes.status).toBe(201);

        const pollOutcome = await worker.pollOnce();
        expect(pollOutcome.claimed).toBe(true);
        expect(pollOutcome.status).toBe("completed");

        const tasksRes = await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(threadId)}`,
          headers: johnnyHeaders,
        });
        const tasks = (
          tasksRes.body as {
            items: readonly {
              status: string;
              artifacts: readonly { filename: string }[];
            }[];
          }
        ).items;
        expect(["waiting_approval", "delivered"]).toContain(tasks[0]?.status);
        expect(
          tasks[0]?.artifacts.some((a) => a.filename === `${family}-output.md`),
        ).toBe(true);
      }
    } finally {
      gateway.close();
    }
  });

  it("5) losslessly migrates legacy v1.4 SQLite tables with narrow 3-runtime CHECK constraints to accept all 18 mainstream CLI families", () => {
    const migDir = makeTempDir("bc-v48-sqlite-mig-");
    const dbPath = path.join(migDir, "legacy.sqlite");

    // Seed a legacy v1.4 database with narrow `IN ('antigravity', 'claude', 'codex')` CHECK constraints
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      CREATE TABLE platform_actors (
        actor_id TEXT PRIMARY KEY,
        handle TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('human', 'bot')),
        avatar_hue INTEGER NOT NULL DEFAULT 210,
        avatar_emoji TEXT NOT NULL DEFAULT '🙂',
        bio TEXT NOT NULL DEFAULT '',
        role_title TEXT NOT NULL DEFAULT '',
        password_hash TEXT,
        is_demo_account INTEGER NOT NULL DEFAULT 0,
        owner_actor_id TEXT REFERENCES platform_actors(actor_id),
        bot_engine TEXT CHECK (bot_engine IS NULL OR bot_engine IN ('local_oar', 'cloud_api', 'builtin')),
        oar_runtime_family TEXT CHECK (oar_runtime_family IS NULL OR oar_runtime_family IN ('antigravity', 'claude', 'codex')),
        connector_id TEXT,
        cloud_provider_id TEXT,
        cloud_model TEXT,
        system_prompt TEXT NOT NULL DEFAULT '',
        default_permission_profile TEXT CHECK (default_permission_profile IS NULL OR default_permission_profile IN ('read_only_probe', 'managed_workspace')),
        slash_commands_json TEXT NOT NULL DEFAULT '[]',
        online_state TEXT NOT NULL DEFAULT 'online' CHECK (online_state IN ('online', 'offline', 'busy')),
        bot_template_id TEXT DEFAULT NULL,
        bot_ask_questions TEXT NOT NULL DEFAULT '',
        bot_reject_rules TEXT NOT NULL DEFAULT '',
        gatekeeper_enabled INTEGER NOT NULL DEFAULT 0,
        gatekeeper_bot_actor_id TEXT DEFAULT NULL,
        gatekeeper_welcome_tip TEXT NOT NULL DEFAULT '',
        gatekeeper_rules TEXT NOT NULL DEFAULT '',
        villager_spec_json TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO platform_actors (
        actor_id, handle, display_name, kind, created_at, updated_at
      ) VALUES (
        'usr_legacy', 'legacy_user', 'Legacy User', 'human', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
      );
      CREATE TABLE legacy_note_events (
        event_id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        retracted_at TEXT DEFAULT NULL
      );
      CREATE TABLE legacy_tombstones (
        actor_id TEXT NOT NULL,
        entity_key TEXT NOT NULL
      );
      -- Cross-table trigger referencing main.platform_actors (mirrors cloud-sync trg_sync_saved_note_retracted)
      CREATE TRIGGER trg_legacy_cross_table_actor_ref
      AFTER UPDATE OF retracted_at ON legacy_note_events
      WHEN NEW.retracted_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = NEW.actor_id)
      BEGIN
        INSERT INTO legacy_tombstones (actor_id, entity_key) VALUES (NEW.actor_id, NEW.event_id);
      END;
      -- Direct trigger on platform_actors itself (must survive table rebuild)
      CREATE TRIGGER trg_legacy_direct_actor_deleted
      AFTER DELETE ON platform_actors
      BEGIN
        INSERT INTO legacy_tombstones (actor_id, entity_key) VALUES (OLD.actor_id, OLD.handle);
      END;
    `);
    rawDb.close();

    const store = new PlatformStore({
      dbPath,
      autoSeed: false,
    });
    const gw = new BotCampApiGateway({ platformStore: store });
    try {
      expect(store.resolveActorByHandle("legacy_user")?.display_name).toBe(
        "Legacy User",
      );
      for (const family of [
        "gemini",
        "cursor",
        "opencode",
        "qwen",
        "kimi",
        "aider",
        "copilot",
        "goose",
        "cline",
        "codebuddy",
        "qoder",
        "factory",
        "grok",
        "dsh",
        "devin",
      ] as const) {
        const bot = store.createBotActor({
          ownerActorId: "usr_legacy",
          handle: `mig_${family}`,
          displayName: `Migrated ${family}`,
          botEngine: "local_oar",
          oarRuntimeFamily: family,
        });
        expect(bot.oar_runtime_family).toBe(family);
        expect(bot.connector_id).toBe(`oar-${family}-local`);
      }
    } finally {
      gw.close();
    }
  });
});
