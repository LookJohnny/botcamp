import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolveVersion } from "../../scripts/release-policy.js";

function computeShortBuildRevision(items: readonly string[]): string {
  let hash = 0x811c9dc5;
  const joined = items.join("|");
  for (let i = 0; i < joined.length; i += 1) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function botcampPwaShellPlugin(): Plugin {
  let rootDir = "";
  let outDir = "dist/client";

  return {
    name: "botcamp-pwa-shell",
    apply: "build",
    configResolved(resolved) {
      rootDir = resolved.root.replace(/\/+$/, "");
      const rawOut = resolved.build.outDir.replace(/\/+$/, "");
      outDir = rawOut.startsWith("/")
        ? rawOut
        : `${rootDir}/${rawOut.replace(/^\.?\//, "")}`;
    },
    async closeBundle() {
      const publicDir = `${rootDir}/public`;
      await this.fs.mkdir(outDir, { recursive: true });
      await this.fs.copyFile(
        `${publicDir}/manifest.webmanifest`,
        `${outDir}/manifest.webmanifest`,
      );

      let assetFiles: string[];
      try {
        assetFiles = await this.fs.readdir(`${outDir}/assets`);
      } catch {
        assetFiles = [];
      }

      const precacheAssetUrls = assetFiles
        .filter((file) => file.endsWith(".js") || file.endsWith(".css"))
        .sort((a, b) => a.localeCompare(b))
        .map((file) => `/assets/${file}`);

      const buildRev = computeShortBuildRevision(precacheAssetUrls);
      const swTemplate = await this.fs.readFile(`${publicDir}/sw.js`, {
        encoding: "utf8",
      });

      const release = resolveVersion(process.env["BOTCAMP_RELEASE_VERSION"]);
      const injectedSw = swTemplate
        .replace(
          '/* __BOTCAMP_SW_CACHE_BASE__ */ "botcamp-app-shell-v' + resolveVersion() + '"',
          JSON.stringify("botcamp-app-shell-v" + release),
        )
        .replace(
          '/* __BOTCAMP_SW_BUILD_REV__ */ ""',
          JSON.stringify(buildRev),
        )
        .replace(
          "/* __BOTCAMP_PRECACHE_ASSETS__ */ []",
          JSON.stringify(precacheAssetUrls),
        );

      await this.fs.writeFile(`${outDir}/sw.js`, injectedSw, {
        encoding: "utf8",
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), botcampPwaShellPlugin()],
  publicDir: false,
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Both lazy workspaces share the JSX runtime. Keep it together with
          // React so a phone never fetches a separate CommonJS helper chunk.
          if (/\/node_modules\/(?:react|react-dom|scheduler)\//u.test(id)) return "vendor-react";
          if (id.includes("node_modules/three/")) {
            return "vendor-three";
          }
          return undefined;
        },
      },
    },
  },
});
