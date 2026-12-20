import { afterEach, expect, it, vi } from "vitest";
import type { EvenHubEvent } from "@evenrealities/even_hub_sdk";

declare const __TEXT_MENUS__: boolean;

const glasses = vi.hoisted(() => ({
  onEvenHubEvent: vi.fn(),
  audioControl: vi.fn(async (_open: boolean, _source?: string) => true),
  createStartUpPageContainer: vi.fn(async () => 0),
  rebuildPageContainer: vi.fn(async () => true),
  textContainerUpgrade: vi.fn(async () => true),
  shutDownPageContainer: vi.fn(),
  getLocalStorage: vi.fn(async () => JSON.stringify({ endpoint: "https://bridge.test", key: "test-key" })),
}));
vi.mock("@evenrealities/even_hub_sdk", () => {
  class Container {
    constructor(props: object) {
      Object.assign(this, props);
    }
  }
  return {
    waitForEvenAppBridge: async () => glasses,
    AudioInputSource: { Glasses: "glasses", Phone: "phone" },
    OsEventTypeList: {
      CLICK_EVENT: 0,
      SCROLL_TOP_EVENT: 1,
      SCROLL_BOTTOM_EVENT: 2,
      DOUBLE_CLICK_EVENT: 3,
      FOREGROUND_ENTER_EVENT: 4,
      FOREGROUND_EXIT_EVENT: 5,
    },
    StartUpPageCreateResult: { success: 0 },
    CreateStartUpPageContainer: Container,
    RebuildPageContainer: Container,
    TextContainerProperty: Container,
    ListContainerProperty: Container,
    ListItemContainerProperty: Container,
    TextContainerUpgrade: Container,
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("renders the initial list and ignores a duplicated back gesture instead of opening the first thread or exiting", async () => {
  const fields = new Map<string, { textContent: string; querySelector: typeof field }>();
  function field(id: string): { textContent: string; querySelector: typeof field } {
    if (!fields.has(id)) fields.set(id, { textContent: "", querySelector: field });
    return fields.get(id)!;
  }
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01"));
  vi.stubGlobal("document", { querySelector: field, addEventListener: vi.fn() });
  vi.stubGlobal("window", {
    flutter_inappwebview: { callHandler: vi.fn() },
    addEventListener: vi.fn(),
    clearTimeout,
    setTimeout,
  });
  vi.stubGlobal("location", { search: "" });
  const entry = { threadId: "abc", attention: "done", title: "Reading", projectTitle: "P", updatedAt: "2026-11-02" };
  const request = vi.fn(async (path: string) =>
    Response.json(
      path.endsWith("/inbox")
        ? { entries: [entry], error: null, canBrowse: true }
        : path.includes("?cursor=")
          ? { entries: [entry], nextCursor: null }
          : { entry, prompt: "Hi", reply: "sample ".repeat(120), question: null },
    ),
  );
  vi.stubGlobal("fetch", request);
  await import("./main.ts");
  await vi.advanceTimersByTimeAsync(5);
  expect(glasses.createStartUpPageContainer).toHaveBeenCalledTimes(1);
  if (__TEXT_MENUS__) {
    expect(glasses.rebuildPageContainer).not.toHaveBeenCalled();
    expect(field("#preview").textContent).toContain("> ● Reading");
  } else
    expect(glasses.rebuildPageContainer).toHaveBeenCalledWith(
      expect.objectContaining({ listObject: [expect.objectContaining({ containerName: "inbox" })] }),
    );
  expect(field("#preview").textContent).toContain("All sessions");
  const send = glasses.onEvenHubEvent.mock.calls[0]![0] as (e: EvenHubEvent) => void;
  async function input(
    event: {
      listEvent?: { currentSelectItemIndex: number };
      textEvent?: { eventType: number };
      sysEvent?: { eventType: number };
    },
    ms = 450,
  ) {
    await vi.advanceTimersByTimeAsync(ms);
    send(event as EvenHubEvent);
    await vi.advanceTimersByTimeAsync(1);
  }
  async function tapRow(index: number) {
    if (__TEXT_MENUS__) {
      for (let i = 0; i < index; i++) await input({ textEvent: { eventType: 2 } });
      await input({ textEvent: { eventType: 0 } });
    } else await input({ listEvent: { currentSelectItemIndex: index } });
  }
  await tapRow(0);
  expect(field("#preview").textContent).toContain("Tap: list");
  await input({ textEvent: { eventType: 2 } });
  expect(field("#preview").textContent).toContain("2/");
  await input({ textEvent: { eventType: 3 } });
  await input({ sysEvent: { eventType: 3 } }, 10);
  expect(glasses.shutDownPageContainer).not.toHaveBeenCalled();
  expect(field("#preview").textContent).toContain("All sessions >");
  await tapRow(1);
  expect(field("#preview").textContent).toContain("< Inbox");
  await tapRow(1);
  expect(request.mock.calls.at(-1)?.[0]).toBe("https://bridge.test/api/sessions/abc");
  await input({ textEvent: { eventType: 0 } });
  await input({ sysEvent: { eventType: 0 } }, 10);
  expect(field("#preview").textContent).toContain("< Inbox");
  expect(glasses.shutDownPageContainer).not.toHaveBeenCalled();
});

it("keeps the startup text containers usable when G2 rejects every list rebuild", async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  const fields = new Map<string, { textContent: string; querySelector: typeof field }>();
  function field(id: string): { textContent: string; querySelector: typeof field } {
    if (!fields.has(id)) fields.set(id, { textContent: "", querySelector: field });
    return fields.get(id)!;
  }
  vi.stubGlobal("document", { querySelector: field, addEventListener: vi.fn() });
  vi.stubGlobal("window", {
    flutter_inappwebview: { callHandler: vi.fn() },
    addEventListener: vi.fn(),
    clearTimeout,
    setTimeout,
  });
  vi.stubGlobal("location", { search: "" });
  glasses.rebuildPageContainer.mockResolvedValue(false);
  const entry = {
    threadId: "abc",
    attention: "question",
    title: "Reading",
    projectTitle: "P",
    updatedAt: "2026-11-02",
  };
  const question = {
    requestId: "q1",
    questions: [
      {
        id: "drink",
        header: "Drink",
        question: "Which drink?",
        options: [
          { label: "Water", value: "water" },
          { label: "Tea", value: "tea" },
        ],
      },
    ],
  };
  const request = vi.fn(async (path: string, _init: RequestInit) =>
    Response.json(
      path.endsWith("/inbox")
        ? { entries: [entry], error: null, canBrowse: true }
        : path.includes("?cursor=")
          ? { entries: [entry], nextCursor: null }
          : { entry, prompt: "Hi", reply: "sample", question },
    ),
  );
  vi.stubGlobal("fetch", request);
  await import("./main.ts");
  await vi.advanceTimersByTimeAsync(5);
  expect(field("#glasses-status").textContent).toContain("text menu");
  expect(glasses.textContainerUpgrade).toHaveBeenCalledWith(
    expect.objectContaining({ content: expect.stringContaining("Reading") }),
  );
  const send = glasses.onEvenHubEvent.mock.calls[0]![0] as (e: EvenHubEvent) => void;
  async function gesture(eventType: number) {
    await vi.advanceTimersByTimeAsync(650);
    send({ sysEvent: { eventType } } as EvenHubEvent);
    await vi.advanceTimersByTimeAsync(1);
  }
  await gesture(2);
  expect(field("#preview").textContent).toContain("> All sessions");
  await gesture(0);
  expect(field("#preview").textContent).toContain("< Inbox");
  await gesture(2);
  await gesture(0);
  expect(request.mock.calls.at(-1)?.[0]).toContain("/api/sessions/abc");
  await gesture(0);
  expect(field("#preview").textContent).toContain("Which drink?");
  await gesture(2);
  expect(field("#preview").textContent).toContain("> Tea");
  await gesture(0);
  expect(JSON.parse(String(request.mock.calls.at(-1)?.[1].body))).toMatchObject({ answers: { drink: "tea" } });
  expect(glasses.createStartUpPageContainer).toHaveBeenCalledTimes(1);
  expect(field("#preview").textContent).toContain("Answer sent.");
  await vi.advanceTimersByTimeAsync(600); // Let the 5s inbox poll finish first.
  request
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(
      Response.json({ entry: { ...entry, attention: "running" }, prompt: "Hi", reply: "New reply", question: null }),
    );
  await gesture(0);
  expect(field("#preview").textContent).toContain("sample");
  expect(field("#preview").textContent).not.toContain("Tap: answer");
  await vi.advanceTimersByTimeAsync(800);
  expect(field("#preview").textContent).toContain("New reply");
  expect(request.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
  expect(glasses.rebuildPageContainer).toHaveBeenCalledTimes(__TEXT_MENUS__ ? 0 : 1);
});

it("records only G2 audio, cancels a pending tap on double, queues once and steers once", async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  const fields = new Map<string, { textContent: string; querySelector: typeof field }>();
  function field(id: string): { textContent: string; querySelector: typeof field } {
    if (!fields.has(id)) fields.set(id, { textContent: "", querySelector: field });
    return fields.get(id)!;
  }
  vi.stubGlobal("document", { querySelector: field, addEventListener: vi.fn() });
  vi.stubGlobal("window", {
    flutter_inappwebview: { callHandler: vi.fn() },
    addEventListener: vi.fn(),
    setTimeout,
    clearTimeout,
  });
  vi.stubGlobal("location", { search: "" });
  const entry = { threadId: "abc", attention: "running", title: "Chat", updatedAt: "now" };
  const writes: string[] = [];
  let queued = false;
  const request = vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith("/inbox")) return Response.json({ entries: [entry], canVoice: true });
    if (path.includes("/voice/queue?"))
      return Response.json({ queued: queued ? { id: "live", text: "Existing message", nextCursor: null } : null });
    if (init.method !== "POST") return Response.json({ entry, question: null, reply: "Hi" });
    const action = path.split("/").at(-1)!;
    writes.push(action);
    if (action === "transcribe") {
      expect(init.headers).toMatchObject({ "content-type": "application/octet-stream" });
      expect((init.body as Uint8Array).byteLength).toBe(32000);
      return Response.json({ id: "draft", text: "Hello " + "test ".repeat(120), engine: "Whisper" });
    }
    expect(JSON.parse(String(init.body))).toEqual(
      action === "replace" ? { id: "live", draftId: "draft" } : { id: "draft" },
    );
    return Response.json({ delivery: action === "send" ? "queued" : "steered" });
  });
  vi.stubGlobal("fetch", request);
  glasses.rebuildPageContainer.mockResolvedValue(false);
  await import("./main.ts");
  await vi.advanceTimersByTimeAsync(50);
  const emit = glasses.onEvenHubEvent.mock.calls[0]![0] as (e: EvenHubEvent) => void;
  const ui = () => field("#preview").textContent;
  const tap = async (type = 0, wait = 650) => {
    emit({ textEvent: { eventType: type } } as EvenHubEvent);
    await vi.advanceTimersByTimeAsync(wait);
  };
  const preview = async () => {
    await tap();
    expect(ui()).toContain("Recording");
    expect(glasses.audioControl).toHaveBeenLastCalledWith(true, "glasses");
    for (const source of ["phone", "glasses"])
      emit({ audioEvent: { audioPcm: new Uint8Array(32000), source } } as EvenHubEvent);
    await tap();
    expect(glasses.audioControl).toHaveBeenLastCalledWith(false);
    expect(ui()).toContain("Hello");
    expect(ui()).toContain("Tap: send");
  };
  await tap();
  expect(ui()).toContain("Tap: rec");
  await preview();
  await tap(2);
  expect(ui()).toContain("2/2");
  await tap(0, 140);
  emit({ sysEvent: { eventType: 3 } } as EvenHubEvent);
  await vi.advanceTimersByTimeAsync(650);
  expect(ui()).toContain("Tap: rec");
  expect(writes).toEqual(["transcribe", "cancel"]);
  await preview();
  await tap(0, 10);
  emit({ sysEvent: { eventType: 0 } } as EvenHubEvent);
  await vi.advanceTimersByTimeAsync(650);
  expect(ui()).toContain("Tap: steer");
  await tap();
  expect(ui()).toContain("Steered.");
  await tap();
  await tap();
  expect(ui()).toContain("Recording");
  emit({ sysEvent: { eventType: 5 } } as EvenHubEvent);
  await vi.advanceTimersByTimeAsync(650);
  expect(glasses.audioControl).toHaveBeenLastCalledWith(false);
  expect(ui()).toContain("Tap: rec");
  expect(writes).toEqual(["transcribe", "cancel", "transcribe", "send", "steer"]);
  queued = true;
  const audioCalls = glasses.audioControl.mock.calls.length;
  await tap();
  expect(ui()).toContain("Existing message");
  expect(ui()).toContain("> Send now (Steer)");
  await tap(3);
  expect(ui()).toContain("Tap: rec");
  expect(glasses.audioControl.mock.calls).toHaveLength(audioCalls);
  for (const confirm of [false, true]) {
    await tap();
    expect(ui()).toContain("Existing message");
    await tap(2);
    expect(ui()).toContain("> Record replacement");
    await tap();
    expect(ui()).toContain("Recording");
    emit({ audioEvent: { audioPcm: new Uint8Array(32000), source: "glasses" } } as EvenHubEvent);
    await tap();
    expect(ui()).toContain("Tap: replace + steer");
    expect(ui()).toContain("Hello");
    await tap(confirm ? 0 : 3);
    expect(ui()).toContain(confirm ? "Steered." : "Tap: rec");
  }
  expect(writes.slice(5)).toEqual(["transcribe", "cancel", "transcribe", "replace"]);
  await tap();
  await tap(3);
  expect(ui()).toContain("Inbox");
});
