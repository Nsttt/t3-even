import { appendFileSync, cpSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

// Node 24 runs the TypeScript sources directly. Stage only the two runtime
// workspaces, preserving pnpm's local links and the frozen production lockfile.
const root = resolve(import.meta.dirname, "../../..");
const out = join(root, "apps/bridge/dist");
const copy = (path: string) => cpSync(join(root, path), join(out, path));

rmSync(out, { recursive: true, force: true });
for (const path of [
  "LICENSE",
  "README.md",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "apps/bridge/scripts/device.ts",
]) {
  copy(path);
}
// A production-only install intentionally omits the shared package's dev dependencies.
// Avoid pnpm trying to reinstall them every time the operator runs a command.
appendFileSync(join(out, "pnpm-workspace.yaml"), "\nverifyDepsBeforeRun: false\n");
for (const workspace of ["apps/bridge", "packages/shared"]) {
  copy(workspace + "/package.json");
  for (const name of readdirSync(join(root, workspace, "src"))) {
    if (name.endsWith(".ts") && !name.endsWith(".test.ts")) copy(workspace + "/src/" + name);
  }
}
