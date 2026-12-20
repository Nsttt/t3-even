import {
  AudioInputSource,
  CreateStartUpPageContainer,
  ListContainerProperty,
  ListItemContainerProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import type { Answers, InboxSnapshot, ProjectEntry, ThreadEntry, ThreadView } from "@t3-even/shared/model";
import { navigate, type Effect, type Input } from "./navigation.ts";
import { dashboardUrl, pair, pairingCode, savedPairing } from "./pairing.ts";
import { buildPage, diffPage, type AppState, type Page } from "./screens.ts";

declare const __STORE_BUILD__: boolean;
declare const __BRIDGE_ORIGIN__: string;
declare const __BINDING_KEY__: string;

const KEY_STORAGE = "t3even.key";
const SCROLL_COOLDOWN_MS = 300;
const SYS_DEDUPE_MS = 600;
// 16 kHz signed 16-bit mono, as the bridge expects. Stop at the bridge's limit rather than fail there.
const AUDIO_BYTES_PER_SECOND = 32_000;
const MAX_AUDIO_BYTES = 60 * AUDIO_BYTES_PER_SECOND;
const MIN_AUDIO_BYTES = AUDIO_BYTES_PER_SECOND / 2;

let state: AppState = {
  snapshot: { entries: [], error: "connecting" },
  screen: { kind: "inbox" },
  view: null,
  notice: null,
};
let glasses: EvenAppBridge | null = null;
let shown: Page | null = null;
let startupSpent = false;
let rendering = false;
let renderAgain = false;
let lastScroll = 0;
let lastSys = { type: -1, at: 0 };
let key = "";
let apiOrigin = "";
let stream: EventSource | undefined;
let refreshTimer: number | undefined;
let refreshing = false;
// Frames from the glasses microphone while the listening screen is open.
let recording: Uint8Array[] | null = null;
let recordedBytes = 0;

const statusEl = document.querySelector<HTMLElement>("#status")!;
const previewEl = document.querySelector<HTMLElement>("#preview")!;

function setState(next: AppState): void {
  state = next;
  void render();
}

// Renders are serialized; a change that lands mid-render is drawn right after.
async function render(): Promise<void> {
  if (rendering) {
    renderAgain = true;
    return;
  }
  rendering = true;
  try {
    do {
      renderAgain = false;
      const page = buildPage(state);
      previewEl.hidden = false;
      previewEl.textContent = previewText(page);
      if (glasses) await draw(glasses, page);
    } while (renderAgain);
  } finally {
    rendering = false;
  }
}

async function draw(bridge: EvenAppBridge, page: Page): Promise<void> {
  const change = diffPage(shown, page);
  if (change.kind === "none") return;
  if (change.kind === "update") {
    for (const text of change.texts) {
      await bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: text.id, containerName: text.name, content: text.content }),
      );
    }
    shown = page;
    return;
  }
  const containers = toContainers(page);
  if (!startupSpent) {
    // createStartUpPageContainer works once per session, even when it fails.
    startupSpent = true;
    const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(containers));
    if (result === StartUpPageCreateResult.success) {
      shown = page;
      return;
    }
  }
  if (await bridge.rebuildPageContainer(new RebuildPageContainer(containers))) shown = page;
}

function toContainers(page: Page) {
  const textObject = page.texts.map(
    (text) =>
      new TextContainerProperty({
        xPosition: 0,
        yPosition: text.y,
        width: 576,
        height: text.height,
        paddingLength: 4,
        containerID: text.id,
        containerName: text.name,
        content: text.content,
        isEventCapture: text.capture && !page.list ? 1 : 0,
      }),
  );
  const listObject = page.list
    ? [
        new ListContainerProperty({
          xPosition: 0,
          yPosition: page.list.y,
          width: 576,
          height: page.list.height,
          paddingLength: 4,
          containerID: page.list.id,
          containerName: page.list.name,
          isEventCapture: 1,
          itemContainer: new ListItemContainerProperty({
            itemCount: page.list.items.length,
            itemWidth: 0,
            isItemSelectBorderEn: 1,
            itemName: [...page.list.items],
          }),
        }),
      ]
    : [];
  return { containerTotalNum: textObject.length + listObject.length, textObject, listObject };
}

