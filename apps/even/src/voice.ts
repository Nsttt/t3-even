import { AudioInputSource, type EvenAppBridge, type AudioEvent } from "@evenrealities/even_hub_sdk";
import { paginate } from "@t3-even/shared/text";
import type { Input } from "./navigation.ts";

// Transient recording states share the reader. Decisions (queue, draft, errors)
// need their own text and still use a full page.
export type VoicePage = { title: string } & ({ footer: string; body?: never } | { body: string; footer?: never });
type Phase =
  | "checking"
  | "starting"
  | "recording"
  | "transcribing"
  | "preview"
  | "sending"
  | "queued"
  | "steering"
  | "result"
  | "closed";
type Queued = { id: string; text: string; nextCursor: number | null };
type Draft = { id: string; text: string; engine: string };
type Api = <T>(path: string, init: RequestInit) => Promise<T>;
const MAX_MS = 60000;

export class Dictation {
  #bridge: EvenAppBridge;
  #api: Api;
  #path: string;
  #show: (page?: VoicePage) => void;
  #phase: Phase = "checking";
  #queued?: Queued;
  #cursor = 0;
  #choice = 0;
  #pcm = new Uint8Array(0);
  #length = 0;
  #timer?: ReturnType<typeof setTimeout>;
  #draft?: Draft;
  #pages: string[] = [];
  #page = 0;
  #abort = new AbortController();

  constructor(bridge: EvenAppBridge, api: Api, path: string, show: (page?: VoicePage) => void) {
    this.#bridge = bridge;
    this.#api = api;
    this.#path = path + "/voice/";
    this.#show = show;
  }

  async start(cursor = 0) {
    this.#phase = "checking";
    this.#show({ title: "Checking queue...   2x: back", footer: "Checking queue" });
    try {
      const { queued } = await this.#api<{ queued: Queued | null }>(this.#path + "queue?cursor=" + cursor, {
        method: "GET",
      });
      if (this.#abort.signal.aborted) return;
      if (queued) {
        this.#menu(queued, cursor);
        return;
      }
      if (queued !== null || cursor !== 0) throw new Error("Queue changed");
    } catch {
      if (!this.#abort.signal.aborted) this.#result("Could not check the queue. Reopen the chat and try again.");
      return;
    }
    await this.#record();
  }

