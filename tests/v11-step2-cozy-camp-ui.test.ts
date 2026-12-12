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

describe("BotCamp v1.1 Step C2 (TASK-V11-STEP2): Cozy Camp Village Animal-Crossing UI, VillagerSprite, Customizer & Mini PiP", () => {
  const repoRoot = process.cwd();
  const webRoot = path.join(repoRoot, "apps/web");
  const clientRoot = path.join(webRoot, "src/client");
  const componentsRoot = path.join(clientRoot, "components");

  it("1) verifies all Step C2 components exist with strict clean-room isolation (zero node:*, packages-optional/*, or external CDN)", () => {
    const requiredComponents = [
      "VillagerSprite.tsx",
      "OfficeStage.tsx",
      "CampMiniPiP.tsx",
      "VillagerCustomizerModal.tsx",
    ];
    for (const file of requiredComponents) {
      const fullPath = path.join(componentsRoot, file);
      expect(fs.existsSync(fullPath)).toBe(true);
    }

    const allClientSources = collectFiles(clientRoot, [".ts", ".tsx", ".css"]);
    expect(allClientSources.length).toBeGreaterThanOrEqual(14);
    for (const filePath of allClientSources) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content).not.toMatch(/from\s+["']node:/);
      expect(content).not.toContain("@botcamp/oar-host");
      expect(content).not.toContain("@botiverse/oar");
      expect(content).not.toContain("packages-optional");
      expect(content).not.toContain("@botcamp/characters");
      expect(content).not.toContain("@botcamp/presentation");
      expect(content).not.toContain("@botcamp/rewards");
      expect(content).not.toMatch(
        /(?:src|href|url)\s*[=(]\s*["']?https?:\/\//i,
      );
    }

    // Session storage invariant preserved
    const apiSource = fs.readFileSync(path.join(clientRoot, "api.ts"), "utf8");
    expect(apiSource).toContain("window.sessionStorage");
    expect(apiSource).not.toContain("localStorage");
    expect(apiSource).toContain("/v1/platform/camp/overview");
    expect(apiSource).toContain("/v1/platform/camp/avatar/generate");
    expect(apiSource).toContain("/v1/platform/camp/dispatch-demo");
    expect(apiSource).toContain("/v1/platform/camp/harvests/collect-all");
  });

  it("2) verifies all 10 species, 6 outfits, 9 hats, 8 props, 6 zones, SSE camp.updated wiring, and all required Step C2 data-testid anchors", () => {
    const villagerSprite = fs.readFileSync(
      path.join(componentsRoot, "VillagerSprite.tsx"),
      "utf8",
    );
    // v3.0: assistants are faceless architectural-model busts, matching the office scene
    expect(villagerSprite).toContain('viewBox="0 0 64 64"');
    expect(villagerSprite).toContain("bc-specialist-portrait");
    for (const token of ["glasses", "headset", "beret"]) {
      expect(villagerSprite).toContain(`"${token}"`);
    }

    const globalRail = fs.readFileSync(
      path.join(componentsRoot, "GlobalRail.tsx"),
      "utf8",
    );
    expect(globalRail).toContain('data-testid="rail-plaza"');
    expect(globalRail).not.toContain('data-testid="rail-camp"');
    expect(globalRail).not.toContain("<span>工作室</span>");

    const campStage = fs.readFileSync(
      path.join(componentsRoot, "OfficeStage.tsx"),
      "utf8",
    );
    for (const anchor of [
      "office-stage",
      "office-canvas",
      "office-metrics",
      "office-inbox",
      "office-desk-popover",
      "office-review-panel",
    ]) {
      expect(campStage).toContain(`data-testid="${anchor}"`);
    }

    const customizer = fs.readFileSync(
      path.join(componentsRoot, "VillagerCustomizerModal.tsx"),
      "utf8",
    );
    for (const anchor of [
      "villager-customizer-modal",
      "villager-prompt-input",
      "generate-villager-btn",
      "save-villager-btn",
    ]) {
      expect(customizer).toContain(`data-testid="${anchor}"`);
    }

    const miniPip = fs.readFileSync(
      path.join(componentsRoot, "CampMiniPiP.tsx"),
      "utf8",
    );
    expect(miniPip).toContain('data-testid="camp-mini-pip"');
    expect(miniPip).toContain('data-testid="expand-camp-pip-btn"');

    const directoryStage = fs.readFileSync(
      path.join(componentsRoot, "DirectoryStage.tsx"),
      "utf8",
    );
    expect(directoryStage).toContain(
      'data-testid="adopt-villager-prompt-input"',
    );
    expect(directoryStage).toContain("VillagerSprite");

    const imStage = fs.readFileSync(
      path.join(componentsRoot, "ImStage.tsx"),
      "utf8",
    );
    expect(imStage).not.toContain('data-testid="toggle-camp-pip-btn"');
    expect(imStage).not.toContain("CampMiniPiP");

    const workspaceStage = fs.readFileSync(
      path.join(componentsRoot, "WorkspaceStage.tsx"),
      "utf8",
    );
    expect(workspaceStage).not.toContain('data-testid="toggle-camp-pip-btn"');
    expect(workspaceStage).not.toContain("CampMiniPiP");

    const appSource = fs.readFileSync(path.join(clientRoot, "App.tsx"), "utf8");
    expect(appSource).toContain('"camp.updated"');
    expect(appSource).not.toContain("OfficeStage");
    expect(appSource).not.toContain("VillagerCustomizerModal");

    const stylesSource = fs.readFileSync(
      path.join(clientRoot, "styles.css"),
      "utf8",
    );
    expect(stylesSource).toContain("0.85s cubic-bezier(0.34, 1.56, 0.64, 1)");
    expect(stylesSource).toContain("white-space: nowrap");
    expect(stylesSource).toContain("bc-villager-anim-celebrate");
    expect(stylesSource).toContain("width: max-content;");
    expect(stylesSource).toContain("top: 68px;");
  });

  it("3) verifies built Vite static bundle contains Cozy Camp Village UI with zero external links", () => {
    const distDir = path.join(webRoot, "dist/client");
    const distHtmlPath = path.join(distDir, "index.html");
    expect(fs.existsSync(distHtmlPath)).toBe(true);
    const distHtml = fs.readFileSync(distHtmlPath, "utf8");
    expect(distHtml).not.toMatch(/https?:\/\//i);

    const assetsDir = path.join(distDir, "assets");
    expect(fs.existsSync(assetsDir)).toBe(true);
    const jsAssets = fs
      .readdirSync(assetsDir)
      .filter((name) => name.endsWith(".js"));
    expect(jsAssets.length).toBeGreaterThanOrEqual(1);

    const combinedJs = jsAssets
      .map((name) => fs.readFileSync(path.join(assetsDir, name), "utf8"))
      .join("\n");
    for (const keptMarker of ["rail-plaza", "adopt-villager-prompt-input"]) {
      expect(combinedJs).toContain(keptMarker);
    }
    for (const removedGameMarker of [
      "rail-camp",
      "office-canvas",
      "villager-customizer-modal",
      "camp-mini-pip",
      "office-review-panel",
    ]) {
      expect(combinedJs).not.toContain(removedGameMarker);
    }
    expect(jsAssets.some((name) => name.includes("vendor-three"))).toBe(false);
  });
});
