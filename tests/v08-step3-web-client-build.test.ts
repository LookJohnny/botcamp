import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const WEB_CLIENT_DIST_DIR = path.join(REPO_ROOT, "apps", "web", "dist", "client");
const WEB_CLIENT_SRC_DIR = path.join(REPO_ROOT, "apps", "web", "src", "client");

const gatewaysToClose: BotCampApiGateway[] = [];

afterEach(() => {
  while (gatewaysToClose.length > 0) {
    const gw = gatewaysToClose.pop();
    try {
      gw?.searchEngine.close();
    } catch {
      // Ignore already-closed search DB
    }
    try {
      gw?.platformStore.close();
    } catch {
      // Ignore already-closed platform DB
    }
  }
});

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

describe("BotCamp v0.8 Step P3 (TASK-V08-STEP3): React 19 + Vite Web Client Build & Static Hosting", () => {
  it("verifies compiled Vite SPA output (index.html + /assets/*.js & *.css) exists with zero external CDN URLs", () => {
    const indexPath = path.join(WEB_CLIENT_DIST_DIR, "index.html");
    expect(
      fs.existsSync(indexPath),
      `Expected compiled Vite index.html at ${indexPath}`,
    ).toBe(true);

    const html = fs.readFileSync(indexPath, "utf8");
    expect(html).toContain('<div id="root"></div>');
    expect(html).toMatch(/\/assets\/[^"']+\.js/);
    expect(html).toMatch(/\/assets\/[^"']+\.css/);
    // Zero external HTTP/HTTPS CDN dependencies in index.html
    expect(html).not.toMatch(/https?:\/\//i);

    const assetsDir = path.join(WEB_CLIENT_DIST_DIR, "assets");
    expect(fs.existsSync(assetsDir)).toBe(true);
    const assetFiles = fs.readdirSync(assetsDir);
    const jsBundles = assetFiles.filter((f) => f.endsWith(".js"));
    const cssBundles = assetFiles.filter((f) => f.endsWith(".css"));

    expect(jsBundles.length).toBeGreaterThanOrEqual(1);
    expect(cssBundles.length).toBeGreaterThanOrEqual(1);

    for (const cssFile of cssBundles) {
      const cssRaw = fs.readFileSync(path.join(assetsDir, cssFile), "utf8");
      expect(cssRaw.length).toBeGreaterThan(200);
      expect(cssRaw).not.toMatch(/https?:\/\//i);
    }

    for (const jsFile of jsBundles) {
      const jsRaw = fs.readFileSync(path.join(assetsDir, jsFile), "utf8");
      expect(jsRaw.length).toBeGreaterThan(1000);
    }
  });

  it("serves compiled React SPA HTML on GET / and /assets/* with strict MIME + nosniff while rejecting path traversal with 404", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
    });
    gatewaysToClose.push(gateway);

    // 1. GET / returns compiled React SPA HTML
    const rootRes = await gateway.dispatch({
      method: "GET",
      path: "/",
    });
    expect(rootRes.status).toBe(200);
    expect(rootRes.contentType).toBe("text/html; charset=utf-8");
    expect(rootRes.headers?.["x-content-type-options"]).toBe("nosniff");
    const rootHtml = String(rootRes.body);
    expect(rootHtml).toContain('<div id="root"></div>');
    expect(rootHtml).toContain("/assets/");

    // 2. Discover compiled asset filenames and request them via gateway
    const assetsDir = path.join(WEB_CLIENT_DIST_DIR, "assets");
    const assetFiles = fs.readdirSync(assetsDir);
    const jsBundle = assetFiles.find((f) => f.endsWith(".js"));
    const cssBundle = assetFiles.find((f) => f.endsWith(".css"));
    expect(jsBundle).toBeTruthy();
    expect(cssBundle).toBeTruthy();
    if (!jsBundle || !cssBundle) {
      throw new Error("Expected compiled JS and CSS assets in dist/client/assets");
    }

    const jsRes = await gateway.dispatch({
      method: "GET",
      path: `/assets/${jsBundle}`,
    });
    expect(jsRes.status).toBe(200);
    expect(jsRes.contentType).toBe("application/javascript; charset=utf-8");
    expect(jsRes.headers?.["x-content-type-options"]).toBe("nosniff");
    expect(String(jsRes.body).length).toBeGreaterThan(1000);

    const cssRes = await gateway.dispatch({
      method: "GET",
      path: `/assets/${cssBundle}`,
    });
    expect(cssRes.status).toBe(200);
    expect(cssRes.contentType).toBe("text/css; charset=utf-8");
    expect(cssRes.headers?.["x-content-type-options"]).toBe("nosniff");
    expect(String(cssRes.body).length).toBeGreaterThan(200);

    // 3. Reject path traversal & nested/unknown asset paths with 404
    const maliciousPaths = [
      "/assets/../../package.json",
      "/assets/../../../etc/passwd",
      "/assets/%2e%2e/%2e%2e/package.json",
      "/assets/..%2findex.html",
      "/assets/nested/file.js",
      "/assets/nonexistent-bundle.js",
    ];
    for (const badPath of maliciousPaths) {
      const res = await gateway.dispatch({
        method: "GET",
        path: badPath,
      });
      expect(res.status, `Expected 404 for ${badPath}`).toBe(404);
    }
  });

  it("scans apps/web/src/client/**/*.{ts,tsx} for zero raw internal IDs, sessionStorage multi-tab isolation, and required data-testid anchors", () => {
    const clientFiles = walkFiles(WEB_CLIENT_SRC_DIR).filter(
      (f) => f.endsWith(".ts") || f.endsWith(".tsx"),
    );
    expect(clientFiles.length).toBeGreaterThanOrEqual(8);

    let combinedSource = "";
    for (const filePath of clientFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      combinedSource += `\n${content}`;

      // Zero raw internal IDs exposed in client source
      expect(
        content,
        `Raw internal principal ID found in ${filePath}`,
      ).not.toContain("pr_alice");
      expect(
        content,
        `Raw internal domain ID found in ${filePath}`,
      ).not.toContain("dom_alice_work");

      // Clean-room: zero node:* imports in browser code
      expect(
        content,
        `Forbidden node: import found in ${filePath}`,
      ).not.toMatch(/from\s+["']node:/);
    }

    // Verify vite.config.ts also has zero node:* imports
    const viteConfigPath = path.join(REPO_ROOT, "apps", "web", "vite.config.ts");
    const viteConfigRaw = fs.readFileSync(viteConfigPath, "utf8");
    expect(viteConfigRaw).not.toMatch(/from\s+["']node:/);

    // Verify sessionStorage (not localStorage) is used for per-tab session isolation
    const apiClientRaw = fs.readFileSync(
      path.join(WEB_CLIENT_SRC_DIR, "api.ts"),
      "utf8",
    );
    expect(apiClientRaw).toContain("window.sessionStorage");
    expect(apiClientRaw).not.toContain("localStorage");

    // Verify key UX data-testid anchors across the 4-pane React client
    const requiredTestIds = [
      "global-rail",
      "rail-im",
      "rail-plaza",
      "rail-directory",
      "rail-workspace",
      "runner-indicator",
      "theme-toggle",
      "account-switcher-btn",
      "open-register-modal",
      "new-thread-menu-btn",
      "create-group-btn",
      "im-message-list",
      "mention-popover",
      "slash-popover",
      "plaza-composer",
      "plaza-publish-btn",
      "plaza-feed-list",
      "forward-post-btn",
      "forward-modal",
      "create-bot-panel",
      "ai-providers-panel",
      "inspector-drawer",
    ];
    for (const testId of requiredTestIds) {
      expect(
        combinedSource,
        `Missing required data-testid="${testId}" in apps/web/src/client/`,
      ).toContain(`data-testid="${testId}"`);
    }
  });
});
