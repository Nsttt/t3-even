import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// pnpm runs workspace scripts inside each app. Resolve a relative override
// against the caller's directory so packaging and enrollment share state.
export const stateDir = process.env.T3_EVEN_HOME
  ? resolve(process.env.INIT_CWD ?? process.cwd(), process.env.T3_EVEN_HOME)
  : join(homedir(), ".config", "t3-even");

function path(name: string): string {
  return join(stateDir, name);
}

export function readJson<T>(name: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path(name), "utf8")) as T;
  } catch {
    return undefined;
  }
}

// Holds the T3 credential and the glasses key, so only this user may read it.
export function writeJson(name: string, value: unknown): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const tmp = path(`${name}.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path(name));
}

/** The secret the glasses send with every API call; generated once and reused. */
export function glassesKey(): string {
  const saved = readJson<{ key: string }>("glasses.json");
  if (saved?.key) return saved.key;
  const key = randomBytes(24).toString("base64url");
  writeJson("glasses.json", { key });
  return key;
}
