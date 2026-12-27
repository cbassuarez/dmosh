import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Engine tests (src/mosh) are pure and run fine in node.
    environment: "node",
    globals: true,
    // e2e/ holds Playwright specs that drive the real app in a browser.
    // The separate fulfillment package runs node:test with Node 22's SQLite.
    exclude: ["**/node_modules/**", "dist/**", ".git/**", "e2e/**", "fulfillment/test/**"],
  },
});
