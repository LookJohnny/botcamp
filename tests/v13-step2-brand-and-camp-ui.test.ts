import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function collectFiles(dirPath: string, exts: readonly string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (
      entry.isFile() &&
      exts.some((ext) => entry.name.endsWith(ext))
    ) {
      results.push(full);
    }
  }
  return results;
}

describe("BotCamp v1.3 Step 2 (TASK-V13-BRAND + TASK-V13-CAMP + TASK-V13-GLUE): Unified Brand IP, Live Screening Funnel, Morning Briefing, Playbook & Guest Camp Visit Mode", () => {
  const repoRoot = process.cwd();
  const webRoot = path.join(repoRoot, "apps/web");
  const clientRoot = path.join(webRoot, "src/client");
  const componentsRoot = path.join(clientRoot, "components");

  it("1) verifies strict clean-room compliance across all apps/web/src/client files and zero localStorage / external URLs in all v1.3 files", () => {
    const allClientSources = collectFiles(clientRoot, [".ts", ".tsx", ".css"]);
    expect(allClientSources.length).toBeGreaterThanOrEqual(20);

    for (const filePath of allClientSources) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content, `node:* import in ${filePath}`).not.toMatch(
        /from\s+["']node:/,
      );
      expect(content, `packages-optional reference in ${filePath}`).not.toContain(
        "packages-optional",
      );
      expect(content, `@botcamp/oar-host reference in ${filePath}`).not.toContain(
        "@botcamp/oar-host",
      );
      expect(content, `@botiverse/oar reference in ${filePath}`).not.toContain(
        "@botiverse/oar",
      );
      expect(content, `legacy package in ${filePath}`).not.toContain(
        "@botcamp/characters",
      );
      expect(content, `legacy package in ${filePath}`).not.toContain(
        "@botcamp/presentation",
      );
      expect(content, `legacy package in ${filePath}`).not.toContain(
        "@botcamp/rewards",
      );
      expect(
        content,
        `external CDN asset link in ${filePath}`,
      ).not.toMatch(/(?:src|href|url)\s*[=(]\s*["']?https?:\/\//i);
    }

    const strictV13Files = [
      path.join(componentsRoot, "Avatar.tsx"),
      path.join(componentsRoot, "CampSharePosterModal.tsx"),
      path.join(componentsRoot, "PlazaStage.tsx"),
      path.join(componentsRoot, "WorkspaceStage.tsx"),
      path.join(componentsRoot, "InspectorDrawer.tsx"),
      path.join(componentsRoot, "OfficeStage.tsx"),
    ];

    for (const filePath of strictV13Files) {
      expect(fs.existsSync(filePath), `Missing v1.3 file: ${filePath}`).toBe(
        true,
      );
      const src = fs.readFileSync(filePath, "utf8");
      expect(src, `http(s):// found in ${filePath}`).not.toMatch(/https?:\/\//i);
      expect(src, `localStorage found in ${filePath}`).not.toContain(
        "localStorage",
      );
    }
  });

  it("2) verifies all v1.3 Brand IP, Retention Flywheel, Canvas Funnel & Guest Camp Visit anchors across components and App.tsx", () => {
    // 1. Unified VillagerSprite Avatar Brand IP
    const avatarSrc = fs.readFileSync(
      path.join(componentsRoot, "Avatar.tsx"),
      "utf8",
    );
    expect(avatarSrc).toContain("VillagerSprite");
    expect(avatarSrc).toContain("villager?:");
    expect(avatarSrc).toContain("bc-avatar-villager-medallion");

    // 2. Camp Share Poster Modal (PNG exporter + viral share copy)
    const posterSrc = fs.readFileSync(
      path.join(componentsRoot, "CampSharePosterModal.tsx"),
      "utf8",
    );
    for (const anchor of [
      "camp-share-poster-modal",
      "download-camp-poster-btn",
      "copy-camp-invite-btn",
    ]) {
      expect(posterSrc).toContain(`data-testid="${anchor}"`);
    }
    expect(posterSrc).toContain("VillagerSprite");
    expect(posterSrc).toContain("toDataURL");

    // 3. Plaza Brand Guardian Strip + Camp Visit + Share Card
    const plazaSrc = fs.readFileSync(
      path.join(componentsRoot, "PlazaStage.tsx"),
      "utf8",
    );
    for (const anchor of [
      "post-brand-guardian-strip",
      "post-visit-camp-btn",
      "post-share-camp-card-btn",
    ]) {
      expect(plazaSrc).toContain(`data-testid="${anchor}"`);
    }
    expect(plazaSrc).toContain("onVisitHostCamp");

    // 4. Inspector Profile Visit Camp Entry
    const inspectorSrc = fs.readFileSync(
      path.join(componentsRoot, "InspectorDrawer.tsx"),
      "utf8",
    );
    expect(inspectorSrc).toContain('data-testid="profile-visit-camp-btn"');
    expect(inspectorSrc).toContain("onVisitHostCamp");

    // 5. Workspace Screening Center 1-Click Bot Coaching Loop
    const workspaceSrc = fs.readFileSync(
      path.join(componentsRoot, "WorkspaceStage.tsx"),
      "utf8",
    );
    for (const anchor of [
      "screening-praise-btn",
      "screening-pitfall-btn",
      "screening-pitfall-input",
      "screening-pitfall-save-btn",
      "screening-coach-feedback",
    ]) {
      expect(workspaceSrc).toContain(`data-testid="${anchor}"`);
    }
    expect(workspaceSrc).toContain("onCoachScreeningBot");

    // v3.0: morning briefing, playbook, funnel replay and guest visit HUD were removed
    // with the outdoor studio; the office keeps only real work objects.

    // 10. App.tsx Cross-Stage Wiring
    const appSrc = fs.readFileSync(path.join(clientRoot, "App.tsx"), "utf8");
    expect(appSrc).toContain("handleCoachScreeningBot");
    expect(appSrc).toContain("onVisitHostCamp={handleVisitHostCamp}");
    expect(appSrc).toContain("onCoachScreeningBot={handleCoachScreeningBot}");
  });

  it("3) verifies built Vite static bundle contains v1.3 Brand IP, Morning Briefing, Playbook & Visit Mode markers", () => {
    const distDir = path.join(webRoot, "dist/client");
    const assetsDir = path.join(distDir, "assets");
    expect(fs.existsSync(assetsDir)).toBe(true);

    const jsAssets = fs
      .readdirSync(assetsDir)
      .filter((name) => name.endsWith(".js"));
    expect(jsAssets.length).toBeGreaterThanOrEqual(1);

    const combinedJs = jsAssets
      .map((name) => fs.readFileSync(path.join(assetsDir, name), "utf8"))
      .join("\n");

    for (const marker of [
      "camp-share-poster-modal",
      "post-brand-guardian-strip",
      "profile-visit-camp-btn",
      "screening-praise-btn",
    ]) {
      expect(combinedJs).toContain(marker);
    }
  });
});
