import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = fs.readFileSync("desktop/macos/BotCampMain.swift", "utf8");

describe("macOS portable launcher and downloads", () => {
  it.runIf(process.platform === "darwin")("preserves server and collab arguments under system Bash", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "BotCamp portable "));
    try {
      const script = fs.readFileSync("scripts/build-portable-release.sh", "utf8");
      const launcher = path.join(dir, "bin/botcamp");
      const api = path.join(dir, "services/api/dist/cli.js");
      for (const file of [launcher, api]) fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(launcher, script.split("<<'LAUNCHER'\n")[1]?.split("\nLAUNCHER\n")[0] ?? "");
      fs.writeFileSync(api, "console.log(JSON.stringify([process.env.BOTCAMP_PLATFORM_DB_PATH, ...process.argv.slice(2)]))");
      const data = path.join(dir, "server data");
      for (const args of [[], ["--backup-dir", "backup * dir", ""]]) {
        const output = execFileSync("/bin/bash", [
          launcher, "server", "--host", "127.0.0.1", "--port", "0", "--data-dir", data, ...args,
        ], { encoding: "utf8", env: { HOME: dir, PATH: process.env.PATH } });
        expect(JSON.parse(output)).toEqual([path.join(data, "platform.sqlite"), ...args]);
      }
      const options = { encoding: "utf8", env: { HOME: dir, PATH: process.env.PATH } } as const;
      expect(execFileSync("/bin/bash", [launcher, "help"], options)).toContain("botcamp collab");
      for (const args of [[], ["message", "--json", '{"text":"@青禾 @海星 * 试用"}']]) {
        const output = execFileSync("/bin/bash", [launcher, "collab", ...args], options);
        expect(JSON.parse(output)).toEqual([null, "collab", ...args]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["load", "data:text/plain;base64,QQ==", true],
    ["load", "data:text/plain;base64,", false],
    ["load", "data:text/plain;base64,  ", false],
    ["load", "QQ==", false],
    ["load", null, false],
    ["abort", null, false],
    ["error", null, false],
    ["fetch failure", null, false],
    ["HTTP failure", "data:text/plain;base64,QQ==", false],
  ] as const)("handles Blob %s with result %s", async (event, result, valid) => {
    const start = source.indexOf('document.addEventListener("click"');
    const script = source.slice(start, source.indexOf("    })();", start));
    const alert = vi.fn();
    const postMessage = vi.fn();
    const link = { getAttribute: (name: string) => name === "href" ? "blob:test" : "export.md" };
    const click = { target: { closest: () => link }, preventDefault: vi.fn() };
    runInNewContext(script, {
      document: { addEventListener: (_name: string, listener: (e: typeof click) => void) => listener(click) },
      window: { alert, webkit: { messageHandlers: { botcampSaveBlob: { postMessage } } } },
      fetch: async () => {
        if (event === "fetch failure") throw new Error("unavailable");
        return { ok: event !== "HTTP failure", blob: () => ({}) };
      },
      FileReader: class {
        result = result;
        onload?: () => void;
        onerror?: () => void;
        onabort?: () => void;
        onloadend?: () => void;
        readAsDataURL() {
          if (event === "error") this.onerror?.();
          else if (event === "abort") this.onabort?.();
          else this.onload?.();
          this.onloadend?.();
        }
      },
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(click.preventDefault).toHaveBeenCalledOnce();
    if (valid) {
      expect(postMessage).toHaveBeenCalledExactlyOnceWith({ filename: "export.md", base64: "QQ==" });
      expect(alert).not.toHaveBeenCalled();
    } else {
      expect(postMessage).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\S/));
    }
  });
});

