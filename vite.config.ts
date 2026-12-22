import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    // Keep generated files, native manifests and existing visual fixtures stable.
    ignorePatterns: [
      "target/**",
      "appkit/target/**",
      "pnpm-lock.yaml",
      "CHANGELOG.md",
      "**/Cargo.toml",
      "tests/*.json",
      "docs/preferences.md",
      "docs/research/ui/README.md",
      "docs/tear.md",
    ],
  },
  staged: {
    "*.{js,mjs,ts,json,yml,yaml,md}": "vp fmt --no-error-on-unmatched-pattern",
    "*.rs": "rustfmt --edition 2024 --config skip_children=true",
  },
});
