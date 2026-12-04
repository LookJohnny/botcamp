import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    conditions: ["@botcamp/source"],
  },
  test: {
    include: [
      "apps/*/tests/**/*.test.ts",
      "services/*/tests/**/*.test.ts",
      "packages/*/tests/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    environment: "node",
  },
});