describe("macOS desktop single instance", () => {
  it("starts all three built service CLIs through a symlinked bundle directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "BotCamp CLI "));
    try {
      const app = path.join(dir, "app");
      fs.symlinkSync(process.cwd(), app, "junction");
      for (const [service, title] of [
        ["services/api", "BotCamp API Server"],
        ["services/worker", "BotCamp Background Worker CLI"],
        ["apps/runner", "BotCamp Local Runner CLI"],
      ] as const) {
        const help = execFileSync(process.execPath, [path.join(app, service, "dist/cli.js"), "--help"], {
          cwd: dir, encoding: "utf8", timeout: 5_000, env: { HOME: dir, PATH: process.env.PATH },
        });
        expect(help).toContain(title);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps self-test headless and reopens the original window before a second UI can start", () => {
    const start = source.slice(source.indexOf('if CommandLine.arguments.contains("--self-test")'));
    expect(start).toMatch(/runHeadlessSelfTest\(\)[\s\S]+DesktopInstance\.claim\(\)[\s\S]+DesktopInstance\.reopen\(\)[\s\S]+NSApplication\.shared/);
    expect(start).toMatch(/--require-new-instance[\s\S]+exit\(EX_TEMPFAIL\)/);
    expect(source).toContain("runningApplications(withBundleIdentifier: bundleID)");
    expect(source).toContain("kAEReopenApplication");
    const reopen = source.slice(source.indexOf("func applicationShouldHandleReopen"), source.indexOf("func applicationWillTerminate"));
    expect(reopen).toContain("sender.unhide(nil)");
    expect(reopen).toContain("window.deminiaturize(nil)");
    expect(reopen).toContain("window.makeKeyAndOrderFront(nil)");
    expect(reopen).not.toMatch(/createMainWindow|loadActiveWorkspace|RuntimeSupervisor/);
  });

  it.runIf(process.platform === "darwin")("protects desktop settings and completed files on failure", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-native-"));
    try {
      const file = path.join(dir, "main.swift");
      const binary = path.join(dir, "native-test");
      // No app delegate or bundled services. Startup must fail after the
      // config round-trip, exercising cleanup on the error path.
      fs.writeFileSync(file, source.slice(0, source.indexOf("final class BotCampAppDelegate")) + `
func checkDownloads() throws {
  let dest = URL(fileURLWithPath: "export.md")
  let original = Data("original".utf8)
  try original.write(to: dest)
  for (name, content) in [("", "QQ=="), (" ", "QQ=="), ("ok", ""), ("ok", "Q!Q==")] {
    precondition(BlobExport(["filename": name, "base64": content]) == nil)
  }
  let blob = BlobExport(["filename": "export.md", "base64": "QQ=="])!
  precondition(blob.data == Data("A".utf8))
  let failed = PendingDownload(destination: dest)
  let complete = PendingDownload(destination: dest)
  precondition(failed.temporary != complete.temporary)
  try blob.data.write(to: failed.temporary)
  failed.discard()
  precondition(!FileManager.default.fileExists(atPath: failed.temporary.path))
  do { try failed.finish(); fatalError("Missing download replaced original") } catch is POSIXError {}
  try blob.data.write(to: complete.temporary)
  precondition((try? Data(contentsOf: dest)) == original)
  try complete.finish()
  precondition((try? Data(contentsOf: dest)) == blob.data)
  precondition(!FileManager.default.fileExists(atPath: complete.temporary.path))
}
try checkDownloads()
let fixture = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
guard defaultDataDirectory().resolvingSymlinksInPath().path == fixture.resolvingSymlinksInPath().path else { exit(2) }
exit(runHeadlessSelfTest())
`);
      const cache = path.join(os.tmpdir(), "botcamp-swift-module-cache");
      execFileSync("swiftc", ["-swift-version", "5", "-module-cache-path", cache, file, "-o", binary], { timeout: 90_000 });
      const desktop = path.join(dir, "Library/Application Support/BotCamp");
      const alias = path.join(dir, "alias");
      const tmp = path.join(dir, "tmp");
      fs.mkdirSync(desktop, { recursive: true });
      fs.symlinkSync(desktop, alias);
      fs.mkdirSync(tmp);
      const config = path.join(desktop, "desktop-config.json");
      const original = '{"remoteServerURL":"https://preserve.invalid"}';
      for (const override of [undefined, "  ", desktop, alias, path.join(dir, "explicit")]) {
        if (override === undefined) fs.writeFileSync(config, original);
        const result = spawnSync(binary, [desktop], {
          cwd: dir, encoding: "utf8", timeout: 10_000,
          env: { HOME: dir, CFFIXED_USER_HOME: dir, TMPDIR: tmp,
            ...(override === undefined ? {} : { BOTCAMP_DESKTOP_DATA_DIR: override }) },
        });
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain("Missing Contents/Resources bundle directory");
        if (override === undefined) {
          expect(fs.readFileSync(config, "utf8")).toBe(original);
          fs.unlinkSync(config);
        }
        expect(fs.readdirSync(desktop)).toEqual([]);
        expect(fs.readdirSync(tmp).filter(name => name.startsWith("botcamp-self-test-"))).toEqual([]);
      }
      expect(fs.existsSync(path.join(dir, "explicit/desktop-config.json"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it.runIf(process.platform === "darwin")("elects one process across workspaces and releases both locks on exit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-lock-"));
    try {
      // Compile only the production locking code. Redirect the namespace into
      // this fixture and stub discovery so the test never interacts with AppKit.
      const locks = source.slice(source.indexOf("private enum DesktopInstance"), source.indexOf("  static func reopen()"));
      expect(locks).toContain('"/private/tmp/\\(bundleID).\\(getuid()).lock"');
      const fixture = locks
        .replace('"/private/tmp/', 'CommandLine.arguments[1] + "/')
        .replace(/static func runningApp\(\)[\s\S]+?\n {2}\}/, "static func runningApp() -> Int? { nil }");
      const file = path.join(dir, "main.swift");
      const binary = path.join(dir, "lock-test");
      fs.writeFileSync(file, `import Darwin
import Foundation
func resolveDataDirectory() -> URL { URL(fileURLWithPath: CommandLine.arguments[2]) }
${fixture}
}
if let locks = try DesktopInstance.claim() {
  withExtendedLifetime(locks) {
    FileHandle.standardOutput.write(Data("primary".utf8))
    _ = readLine()
  }
} else {
  print("duplicate")
}
`);
      const cache = path.join(os.tmpdir(), "botcamp-swift-module-cache");
      execFileSync("swiftc", ["-module-cache-path", cache, file, "-o", binary], { timeout: 90_000 });
      const contenders = Array.from({ length: 4 }, (_, index) => {
        const workspace = path.join(dir, String(index));
        const child = spawn(binary, [dir, workspace], {
          env: { HOME: workspace, TMPDIR: workspace, BOTCAMP_DESKTOP_DATA_DIR: workspace },
        });
        return { child, closed: once(child, "close") };
      });
      try {
        const results = await Promise.all(contenders.map(async ({ child }) => {
          for await (const data of child.stdout) return String(data).trim();
          return "failed";
        }));
        expect(results.sort()).toEqual(["duplicate", "duplicate", "duplicate", "primary"]);
      } finally {
        for (const { child } of contenders) child.stdin.end();
        await Promise.all(contenders.map(c => c.closed));
      }
      const workspaces = fs.readdirSync(dir).filter(name => /^\d$/.test(name));
      expect(workspaces).toHaveLength(1);
      const restart = spawnSync(binary, [dir, path.join(dir, String(workspaces[0]))], { input: "\n", encoding: "utf8" });
      expect(restart.stdout).toBe("primary");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
