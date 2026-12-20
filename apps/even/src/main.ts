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
import type { Answers, InboxSnapshot, SessionPage, ThreadView } from "@t3-even/shared/model";
import { finishAnswer, launchDestination, navigate, type Effect, type Input } from "./navigation.ts";
import { Display } from "./display.ts";
import { lensFrame } from "./lens.ts";
import { Dictation } from "./voice.ts";
import { dashboardUrl, pair, pairingCode, savedPairing } from "./pairing.ts";
import { buildPage, diffPage, menuRows, textMenuPage, type AppState, type Page } from "./screens.ts";

declare const __STORE_BUILD__: boolean;
declare const __VOICE_ENABLED__: boolean;
declare const __TEXT_MENUS__: boolean;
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
let display: Display | undefined;
let readingLine = 0;
let lastLine = 0;
let readingId = "";
let selectedThread = "";
let illustratedInbox = false;
const ILLUSTRATED = "t3even.illustratedInbox";
const SIMPLE = "t3even.simpleDisplay";

let textMenus = __TEXT_MENUS__;
let menuSelection = 0;
let menuIdentity = "";
let startupSpent = false;
let startupFailure = "";
let rendering = false;
let renderAgain = false;
let lastScroll = 0;
let lastTap = -Infinity;
let lastSys = { type: -1, at: 0 };
let key = "";
let apiOrigin = "";
let stream: EventSource | undefined;
let refreshTimer: number | undefined;
let refreshing = false;
let firstInbox = true;
let launchSource: "appMenu" | "glassesMenu" | undefined;
let inputCount = 0;
let dictation: Dictation | undefined;
let pendingTap: ReturnType<typeof setTimeout> | undefined;

function clearTap() {
  clearTimeout(pendingTap);
  pendingTap = undefined;
}

function leaveGlasses() {
  clearTap();
  dictation?.cancel();
}

function gesture(event: EvenHubEvent) {
  if (event.audioEvent) {
    dictation?.audio(event.audioEvent);
    return;
  }
  const type = event.sysEvent?.eventType;
  if (
    type !== undefined &&
    (type === OsEventTypeList.FOREGROUND_EXIT_EVENT ||
      type === OsEventTypeList.ABNORMAL_EXIT_EVENT ||
      type === OsEventTypeList.SYSTEM_EXIT_EVENT)
  ) {
    leaveGlasses();
    return;
  }
  const input = toInput(event);
  if (!input) return;
  // Some firmware emits CLICK before DOUBLE_CLICK. Never confirm a draft
  // until the double tap window closes, and only on the very same page.
  if (
    input.type === "click" &&
    state.screen.kind === "thread" &&
    (dictation || (state.snapshot.canVoice && state.view && !state.view.question))
  ) {
    if (pendingTap) return;
    const screen = state.screen,
      voice = state.voice,
      question = state.view?.question;
    pendingTap = setTimeout(() => {
      clearTap();
      if (shown && screen === state.screen && voice === state.voice && question === state.view?.question)
        onInput(input);
    }, 450);
    return;
  }
  clearTap();
  onInput(input);
}

const statusEl = document.querySelector<HTMLElement>("#status")!;
const glassesStatus = document.querySelector<HTMLElement>("#glasses-status")!;
const redraw = document.querySelector<HTMLButtonElement>("#redraw")!;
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
      const original = buildPage(state);
      if (textMenus) {
        const identity = JSON.stringify([original.list?.name, original.list?.items, original.texts[1]?.content]);
        if (identity !== menuIdentity) {
          const selected =
            display && state.screen.kind === "inbox" && selectedThread
              ? menuRows(state).findIndex((row) => row.kind === "open" && row.threadId === selectedThread)
              : -1;
          menuSelection = Math.max(0, selected);
        }
        menuIdentity = identity;
      }
      const page = textMenus ? textMenuPage(original, menuSelection) : original;
      previewEl.hidden = false;
      previewEl.textContent = previewText(page);
      if (glasses) {
        const previous = shown;
        if (display) {
          try {
            const id = state.screen.kind === "thread" ? state.screen.threadId : "";
            if (id !== readingId) {
              lastLine = 0;
              readingId = id;
              readingLine = 0;
            }
            // Keep the current image while the thread is loading. Avoid a full
            // clear followed by a second four-tile transfer on each open.
            if (shown && state.screen.kind === "thread" && !state.view) continue;
            const requested = readingLine;
            const active = state.screen;
            const frame = lensFrame(state, page, menuSelection, requested, illustratedInbox);
            if (active.kind === "thread" && state.view && !state.voice) {
              previewEl.textContent =
                state.view.entry.title + "\n\n" + (frame.body.trim() || state.view.reply || state.view.prompt || "");
            }
            const startup = !startupSpent;
            startupSpent = true;
            await display.draw(glasses, frame, startup, !shown);
            if (!state.voice && state.screen === active && active.kind === "thread") {
              lastLine = frame.last;
              if (requested === readingLine) readingLine = frame.line;
            }
            shown = page;
            glassesStatus.textContent = "G2: focus layout accepted.";
            continue;
          } catch {
            display = undefined;
            shown = null;
            startupFailure = "Graphics unavailable. ";
          }
        }
        try {
          await draw(glasses, page);
        } catch {
          shown = null;
          glassesStatus.textContent = "G2: display request failed. Try Refresh glasses display.";
        }
        if (!shown && page.list && !textMenus) {
          // A rejected rebuild leaves the previous page on the glasses.
          // Reuse its text containers and avoid further native lists this run.
          textMenus = true;
          shown = previous;
          renderAgain = true;
        } else if (shown && textMenus && original.list) {
          glassesStatus.textContent = "G2: text menu accepted. Swipe to select, tap to open.";
        }
      }
    } while (renderAgain);
  } finally {
    rendering = false;
  }
}

