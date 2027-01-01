import { defineConfig } from "vite-plus";

const ignored = [".blood/**", "node_modules/**", "target/**"];

export default defineConfig({
  fmt: {
    singleQuote: false,
    ignorePatterns: [
      ...ignored,
      "pkg/web_sys/host/generated.mjs",
      "**/*.md",
      "pnpm-lock.yaml",
      ".release-please-manifest.json",
    ],
  },
  lint: { ignorePatterns: ignored },
  staged: {
    "*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}": ["vp fmt --check", "vp lint --deny-warnings"],
    "*.{json,jsonc,yaml,yml}": "vp fmt --check --no-error-on-unmatched-pattern",
    "*.blood": "sh .vite-hooks/check-blood",
  },
});
