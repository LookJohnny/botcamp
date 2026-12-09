import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/out/**",
      "**/node_modules/**",
      "**/coverage/**",
      ".botcamp-data/**",
      "third-party/dependency-manifest.json",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "separate-type-imports" },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@botcamp/oar-host",
              message:
                "apps/web must never import @botcamp/oar-host or server-only runtimes.",
            },
            {
              name: "@botiverse/oar",
              message:
                "apps/web must not directly import @botiverse/oar Node entrypoints.",
            },
            {
              name: "child_process",
              message: "apps/web must not import Node.js child_process.",
            },
            {
              name: "fs",
              message: "apps/web must not import Node.js fs.",
            },
          ],
          patterns: [
            {
              group: ["node:*", "@botcamp/oar-host/*"],
              message:
                "apps/web must not import Node.js built-ins or @botcamp/oar-host internals.",
            },
          ],
        },
      ],
    },
  },
);
