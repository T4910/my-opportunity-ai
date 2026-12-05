/**
 * Copies the backend settings from .env.local to the Convex deployment, so
 * every variable is filled in in one place. Skips empty values and the
 * front-end/deployment lines (CONVEX_DEPLOYMENT, VITE_*), which Convex doesn't
 * use. Values never appear on the command line or in the output.
 *
 *   node scripts/push-env.ts            # the deployment in .env.local
 *   node scripts/push-env.ts --prod     # the production deployment
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SKIP = /^(?:CONVEX_DEPLOYMENT|VITE_.*)$/;

const entries = readFileSync(".env.local", "utf8")
  .split("\n")
  .map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim()))
  .filter((m): m is RegExpExecArray => m !== null)
  .map(([, name, value]) => [name!, value!.trim().replace(/^(["'])(.*)\1$/, "$2")] as const)
  .filter(([name, value]) => value !== "" && !SKIP.test(name));

if (entries.length === 0) {
  console.log("Nothing to push: every backend value in .env.local is empty.");
  process.exit(0);
}

// A private temp file, so values stay out of the process list and shell history.
const dir = mkdtempSync(join(tmpdir(), "opportunitist-env-"));
const file = join(dir, ".env.push");
try {
  writeFileSync(file, entries.map(([name, value]) => `${name}=${JSON.stringify(value)}`).join("\n") + "\n", {
    mode: 0o600,
  });
  const args = ["exec", "convex", "env", "set", "--force", "--from-file", file];
  if (process.argv.includes("--prod")) args.push("--prod");
  const result = spawnSync("pnpm", args, { stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log(`Set ${entries.length} variable(s) on Convex: ${entries.map(([name]) => name).join(", ")}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
