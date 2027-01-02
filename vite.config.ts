import { defineConfig } from "vite-plus";

const ignored = [
  ".blood/**",
  "node_modules/**",
  "target/**",
  "workers/**/build/**",
  "workers/**/out/**",
  "workers/**/.wrangler/**",
  "workers/**/.blood/**",
];

export default defineConfig({
  fmt: {
    singleQuote: false,
    ignorePatterns: [
      ...ignored,
      "pkg/web/web_sys/host/generated.mjs",
      "workers/pkg/worker_build/entrypoint.mjs",
      "**/*.md",
      "pnpm-lock.yaml",
      ".release-please-manifest.json",
    ],
  },
  lint: {
    ignorePatterns: ignored,
    overrides: [
      {
        // The builder inserts references to these declarations when it emits each adapter.
        files: ["workers/pkg/worker_build/entrypoint.mjs"],
        rules: { "no-unused-vars": "off" },
      },
    ],
  },
  staged: {
    "*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}": ["vp fmt --check", "vp lint --deny-warnings"],
    "*.{json,jsonc,yaml,yml}": "vp fmt --check --no-error-on-unmatched-pattern",
    "*.blood": "sh .vite-hooks/check-blood",
  },
});
