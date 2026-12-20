import { afterEach, expect, it, vi } from "vitest";

declare const __TEXT_MENUS__: boolean;

const bridge = vi.hoisted(() => ({
  onEvenHubEvent: vi.fn(),
  onLaunchSource: vi.fn(),
  setLocalStorage: vi.fn(async (_key: string, _value: string) => true),
  createStartUpPageContainer: vi.fn(async (_page: unknown) => 0),
  rebuildPageContainer: vi.fn(async () => true),
  textContainerUpgrade: vi.fn(async () => true),
  getLocalStorage: vi.fn(async () => ""),
}));
const ready = vi.hoisted(() => vi.fn(async () => bridge));
vi.mock("@evenrealities/even_hub_sdk", async (load) => ({
  ...(await load<typeof import("@evenrealities/even_hub_sdk")>()),
  waitForEvenAppBridge: ready,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

async function launch(host?: EventTarget, request?: typeof fetch) {
  await import("@evenrealities/even_hub_sdk");
  vi.useFakeTimers();
  const fields = new Map<string, { textContent: string; querySelector: typeof field }>();
  function field(id: string): { textContent: string; querySelector: typeof field } {
    if (!fields.has(id)) fields.set(id, { textContent: "", querySelector: field });
    return fields.get(id)!;
  }
  vi.stubGlobal("document", { querySelector: field, addEventListener: vi.fn() });
  vi.stubGlobal(
    "window",
    host ?? { flutter_inappwebview: { callHandler: vi.fn() }, addEventListener: vi.fn(), setTimeout, clearTimeout },
  );
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("fetch", request ?? vi.fn(async () => Response.json({ entries: [], error: null, canBrowse: true })));
  await import("./main.ts");
  await vi.advanceTimersByTimeAsync(5);
  return field;
}

it("creates a glasses page when a new installation has no saved pairing", async () => {
  const field = await launch();
  expect(bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
  expect(field("#preview").textContent).toMatch(/pair/i);
  expect(fetch).not.toHaveBeenCalled();
});

it("creates a page even when the phone has not returned the saved pairing yet", async () => {
  const session = Promise.withResolvers<string>();
  bridge.getLocalStorage.mockReturnValueOnce(session.promise);
  const field = await launch();
  await vi.advanceTimersByTimeAsync(1500);
  expect(bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
  session.resolve(JSON.stringify({ endpoint: "https://bridge.test", key: "test" }));
  await vi.advanceTimersByTimeAsync(1);
  expect(field("#preview").textContent).toContain("All sessions");
  expect(bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
});

it("still attaches to the glasses when the SDK arrives after three seconds", async () => {
  const sdk = Promise.withResolvers<typeof bridge>();
  ready.mockReturnValueOnce(sdk.promise);
  bridge.getLocalStorage.mockResolvedValueOnce(JSON.stringify({ endpoint: "https://bridge.test", key: "test" }));
  const field = await launch();
  await vi.advanceTimersByTimeAsync(4000);
  sdk.resolve(bridge);
  await vi.advanceTimersByTimeAsync(1);
  expect(bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
  expect(field("#preview").textContent).toContain("All sessions");
});

it("starts with text before loading a paired inbox, then displays the list", async () => {
  bridge.getLocalStorage.mockResolvedValueOnce(JSON.stringify({ endpoint: "https://bridge.test", key: "test" }));
  const field = await launch();
  expect(bridge.createStartUpPageContainer).toHaveBeenCalledWith(expect.objectContaining({ listObject: [] }));
  expect(bridge.createStartUpPageContainer.mock.invocationCallOrder[0]).toBeLessThan(
    bridge.getLocalStorage.mock.invocationCallOrder[0]!,
  );
  expect(bridge.rebuildPageContainer).toHaveBeenCalledTimes(__TEXT_MENUS__ ? 0 : 1);
  if (__TEXT_MENUS__) expect(bridge.textContainerUpgrade).toHaveBeenCalledTimes(2);
  expect(field("#preview").textContent).toContain("All sessions");
});

it("reports a rejected glasses page separately from a successful phone request and lets the user retry", async () => {
  bridge.getLocalStorage.mockResolvedValueOnce(JSON.stringify({ endpoint: "https://bridge.test", key: "test" }));
  bridge.createStartUpPageContainer.mockResolvedValueOnce(2);
  bridge.rebuildPageContainer.mockResolvedValue(false);
  const field = await launch();
  expect(field("#status").textContent).toContain("Connected");
  expect(field("#glasses-status").textContent).toContain("2");
  expect(field("#preview").textContent).toContain("All sessions");
  bridge.rebuildPageContainer.mockResolvedValue(true);
  (field("#redraw") as unknown as HTMLButtonElement).onclick!(new Event("click") as PointerEvent);
  await vi.advanceTimersByTimeAsync(1);
  expect(field("#glasses-status").textContent).toContain("accepted");
  expect(bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
});

it("rebuilds if the glasses reject an in-place update", async () => {
  bridge.textContainerUpgrade.mockResolvedValueOnce(false);
  const field = await launch();
  expect(bridge.rebuildPageContainer).toHaveBeenCalledTimes(1);
  expect(field("#glasses-status").textContent).toContain("accepted");
  expect(field("#preview").textContent).toMatch(/pair/i);
});

it("does not spend the one startup call before Android installs its native handler", async () => {
  const host = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  bridge.getLocalStorage.mockResolvedValueOnce(JSON.stringify({ endpoint: "https://bridge.test", key: "test" }));
  const field = await launch(host);
  await vi.advanceTimersByTimeAsync(250);
  expect(bridge.createStartUpPageContainer).not.toHaveBeenCalled();
  expect(bridge.getLocalStorage).not.toHaveBeenCalled();
  Object.assign(host, { flutter_inappwebview: { callHandler: vi.fn() } });
  host.dispatchEvent(new Event("flutterInAppWebViewPlatformReady"));
  await vi.advanceTimersByTimeAsync(5);
  expect(bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
  expect(field("#preview").textContent).toContain("All sessions");
});

const ask = {
  threadId: "a",
  title: "[Desktop] First",
  attention: "question",
  updatedAt: "2026-12-20",
  projectTitle: "P",
};
const other = { ...ask, threadId: "b", title: "[Laptop] Second" };
const done = { ...ask, threadId: "c", title: "Finished", attention: "done" };
const target = { threadId: "a", id: "event-a", requestId: "ask-a" };

async function startAlert(
  options: { source?: string; seen?: boolean; many?: boolean; stale?: boolean; later?: boolean; failed?: boolean } = {},
) {
  bridge.getLocalStorage.mockResolvedValueOnce(JSON.stringify({ endpoint: "https://bridge.test", key: "test" }));
  if (options.seen) bridge.getLocalStorage.mockResolvedValueOnce(target.id);
  if (options.source) bridge.onLaunchSource.mockImplementationOnce((callback) => callback(options.source));
  const entries = options.failed
    ? [done, { ...ask, attention: "failed" }]
    : options.many
      ? [other, ask, done]
      : [ask, done];
  let polls = 0;
  const request = vi.fn(async (url: RequestInfo | URL) => {
    if (String(url).endsWith("/inbox")) {
      const launch =
        options.later && !polls++ ? undefined : options.failed ? { ...target, requestId: undefined } : target;
      return Response.json({ entries, launch, canBrowse: true, error: null });
    }
    const entry = String(url).endsWith("/b") ? other : ask;
    const requestId = options.stale ? "changed" : "ask-" + entry.threadId;
    return Response.json({
      entry,
      prompt: "Hello",
      reply: "From chat",
      question: options.failed
        ? null
        : {
            requestId,
            questions: [
              {
                id: "q",
                header: "Drink",
                question: "Choose " + entry.threadId,
                options: [{ label: "Tea", value: "tea" }],
              },
            ],
          },
    });
  });
  const field = await launch(undefined, request);
  return { preview: () => field("#preview").textContent, request, send: bridge.onEvenHubEvent.mock.calls[0]![0] };
}

it("opens the exact new glasses question without accepting the launch tap or repeating the action", async () => {
  const { preview, request, send } = await startAlert({ source: "glassesMenu" });
  expect(preview()).toContain("Choose a");
  expect(preview()).toContain("Tea");
  expect(bridge.setLocalStorage).toHaveBeenCalledWith(expect.stringMatching(/\.lastAlert$/), target.id);
  send({ sysEvent: { eventType: 0 } });
  await vi.advanceTimersByTimeAsync(10);
  expect(request).toHaveBeenCalledTimes(2);
  expect(preview()).toContain("Choose a");
  await vi.advanceTimersByTimeAsync(5200);
  expect(request.mock.calls.filter(([url]) => String(url).includes("/threads/"))).toHaveLength(1);
});

it("shows just pending chats and opens the selected question directly", async () => {
  const { preview, request, send } = await startAlert({ many: true, source: "glassesMenu" });
  expect(preview()).toContain("Questions · 2");
  expect(preview()).toContain("First");
  expect(preview()).toContain("Second");
  expect(preview()).not.toContain("Finished");
  expect(preview()).toContain("< Inbox");
  await vi.advanceTimersByTimeAsync(650);
  send({ sysEvent: { eventType: 0 } });
  await vi.advanceTimersByTimeAsync(5);
  expect(String(request.mock.calls.at(-1)?.[0])).toContain("/threads/b");
  expect(preview()).toContain("Choose b");
});

it("opens failure details from the matching chat when Android omits launch source", async () => {
  const { preview } = await startAlert({ failed: true });
  await vi.advanceTimersByTimeAsync(350);
  expect(preview()).toContain("From chat");
});
it.each([{ seen: true }, { source: "appMenu" }, { later: true }, { stale: true }])(
  "keeps a normal inbox for %j",
  async (options) => {
    const { preview } = await startAlert(options);
    await vi.advanceTimersByTimeAsync(5500);
    expect(preview()).toContain("All sessions");
    expect(preview()).not.toContain("Choose");
  },
);
it("never steals navigation after a swipe", async () => {
  const { preview, send } = await startAlert();
  send({ sysEvent: { eventType: 2 } });
  await vi.advanceTimersByTimeAsync(400);
  expect(preview()).toContain("All sessions");
  expect(bridge.setLocalStorage).not.toHaveBeenCalled();
});

it("cancels a redirect when a late SDK event identifies the phone settings screen", async () => {
  const { preview } = await startAlert();
  bridge.onLaunchSource.mock.calls[0]![0]("appMenu");
  await vi.advanceTimersByTimeAsync(400);
  expect(preview()).toContain("All sessions");
  expect(bridge.setLocalStorage).not.toHaveBeenCalled();
});
