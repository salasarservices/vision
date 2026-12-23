import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/worker/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "vision",
    compatibilityDate: "2026-12-21",
    entrypoint,
    env: {
      ANTHROPIC_API_KEY: bindings.secret(),
      CLAUDE_MODEL: bindings.text("claude-sonnet-5-5"),
    },
  },
});
