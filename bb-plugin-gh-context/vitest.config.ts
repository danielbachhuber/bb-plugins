// Weeks and months start at local midnight; pinning the zone keeps tests
// independent of the machine they run on.
process.env.TZ = "UTC";

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Per-file `// @vitest-environment jsdom` docblocks opt individual suites
    // into a DOM; everything else stays on node.
    environment: "node",
  },
  resolve: {
    alias: { "@": new URL(".", import.meta.url).pathname },
    // A component-library file would otherwise load the repository root's
    // older SDK; bb gives the plugin its own at runtime.
    dedupe: ["@get-bb/plugin-sdk"],
  },
});