function previewText(page: Page): string {
  const [header, ...texts] = page.texts;
  const list = page.list?.items.map((item) => `  ${item}`).join("\n") ?? "";
  return [header?.content, "─".repeat(40), ...texts.map((text) => text.content), list].filter(Boolean).join("\n");
}

function toInput(event: EvenHubEvent): Input | null {
  const source = event.listEvent ?? event.textEvent ?? event.sysEvent;
  if (!source) return null;
  // The SDK turns CLICK_EVENT (0) into undefined.
  const type = source.eventType ?? OsEventTypeList.CLICK_EVENT;
  if (event.sysEvent && !event.listEvent && !event.textEvent) {
    const now = Date.now();
    if (type === lastSys.type && now - lastSys.at < SYS_DEDUPE_MS) return null;
    lastSys = { type, at: now };
  }
  switch (type) {
    case OsEventTypeList.CLICK_EVENT:
      return { type: "click", listIndex: listIndex(event) };
    case OsEventTypeList.DOUBLE_CLICK_EVENT:
      return { type: "double" };
    case OsEventTypeList.SCROLL_BOTTOM_EVENT:
    case OsEventTypeList.SCROLL_TOP_EVENT: {
      const now = Date.now();
      if (now - lastScroll < SCROLL_COOLDOWN_MS) return null;
      lastScroll = now;
      return { type: type === OsEventTypeList.SCROLL_BOTTOM_EVENT ? "next" : "prev" };
    }
    case OsEventTypeList.FOREGROUND_ENTER_EVENT:
      // Also fires when the host's exit dialogue clears the page, so always redraw.
      shown = null;
      reconnect();
      void render();
      return null;
    default:
      return null;
  }
}

// Hardware sometimes omits the index for the first item, so fall back to the label.
function listIndex(event: EvenHubEvent): number | undefined {
  const list = event.listEvent;
  if (!list) return undefined;
  if (list.currentSelectItemIndex !== undefined) return list.currentSelectItemIndex;
  const byName = list.currentSelectItemName ? (shown?.list?.items ?? []).indexOf(list.currentSelectItemName) : -1;
  return Math.max(0, byName);
}

function onInput(input: Input): void {
  const { state: next, effect } = navigate(state, input);
  setState(next);
  if (effect) void run(effect);
}

async function run(effect: Effect): Promise<void> {
  switch (effect.kind) {
    case "exit":
      await stopMicrophone();
      await glasses?.shutDownPageContainer(1);
      return;
    case "open":
      return openThread(effect.threadId);
    case "answer":
      return answer(effect.threadId, effect.requestId, effect.answers);
    case "projects":
      return loadProjects();
    case "threads":
      return loadThreads(effect.projectId);
    case "listen":
      return startListening();
    case "stopListening":
      await stopMicrophone();
      return;
    case "transcribe":
      return transcribe();
    case "prompt":
      return send(`/api/threads/${encodeURIComponent(effect.threadId)}/prompt`, effect.message, "prompt failed");
    case "launch":
      return send(`/api/projects/${encodeURIComponent(effect.projectId)}/threads`, effect.message, "launch failed");
  }
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(apiOrigin + path, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(15_000),
    ...init,
    headers: { "content-type": "application/json", ...init.headers, authorization: `Bearer ${key}` },
  });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

async function openThread(threadId: string): Promise<void> {
  try {
    const view = await api<ThreadView>(`/api/threads/${encodeURIComponent(threadId)}`);
    const { screen } = state;
    if ((screen.kind === "thread" || screen.kind === "question") && screen.threadId === threadId) {
      setState({ ...state, view });
    }
  } catch {
    setState({ ...state, screen: { kind: "inbox" }, notice: "could not open thread" });
  }
}

async function answer(threadId: string, requestId: string, answers: Answers): Promise<void> {
  try {
    await api(`/api/threads/${encodeURIComponent(threadId)}/answer`, {
      method: "POST",
      body: JSON.stringify({ requestId, answers }),
    });
  } catch {
    setState({ ...state, notice: "answer failed" });
  }
}

async function loadProjects(): Promise<void> {
  try {
    const { projects } = await api<{ projects: ProjectEntry[] }>("/api/projects");
    if (state.screen.kind === "projects") setState({ ...state, projects });
  } catch {
    if (state.screen.kind === "projects")
      setState({ ...state, screen: { kind: "inbox" }, notice: "projects unavailable" });
  }
}

