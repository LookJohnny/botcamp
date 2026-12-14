import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { expect, it } from "vitest";
import { stageRuntimeApplication } from "../scripts/stage-desktop-runtime.ts";

// Exercise the actual compiled bundles after a move. Resolving from a symlink to
// the development checkout hid missing production dependencies in older builds.
it("starts the relocated desktop CLI with its own PostgreSQL, Redis and OAR packages", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "BotCamp 桌面 ")));
  const app = join(base, "moved");
  try {
    const staging = join(base, "staging");
    mkdirSync(staging);
    stageRuntimeApplication(process.cwd(), staging, "desktop");
    // Move the application as one tree, including every relative module link.
    renameSync(staging, app);
    const store = join(app, "node_modules", ".pnpm") + sep;
    const options = { env: { PATH: process.env.PATH, HOME: base }, encoding: "utf8", timeout: 20_000 } as const;
    for (const [owner, name] of [
      ["services/api", "pg"], ["services/api", "@redis/client"], ["packages/oar-host", "@botiverse/oar"],
    ] as const) {
      // OAR only exports its ESM entrypoint. Load each module from its real owner.
      const resolved = execFileSync(process.execPath, ["--input-type=module", "-e",
        "await import(process.argv[1]); console.log(import.meta.resolve(process.argv[1]))", name],
        { ...options, cwd: join(app, owner) });
      expect(realpathSync(fileURLToPath(resolved.trim())).startsWith(store)).toBe(true);
    }
    expect(existsSync(join(app, "services/api/node_modules/@types/pg"))).toBe(false);
    const output = execFileSync(process.execPath, ["services/api/dist/cli.js", "collab", "botrank", "--help"], {
      ...options, cwd: app,
    });
    expect(JSON.parse(output).ok).toBe(true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 120_000);
