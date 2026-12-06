import { defineConfig } from "vitest/config";

const shared = {
  globals: true,
  restoreMocks: true
} as const;

export default defineConfig({
  test: {
    ...shared,
    projects: [
      { test: { ...shared, name: "unit", include: ["__tests__/*.test.ts"] } },
      { test: { ...shared, name: "cli", include: ["__tests__/cli/*.test.ts"] } },
      { test: { ...shared, name: "baselines", include: ["__tests__/baselines/*.test.ts"] } },
      { test: { ...shared, name: "release", include: ["__tests__/release/*.test.ts"] } }
    ]
  }
});
