import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const mock = vi.hoisted(() => ({
  onEvenHubEvent: vi.fn(),
  createStartUpPageContainer: vi.fn(async () => 0),
  textContainerUpgrade: vi.fn(async () => true),
  getLocalStorage: vi.fn(async () => ""),
  setLocalStorage: vi.fn(async () => true),
}));
vi.mock("@evenrealities/even_hub_sdk", async (load) => ({
  ...(await load<typeof import("@evenrealities/even_hub_sdk")>()),
  waitForEvenAppBridge: async () => mock,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the edited dashboard and uppercase code visible when the connection fails", async () => {
  await import("@evenrealities/even_hub_sdk");
  const page = readFileSync("index.html", "utf8");
  expect(page).toMatch(/<input\s+id="endpoint"\s+type="url"/);
  expect(page).toMatch(/<input\s+id="key"\s+type="text"/);
  const fields = new Map<string, Record<string, unknown>>();
  function field(id: string) {
    if (!fields.has(id)) fields.set(id, { value: "", querySelector: field, setSelectionRange: vi.fn() });
    return fields.get(id)!;
  }
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: field, addEventListener: vi.fn() });
  vi.stubGlobal("window", { flutter_inappwebview: { callHandler: vi.fn() }, addEventListener: vi.fn() });
  vi.stubGlobal("location", { search: "" });
  const request = vi.fn(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", request);
  await import("./main.ts");
  await vi.advanceTimersByTimeAsync(0);
  const endpoint = field("#endpoint") as unknown as HTMLInputElement;
  const code = field("#key") as unknown as HTMLInputElement;
  const form = field("#pairing") as unknown as HTMLFormElement;
  expect(form.hidden).toBe(false);
  endpoint.value = "https://bridge.test/other/";
  code.value = "abcde 9876";
  code.oninput!(new Event("input") as InputEvent);
  expect(code.value).toBe("ABCDE9876");
  await form.onsubmit!(new Event("submit") as SubmitEvent);
  expect(request).toHaveBeenCalledWith(
    "https://bridge.test/other/api/pair",
    expect.objectContaining({ headers: { authorization: "Bearer ABCDE9876" } }),
  );
  expect(code.value).toBe("ABCDE9876");
  expect(code.disabled).toBe(false);
  expect(endpoint.value).toBe("https://bridge.test/other");
  expect(mock.setLocalStorage).not.toHaveBeenCalled();
});
