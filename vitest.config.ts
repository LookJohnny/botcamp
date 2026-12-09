import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    conditions: ["@botcamp/source"],
    alias: {
      three: path.resolve(import.meta.dirname, "apps/web/node_modules/three"),
    },
  },
  test: {
    include: [
      "apps/*/tests/**/*.test.ts",
      "services/*/tests/**/*.test.ts",
      "packages/*/tests/**/*.test.ts",
      "packages-optional/*/tests/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    environment: "node",
  },
});