  #menu(item: Queued, cursor: number) {
    this.#phase = "queued";
    this.#cursor = cursor;
    this.#queued = item;
    this.#choice = 0;
    this.#page = 0;
    this.#pages = paginate(item.text, 48, 4);
    this.#showQueue();
  }

  #showQueue() {
    const pages = this.#pages.length;
    const count = pages > 1 ? " " + (this.#page + 1) + "/" + pages : "";
    const choices = ["Send now (Steer)", "Record replacement"];
    if (this.#queued?.nextCursor != null) choices.push("Next queued message");
    else if (this.#cursor) choices.push("First queued message");
    const hint = this.#choice === 0 ? "Tap: steer" : this.#choice === 1 ? "Tap: record" : "Tap: open";
    this.#show({
      title: "Queued" + count + "   " + hint + "   2x: keep",
      body:
        this.#pages[this.#page] +
        "\n\n" +
        choices.map((label, i) => (this.#choice === i ? "> " : "  ") + label).join("\n"),
    });
  }

  #moveQueue(down: boolean) {
    const lastChoice = this.#queued?.nextCursor != null || this.#cursor ? 2 : 1;
    if (down) {
      if (this.#page + 1 < this.#pages.length) this.#page++;
      else this.#choice = Math.min(lastChoice, this.#choice + 1);
    } else if (this.#choice) this.#choice--;
    else this.#page = Math.max(0, this.#page - 1);
    this.#showQueue();
  }

  async #record() {
    this.#phase = "starting";
    this.#pcm = new Uint8Array(32 * MAX_MS);
    this.#length = 0;
    this.#draft = undefined;
    this.#show({ title: "Starting microphone...   2x: cancel", footer: "Starting mic" });
    this.#timer = setTimeout(() => {
      void this.#closeMic();
      this.#result("Microphone timed out. Check Even App permissions.");
    }, 12000);
    const opened = await this.#bridge.audioControl(true, AudioInputSource.Glasses).catch(() => false);
    if (this.#phase !== "starting") {
      if (opened) await this.#closeMic();
      return;
    }
    clearTimeout(this.#timer);
    if (!opened) {
      void this.#closeMic();
      this.#result("Could not start the G2 microphone. Check Even App permissions.");
      return;
    }
    this.#phase = "recording";
    this.#show({ title: "Recording   Tap: stop   2x: cancel", footer: "● Recording    1× Stop" });
    this.#timer = setTimeout(() => void this.#stop(), MAX_MS);
  }

  audio(event: AudioEvent) {
    if (this.#phase !== "recording" || event.source === AudioInputSource.Phone) return;
    const samples = event.audioPcm.subarray(0, this.#pcm.length - this.#length);
    this.#pcm.set(samples, this.#length);
    this.#length += samples.length;
    if (this.#length === this.#pcm.length) void this.#stop();
  }

  async #closeMic() {
    const close = () => this.#bridge.audioControl(false).catch(() => false);
    if (!(await close())) return close();
    return true;
  }

  #action<T>(action: string) {
    const body =
      action === "replace"
        ? { id: this.#queued!.id, draftId: this.#draft!.id }
        : { id: action === "steer" ? this.#queued!.id : this.#draft?.id };
    return this.#api<T>(this.#path + action, { method: "POST", body: JSON.stringify(body) });
  }

  cancel() {
    clearTimeout(this.#timer);
    if (this.#phase === "starting" || this.#phase === "recording") void this.#closeMic();
    if (this.#phase === "preview") void this.#action("cancel").catch(() => {});
    this.#abort.abort();
    this.#pcm = new Uint8Array(0);
    this.#phase = "closed";
    this.#show();
  }

  input(input: Input) {
    if (this.#phase === "sending" || this.#phase === "steering") return;
    if (input.type === "double") {
      this.cancel();
      return;
    }
    if (input.type === "click") {
      if (this.#phase === "recording") void this.#stop();
      else if (this.#phase === "preview") void this.#confirm(this.#queued ? "replace" : "send");
      else if (this.#phase === "queued") {
        if (this.#choice === 0) void this.#confirm("steer");
        else if (this.#choice === 1) void this.#record();
        else void this.start(this.#queued?.nextCursor ?? 0);
      } else if (this.#phase === "result") this.cancel();
    } else if (this.#phase === "queued") this.#moveQueue(input.type === "next");
    else if (this.#phase === "preview") {
      this.#page = Math.max(0, Math.min(this.#pages.length - 1, this.#page + (input.type === "next" ? 1 : -1)));
      this.#preview();
    }
  }

  async #stop() {
    if (this.#phase !== "recording") return;
    clearTimeout(this.#timer);
    this.#phase = "transcribing";
    this.#show({ title: "Transcribing...   2x: cancel", footer: "Transcribing" });
    const pcm = this.#pcm.slice(0, this.#length);
    this.#pcm = new Uint8Array(0);
    const closed = await this.#closeMic();
    if (this.#abort.signal.aborted) return;
    if (!closed) {
      this.#result("Check the G2 microphone. Could not confirm stop. Nothing sent.");
      return;
    }
    if (pcm.length < 6400) {
      this.#result("No audio. Check G2 microphone access.");
      return;
    }
    try {
      const draft = await this.#api<Draft>(this.#path + "transcribe", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: pcm,
        signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(75000)]),
      });
      if (this.#abort.signal.aborted) return;
      this.#draft = draft;
      this.#page = 0;
      this.#pages = paginate(draft.text, 48, 7);
      this.#phase = "preview";
      this.#preview();
    } catch {
      if (!this.#abort.signal.aborted) this.#result("Could not transcribe. Nothing sent.");
    }
  }
  #preview() {
    const count = this.#pages.length > 1 ? " " + (this.#page + 1) + "/" + this.#pages.length : "";
    const hint = this.#queued ? "Tap: replace + steer" : "Tap: send";
    this.#show({ title: this.#draft!.engine + count + "  " + hint + "  2x: cancel", body: this.#pages[this.#page]! });
  }

  async #confirm(action: "send" | "steer" | "replace") {
    this.#phase = action === "send" ? "sending" : "steering";
    this.#show({
      title: "Voice message",
      body: action === "replace" ? "Replacing and steering..." : action === "steer" ? "Steering..." : "Sending...",
    });
    try {
      const result = await this.#action<{ delivery: string }>(action);
      if (this.#abort.signal.aborted) return;
      if (result.delivery === "queued") this.#menu({ ...this.#draft!, nextCursor: null }, 0);
      else if (result.delivery === "edited")
        this.#result("Message updated. Steer not confirmed. Check T3 before retrying.");
      else this.#result(result.delivery === "steered" ? "Steered." : "Message sent.");
    } catch {
      if (this.#abort.signal.aborted) return;
      this.#result(
        action === "send"
          ? "Send not confirmed. Check T3 before retrying."
          : action === "replace"
            ? "Replacement not confirmed. Check the queue in T3."
            : "Steer not confirmed. It may have started. Check T3.",
      );
    }
  }
  #result(body: string) {
    this.#phase = "result";
    this.#show({ title: "Voice message   Tap: return", body });
  }
}
