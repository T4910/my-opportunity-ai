import { defineConfig } from "vite-plus";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

const testing = process.env.VITEST !== undefined;

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // The app plugins start dev servers that keep Vitest from exiting.
  plugins: testing ? [] : [devtools(), nitro(), tailwindcss(), tanstackStart(), viteReact()],
  fmt: {
    printWidth: 120,
    ignorePatterns: ["convex/_generated/**", "src/routeTree.gen.ts", ".output/**", "pnpm-lock.yaml"],
  },
  lint: {
    ignorePatterns: ["convex/_generated/**", "src/routeTree.gen.ts", ".output/**", "dist/**"],
    jsPlugins: ["@tanstack/eslint-plugin-router", "@tanstack/eslint-plugin-query"],
    rules: {
      "@tanstack/router/create-route-property-order": "error",
      "@tanstack/query/exhaustive-deps": "error",
      "@tanstack/query/no-rest-destructuring": "warn",
      "@tanstack/query/stable-query-client": "error",
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
  test: {
    environment: "edge-runtime",
    include: ["convex/**/*.test.ts", "src/**/*.test.ts"],
    server: { deps: { inline: ["convex-test"] } },
  },
});