async function loadThreads(projectId: string): Promise<void> {
  try {
    const { entries } = await api<{ entries: ThreadEntry[] }>(`/api/projects/${encodeURIComponent(projectId)}/threads`);
    if (state.screen.kind === "project" && state.screen.projectId === projectId) {
      setState({ ...state, browse: { projectId, entries } });
    }
  } catch {
    if (state.screen.kind === "project")
      setState({ ...state, screen: { kind: "projects" }, notice: "threads unavailable" });
  }
}

function voiceFailed(message: string): void {
  const { screen } = state;
  if (screen.kind === "voice") setState({ ...state, screen: { ...screen, phase: "failed", message } });
}

async function startListening(): Promise<void> {
  const screen = state.screen;
  if (!glasses) return voiceFailed("Voice prompts need the glasses.");
  recording = [];
  recordedBytes = 0;
  // The glasses microphone only opens once a startup page exists, which render() guarantees.
  const opened = await glasses.audioControl(true, AudioInputSource.Glasses).catch(() => false);
  if (!opened && state.screen === screen) {
    recording = null;
    voiceFailed("The microphone did not open. Check the microphone permission.");
  }
}

async function stopMicrophone(): Promise<Uint8Array[] | null> {
  const chunks = recording;
  recording = null;
  if (chunks) await glasses?.audioControl(false).catch(() => false);
  return chunks;
}

function onAudio(pcm: Uint8Array): void {
  if (!recording || state.screen.kind !== "voice" || state.screen.phase !== "listening") return;
  recording.push(pcm);
  recordedBytes += pcm.length;
  if (recordedBytes >= MAX_AUDIO_BYTES) onInput({ type: "click" });
}

async function transcribe(): Promise<void> {
  const screen = state.screen;
  const chunks = await stopMicrophone();
  if (screen.kind !== "voice") return;
  const total = chunks?.reduce((sum, chunk) => sum + chunk.length, 0) ?? 0;
  if (!chunks || total < MIN_AUDIO_BYTES) return voiceFailed("That was too short.");
  const audio = new Uint8Array(Math.min(total, MAX_AUDIO_BYTES));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, audio.length - offset);
    audio.set(part, offset);
    offset += part.length;
  }
  try {
    const { text } = await api<{ text: string }>("/api/transcribe", {
      method: "POST",
      body: audio,
      headers: { "content-type": "application/octet-stream" },
      signal: AbortSignal.timeout(45_000),
    });
    // A double tap while waiting means the user moved on.
    if (state.screen !== screen) return;
    if (!text.trim()) return voiceFailed("I did not catch any words.");
    setState({ ...state, screen: { kind: "confirm", target: screen.target, back: screen.back, text: text.trim() } });
  } catch {
    if (state.screen === screen) voiceFailed("Transcription failed. Check the bridge's speech-to-text setup.");
  }
}

async function send(path: string, message: string, failure: string): Promise<void> {
  try {
    await api(path, { method: "POST", body: JSON.stringify({ message }) });
  } catch {
    setState({ ...state, notice: failure });
  }
}

function onSnapshot(snapshot: InboxSnapshot): void {
  const { screen, view } = state;
  setState({ ...state, snapshot });
  if (screen.kind === "thread" && view) {
    const entry = snapshot.entries.find((candidate) => candidate.threadId === screen.threadId);
    if (entry && entry.updatedAt !== view.entry.updatedAt) void openThread(screen.threadId);
  }
}

function connectStream(): void {
  stream?.close();
  stream = new EventSource(`/api/events?k=${encodeURIComponent(key)}`);
  stream.addEventListener("inbox", (message) => {
    statusEl.textContent = "Connected to t3-even.";
    onSnapshot(JSON.parse((message as MessageEvent<string>).data) as InboxSnapshot);
  });
  stream.addEventListener("error", () => {
    statusEl.textContent = "Reconnecting to t3-even...";
    setState({ ...state, snapshot: { ...state.snapshot, error: "offline" } });
  });
}

// EventSource cannot send an Authorization header. Keep the existing same-origin
// QR stream, but never put the paired key in a proxy URL.
async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  const activeKey = key;
  window.clearTimeout(refreshTimer);
  try {
    const snapshot = await api<InboxSnapshot>("/api/inbox");
    if (activeKey !== key) return;
    onSnapshot(snapshot);
    statusEl.textContent = "Connected to t3-even.";
  } catch {
    if (activeKey !== key) return;
    statusEl.textContent = "Check your bridge connection and pairing. Retrying...";
    setState({ ...state, snapshot: { ...state.snapshot, error: "offline" } });
  } finally {
    refreshing = false;
    refreshTimer = window.setTimeout(refresh, activeKey === key ? 5000 : 0);
  }
}