async function draw(bridge: EvenAppBridge, page: Page): Promise<void> {
  const change = diffPage(shown, page);
  if (change.kind === "none") return;
  glassesStatus.textContent = "G2: sending page...";
  if (change.kind === "update") {
    for (const text of change.texts) {
      const updated = await bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: text.id, containerName: text.name, content: text.content }),
      );
      if (!updated) {
        shown = null;
        break;
      }
    }
    if (shown) {
      shown = page;
      glassesStatus.textContent = "G2: update accepted.";
      return;
    }
  }
  const containers = toContainers(page);
  if (!startupSpent) {
    // createStartUpPageContainer works once per session, even when it fails.
    startupSpent = true;
    try {
      const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(containers));
      if (result === StartUpPageCreateResult.success) {
        shown = page;
        glassesStatus.textContent = "G2: startup accepted.";
        return;
      }
      startupFailure = `Startup code ${result}. `;
    } catch {
      startupFailure = "Startup failed. ";
    }
  }
  shown = null;
  if (await bridge.rebuildPageContainer(new RebuildPageContainer(containers))) {
    shown = page;
    startupFailure = "";
    glassesStatus.textContent = "G2: page accepted.";
  } else {
    glassesStatus.textContent = `G2: ${startupFailure}Page rejected. Try Refresh glasses display.`;
  }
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
  const type = source.eventType ?? event.sysEvent?.eventType ?? OsEventTypeList.CLICK_EVENT;
  if (type === OsEventTypeList.CLICK_EVENT || type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    // A list or text gesture can be followed by a system event for the same tap.
    // Never apply the second event to the page we just opened.
    const now = performance.now();
    const cancelTap = type === OsEventTypeList.DOUBLE_CLICK_EVENT && !!pendingTap;
    if (!cancelTap && (rendering || !shown || now - lastTap < 350)) return null;
    if (
      event.listEvent &&
      (!shown?.list || (event.listEvent.containerName && event.listEvent.containerName !== shown.list.name))
    )
      return null;
    if (event.textEvent && !event.listEvent && shown?.list) return null;
    lastTap = now;
  }
  if (event.sysEvent && !event.listEvent && !event.textEvent) {
    const now = Date.now();
    const scroll = type === OsEventTypeList.SCROLL_BOTTOM_EVENT || type === OsEventTypeList.SCROLL_TOP_EVENT;
    if (!scroll && type === lastSys.type && now - lastSys.at < SYS_DEDUPE_MS) return null;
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
      const reader = display && state.screen.kind === "thread" && !state.voice;
      if (now - lastScroll < (reader ? 120 : SCROLL_COOLDOWN_MS)) return null;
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
  inputCount++;
  if (dictation) {
    dictation.input(input);
    return;
  }
  if (display && state.screen.kind === "thread" && (input.type === "next" || input.type === "prev")) {
    const line = Math.min(lastLine, Math.max(0, readingLine + (input.type === "next" ? 1 : -1)));
    if (line !== readingLine) {
      readingLine = line;
      void render();
    }
    return;
  }
  if (textMenus) {
    const list = buildPage(state).list;
    if (list) {
      if (!shown || (rendering && !display)) return;
      if (input.type === "prev" || input.type === "next") {
        menuSelection = Math.max(0, Math.min(list.items.length - 1, menuSelection + (input.type === "next" ? 1 : -1)));
        if (display && state.screen.kind === "inbox") {
          const row = menuRows(state)[menuSelection];
          selectedThread = row?.kind === "open" ? row.threadId : "";
        }
        void render();
        return;
      }
      if (input.type === "click") input = { type: "click", listIndex: menuSelection };
    }
  }
  const { state: next, effect } = navigate(state, input);
  setState(next);
  if (effect) void run(effect);
}

