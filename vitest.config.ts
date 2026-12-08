import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          globals: true,
          environment: "node",
          include: ["tests/**/*.test.ts"],
          setupFiles: ["tests/setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "ui",
          globals: true,
          environment: "jsdom",
          include: ["tests/**/*.ui.test.tsx"],
          setupFiles: ["tests/setup.ts"],
        },
      },
    ],
  },
});