function reconnect(): void {
  if (!key) return;
  if (apiOrigin) void refresh();
  else connectStream();
}

function settings(bridge: EvenAppBridge): void {
  const form = document.querySelector<HTMLFormElement>("#pairing")!;
  const input = document.querySelector<HTMLInputElement>("#key")!;
  const endpoint = document.querySelector<HTMLInputElement>("#endpoint")!;
  const note = document.querySelector<HTMLElement>("#endpoint-note")!;
  const button = form.querySelector("button")!;
  const result = document.querySelector<HTMLElement>("#result")!;
  endpoint.value = apiOrigin;
  const explainUrl = () => {
    try {
      note.textContent =
        dashboardUrl(endpoint.value) === __BRIDGE_ORIGIN__
          ? "Use the HTTPS address of your bridge."
          : `This changes the interactive inbox only. The widget stays on ${__BRIDGE_ORIGIN__}.`;
    } catch {
      note.textContent = "Enter an HTTPS URL without credentials, a query or a fragment.";
    }
  };
  explainUrl();
  endpoint.oninput = explainUrl;
  input.oninput = () => {
    const cursor = input.selectionStart ?? input.value.length;
    const position = pairingCode(input.value.slice(0, cursor)).length;
    input.value = pairingCode(input.value);
    input.setSelectionRange(position, position);
  };
  form.hidden = false;
  form.onsubmit = async (event) => {
    event.preventDefault();
    try {
      endpoint.value = dashboardUrl(endpoint.value);
    } catch {
      explainUrl();
      endpoint.focus();
      return;
    }
    input.disabled = endpoint.disabled = true;
    button.disabled = true;
    result.textContent = "Connecting...";
    try {
      const session = await pair(bridge, endpoint.value, __BINDING_KEY__, input.value, __BRIDGE_ORIGIN__);
      apiOrigin = session.endpoint;
      key = session.key;
      input.value = "";
      setState({ snapshot: { entries: [], error: "connecting" }, screen: { kind: "inbox" }, view: null, notice: null });
      result.textContent =
        apiOrigin === __BRIDGE_ORIGIN__
          ? "Saved. Close settings to refresh the Dashboard." + (__STORE_BUILD__ ? "" : " Exit the plugin for alerts.")
          : "Inbox paired. The widget still uses the original URL.";
      reconnect();
    } catch {
      result.textContent = "Could not pair. Check the URL, pairing code and network permission in Even Hub.";
    } finally {
      button.disabled = false;
      input.disabled = endpoint.disabled = false;
    }
  };
}

async function resolveKey(bridge: EvenAppBridge | null): Promise<string> {
  const fromUrl = new URLSearchParams(location.search).get("k");
  if (fromUrl) {
    await bridge?.setLocalStorage(KEY_STORAGE, fromUrl).catch(() => false);
    return fromUrl;
  }
  if (bridge && __BRIDGE_ORIGIN__) {
    const session = await savedPairing(bridge, __BINDING_KEY__, __BRIDGE_ORIGIN__).catch(() => null);
    apiOrigin = session?.endpoint ?? __BRIDGE_ORIGIN__;
    settings(bridge);
    return session?.key ?? "";
  }
  return (await bridge?.getLocalStorage(KEY_STORAGE).catch(() => "")) ?? "";
}

async function main(): Promise<void> {
  const bridge = await Promise.race([
    waitForEvenAppBridge(),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
  ]);
  if (bridge) {
    glasses = bridge;
    bridge.onEvenHubEvent((event) => {
      if (event.audioEvent) return onAudio(event.audioEvent.audioPcm);
      const input = toInput(event);
      if (input) onInput(input);
    });
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) reconnect();
  });
  window.addEventListener("online", reconnect);
  key = await resolveKey(bridge);
  if (!key) {
    statusEl.textContent = apiOrigin ? "Pair your bridge to start." : "Scan the QR code that t3-even printed.";
    return;
  }
  reconnect();
  await render();
}

void main();