async function run(effect: Effect): Promise<void> {
  if (effect.kind === "record") {
    if (!glasses || state.screen.kind !== "thread" || dictation) return;
    ++latestRead;
    const { threadId } = state.screen;
    const path = "/api/" + (state.history ? "sessions" : "threads") + "/" + encodeURIComponent(threadId);
    const session = new Dictation(glasses, api, path, (voice) => {
      if (dictation !== session) return;
      clearTap();
      if (!voice) dictation = undefined;
      setState({ ...state, voice });
      if (!voice && key) void openThread(threadId);
    });
    dictation = session;
    await session.start();
    return;
  }
  if (effect.kind === "exit") {
    await glasses?.shutDownPageContainer(1);
    return;
  }
  if (effect.kind === "browse") {
    const activeKey = key;
    try {
      const page = await api<SessionPage>(`/api/sessions?cursor=${effect.cursor}`);
      if (activeKey === key && state.browsing)
        setState({ ...state, browsing: false, history: { ...page, cursor: effect.cursor, previous: effect.previous } });
    } catch {
      if (activeKey === key && state.browsing)
        setState({ ...state, browsing: false, notice: "Could not load sessions" });
    }
    return;
  }
  if (effect.kind === "open") {
    await openThread(effect.threadId, effect.answerOnOpen);
    return;
  }
  await answer(effect.threadId, effect.requestId, effect.answers);
}

class ApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Bridge HTTP ${status}`);
    this.status = status;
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
  if (!response.ok) throw new ApiError(response.status);
  return (await response.json()) as T;
}

let latestRead = 0;
async function openThread(threadId: string, answerOnOpen?: true | string): Promise<void> {
  const read = ++latestRead;
  const activeKey = key;
  const route = state.history ? "sessions" : "threads";
  const current = () =>
    read === latestRead && key === activeKey && state.screen.kind === "thread" && state.screen.threadId === threadId;
  for (let attempt = 0; attempt < 2 && current(); attempt++) {
    try {
      const view = await api<ThreadView>(`/api/${route}/${encodeURIComponent(threadId)}`);
      if (!current()) return;
      if (typeof answerOnOpen === "string" && view.question?.requestId !== answerOnOpen) {
        // Another device may have resolved or replaced it during the read.
        setState({ ...state, screen: { kind: "inbox" }, view: null });
        return;
      }
      if (answerOnOpen && view.question?.questions.length) {
        // The gesture used to launch the plugin must never pick an option.
        lastTap = performance.now();
        setState({ ...state, view, screen: { kind: "question", threadId, index: 0, answers: {} } });
      } else setState({ ...state, view });
      return;
    } catch (error) {
      if (!current()) return;
      // A transition in T3 can briefly invalidate a read. Never replay an answer.
      if (attempt === 0 && (!(error instanceof ApiError) || error.status >= 500 || error.status === 404)) {
        await new Promise<void>((resolve) => setTimeout(resolve, 400));
        continue;
      }
      if (!state.view) setState({ ...state, screen: { kind: "inbox" }, notice: "Could not open thread" });
      return;
    }
  }
}

async function answer(threadId: string, requestId: string, answers: Answers): Promise<void> {
  try {
    await api(`/api/threads/${encodeURIComponent(threadId)}/answer`, {
      method: "POST",
      body: JSON.stringify({ requestId, answers }),
    });
    setState(finishAnswer(state, threadId, requestId, 200));
  } catch (error) {
    setState(finishAnswer(state, threadId, requestId, error instanceof ApiError ? error.status : 0));
  }
}

// Consult the notification once per launch. Never switch screens during normal inbox polling.
async function followAlert(snapshot: InboxSnapshot): Promise<void> {
  const destination = launchDestination(snapshot);
  const bridge = glasses;
  if (!bridge || !destination || !snapshot.launch || !apiOrigin || launchSource === "appMenu") return;
  const storageKey = __BINDING_KEY__ + ".lastAlert";
  const activeKey = key;
  const untouched = () =>
    inputCount === 0 &&
    key === activeKey &&
    state.screen.kind === "inbox" &&
    !state.history &&
    !state.browsing &&
    state.snapshot === snapshot &&
    launchSource !== "appMenu";
  // Android may report the launch source after the first fast network response.
  if (!launchSource) await new Promise<void>((resolve) => setTimeout(resolve, 300));
  if (!untouched()) return;
  try {
    if ((await bridge.getLocalStorage(storageKey)) === snapshot.launch.id || !untouched()) return;
    if (!(await bridge.setLocalStorage(storageKey, snapshot.launch.id)) || !untouched()) return;
  } catch {
    return;
  }
  if (destination.kind === "questions") {
    setState({ ...state, questionsOnly: true, notice: null });
    return;
  }
  const { threadId, requestId } = destination;
  setState({ ...state, screen: { kind: "thread", threadId, page: 0 }, view: null, notice: null });
  await openThread(threadId, requestId);
}

function onSnapshot(snapshot: InboxSnapshot): void {
  if (!__VOICE_ENABLED__ && snapshot.canVoice) snapshot = { ...snapshot, canVoice: false };
  const { screen, view } = state;
  setState({
    ...state,
    snapshot,
    questionsOnly: state.questionsOnly && snapshot.entries.some((e) => e.attention === "question"),
  });
  if (firstInbox) {
    firstInbox = false;
    void followAlert(snapshot);
  }
  if (!dictation && !state.history && screen.kind === "thread" && view) {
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
      leaveGlasses();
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

// The SDK can resolve before Android WebView has installed its native handler.
// Listen for the platform event and also handle hosts that inject it silently.
async function waitForNativeHandler(): Promise<void> {
  const host = window as Window & { flutter_inappwebview?: { callHandler?: unknown } };
  const available = () => typeof host.flutter_inappwebview?.callHandler === "function";
  if (available()) return;
  const event = "flutterInAppWebViewPlatformReady";
  await new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    let checks = 0;
    const check = () => {
      clearTimeout(timer);
      if (available()) {
        window.removeEventListener(event, check);
        resolve();
        return;
      }
      if (++checks === 30) glassesStatus.textContent = "G2: waiting for Android. Reopen T3 Code if this persists.";
      timer = setTimeout(check, checks < 30 ? 100 : 1000);
    };
    window.addEventListener(event, check);
    check();
  });
}

async function main(): Promise<void> {
  // Only a browser preview can run without the SDK. A cold glasses launch
  // can deliver the bridge after the preview timeout.
  const ready = waitForEvenAppBridge();
  const bridge = __BRIDGE_ORIGIN__
    ? await ready
    : await Promise.race([ready, new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000))]);
  if (bridge) {
    bridge.onLaunchSource?.((source) => {
      launchSource = source;
    });
    if (__BRIDGE_ORIGIN__) await waitForNativeHandler();
    glasses = bridge;
    if (textMenus && typeof bridge.updateImageRawData === "function" && typeof document.createElement === "function") {
      const simple = document.querySelector<HTMLButtonElement>("#simple");
      let plain = false;
      try {
        plain = localStorage.getItem(SIMPLE) === "1";
        illustratedInbox = localStorage.getItem(ILLUSTRATED) === "1";
      } catch {}
      if (!plain) display = new Display();
      const listStyle = document.querySelector<HTMLButtonElement>("#list-style");
      if (!plain && listStyle) {
        const describeStyle = () => {
          listStyle.textContent = illustratedInbox ? "Use fast list" : "Use illustrated list";
        };
        listStyle.hidden = false;
        describeStyle();
        listStyle.onclick = () => {
          illustratedInbox = !illustratedInbox;
          try {
            localStorage.setItem(ILLUSTRATED, illustratedInbox ? "1" : "0");
          } catch {}
          describeStyle();
          if (state.screen.kind === "inbox") void render();
        };
      }
      if (simple) {
        simple.hidden = false;
        simple.textContent = plain ? "Use focus layout on next launch" : "Use simple text on next launch";
        simple.onclick = () => {
          try {
            localStorage.setItem(SIMPLE, plain ? "0" : "1");
            simple.textContent = "Saved. Close and reopen T3 Code on G2.";
            simple.disabled = true;
          } catch {
            simple.textContent = "Could not save layout preference.";
          }
        };
      }
    }
    redraw.hidden = false;
    redraw.onclick = () => {
      shown = null;
      void render();
    };
    bridge.onEvenHubEvent(gesture);
    bridge.onDeviceStatusChanged?.((status) => {
      if (status.isDisconnected()) leaveGlasses();
    });
    window.addEventListener("pagehide", leaveGlasses);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) reconnect();
    else leaveGlasses();
  });
  window.addEventListener("online", reconnect);
  // Register a small text page before storage or HTTP. The host needs a
  // startup page even if this installation still needs pairing.
  if (bridge && __BRIDGE_ORIGIN__) void render();
  key = await resolveKey(bridge);
  if (!key) {
    statusEl.textContent = apiOrigin ? "Pair your bridge to start." : "Scan the QR code that t3-even printed.";
    if (bridge && apiOrigin) setState({ ...state, needsPairing: true });
    return;
  }
  reconnect();
  if (!apiOrigin) await render();
}

void main();
