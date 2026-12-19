import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readJson, writeJson } from "./store.ts";

interface State {
  channel: string;
  interactive?: string;
  widget?: string;
  enrollment?: { hash: string; expires: number };
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
function accepts(expected: string | undefined, presented: unknown): boolean {
  return (
    !!expected &&
    typeof presented === "string" &&
    !!presented &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(hash(presented)))
  );
}

/** One personal installation per app. Reload on each request for immediate local revocation. */
export class Device {
  readonly #load: () => State | undefined;
  readonly #save: (state: State) => void;

  constructor(load = () => readJson<State>("device.json"), save = (state: State) => writeJson("device.json", state)) {
    this.#load = load;
    this.#save = save;
  }

  revoke() {
    this.#save({ channel: secret() });
  }

  channel() {
    const state = this.#load();
    if (state) return state.channel;
    const channel = secret();
    this.#save({ channel });
    return channel;
  }

  enroll() {
    const code = randomBytes(10).toString("hex").toUpperCase();
    this.#save({
      ...this.#load(),
      channel: this.channel(),
      // Canonical lowercase hashes also accept codes issued before v0.1.1.
      enrollment: { hash: hash(code.toLowerCase()), expires: Date.now() + 600_000 },
    });
    return code;
  }

  pair(code: string | undefined) {
    const state = this.#load();
    if (
      !state?.enrollment ||
      state.enrollment.expires <= Date.now() ||
      !accepts(state.enrollment.hash, code?.trim().toLowerCase())
    )
      return;
    const interactive = secret();
    const binding = secret();
    this.#save({ channel: state.channel, interactive: hash(interactive), widget: hash(binding) });
    return { interactive, binding };
  }

  interactive(key: string | undefined) {
    return accepts(this.#load()?.interactive, key);
  }

  // Scope the opaque recipient to this enrollment, including across bridge restarts.
  widget(binding: unknown) {
    const state = this.#load();
    return state && accepts(state.widget, binding) ? state.widget : undefined;
  }

  notifications(channel: string | null) {
    const state = this.#load();
    return state?.widget && accepts(hash(state.channel), channel) ? state.widget : undefined;
  }
}
