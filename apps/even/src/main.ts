import {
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
import type { Answers, InboxSnapshot, ThreadView } from "@t3-even/shared/model";
import { navigate, type Effect, type Input } from "./navigation.ts";
import { dashboardUrl, pair, pairingCode, savedPairing } from "./pairing.ts";
import { buildPage, diffPage, type AppState, type Page } from "./screens.ts";

declare const __STORE_BUILD__: boolean;
declare const __BRIDGE_ORIGIN__: string;
declare const __BINDING_KEY__: string;

const KEY_STORAGE = "t3even.key";
const SCROLL_COOLDOWN_MS = 300;
const SYS_DEDUPE_MS = 600;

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
  if (effect.kind === "exit") {
    await glasses?.shutDownPageContainer(1);
    return;
  }
  if (effect.kind === "open") {
    await openThread(effect.threadId);
    return;
  }
  await answer(effect.threadId, effect.requestId, effect.answers);
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(apiOrigin + path, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(15_000),
    ...init,
    headers: { ...init.headers, authorization: `Bearer ${key}`, "content-type": "application/json" },
  });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

async function openThread(threadId: string): Promise<void> {
  try {
    const view = await api<ThreadView>(`/api/threads/${encodeURIComponent(threadId)}`);
    if (state.screen.kind !== "inbox" && state.screen.threadId === threadId) setState({ ...state, view });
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
