import fs from "node:fs";
import { expect, it, vi } from "vitest";
import { executeV55Text } from "../apps/runner/src/v55-text.js";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: launch }));

it("runs Claude only in bare mode with no tools, no host environment and the snapshot on stdin", async () => {
  let temporaryHome = "";
  const prompt = "--version\n这是一份项目资料";
  launch.mockImplementationOnce((
    command: string, args: string[], options: { cwd: string; env: Record<string, string> },
    done: (err: Error | null, out: string) => void,
  ) => {
    expect(command).toBe("claude");
    expect(args).toEqual(expect.arrayContaining([
      "--bare", "--disable-slash-commands", "--strict-mcp-config", "--no-session-persistence",
    ]));
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).not.toContain(prompt);
    expect(Object.keys(options.env).sort()).toEqual([
      "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "HOME", "PATH", "TMPDIR",
    ]);
    temporaryHome = String(options.env["HOME"]);
    expect(options.cwd).toBe(temporaryHome + "/empty");
    expect(fs.readdirSync(options.cwd)).toEqual([]);
    expect(fs.statSync(options.cwd).mode & 0o222).toBe(0);
    return {
      stdin: {
        on: vi.fn(),
        end: (value: string) => {
          expect(value).toBe(prompt);
          done(null, "输出文本。fixture-key");
        },
      },
    };
  });
  const output = await executeV55Text({
    job_kind: "v55_text", job_id: "test", oar_runtime_family: "claude", bot_handle: "helper",
    v55_provider: "claude", v55_expires_at: new Date(Date.now() + 30_000).toISOString(),
    task_id: null, thread_id: null, bot_message_id: null, source_project_dir: null,
    target_comment_post_id: null, parent_comment_id: null, prompt, permission_profile: "read_only_probe",
    task_grant_token: "fixture-grant", lease_epoch: 1,
  }, { anthropicKey: "fixture-key" }, new AbortController().signal, vi.fn(), "/fake/cli");
  expect(output).toBe("输出文本。[REDACTED]");
  expect(launch).toHaveBeenCalledOnce();
  expect(fs.existsSync(temporaryHome)).toBe(false);
});
