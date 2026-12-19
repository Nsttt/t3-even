import { afterEach, expect, it, vi } from "vitest";
import { dashboardUrl, pair, pairingCode, savedPairing } from "./pairing.ts";

afterEach(() => vi.unstubAllGlobals());

const base = "https://bridge.test/t3";
const slot = "bindingKey";
function storage() {
  const values = new Map<string, string>();
  return {
    getLocalStorage: async (name: string) => values.get(name) ?? "",
    setLocalStorage: vi.fn(async (name: string, value: string) => {
      values.set(name, value);
      return true;
    }),
  };
}

it("normalizes typed and pasted codes without changing a pasted legacy bridge key", () => {
  expect(pairingCode(" 1234ab cdEF ")).toBe("1234ABCDEF");
  expect(pairingCode("abcxyz")).toBe("ABCXYZ");
  const legacy = "aBcd1234".repeat(4);
  expect(pairingCode(legacy)).toBe(legacy);
});

it("stores the issued credential with the URL and sends only the scoped binding to the widget", async () => {
  const bridge = storage();
  const request = vi.fn(async () => Response.json({ binding: "read-only", interactive: "new-device" }));
  vi.stubGlobal("fetch", request);
  const paired = await pair(bridge, " https://BRIDGE.test/t3/ ", slot, "aa22 bb33", base);
  expect(request).toHaveBeenCalledWith(
    base + "/api/pair",
    expect.objectContaining({
      method: "POST",
      redirect: "error",
      credentials: "omit",
      headers: { authorization: "Bearer AA22BB33" },
    }),
  );
  expect(paired).toEqual({ endpoint: base, key: "new-device" });
  expect(await bridge.getLocalStorage(slot)).toBe("read-only");
  expect(await savedPairing(bridge, slot, base)).toEqual(paired);
  expect(await savedPairing(bridge, "anotherOrigin", base)).toBeNull();
  expect(JSON.stringify(bridge.setLocalStorage.mock.calls)).not.toContain("AA22BB33");
});

it("pairs to an edited address without forwarding its binding to the packaged endpoint", async () => {
  const bridge = storage();
  await bridge.setLocalStorage(slot, "original-binding");
  const request = vi.fn(async () => Response.json({ binding: "other-widget", interactive: "other-key" }));
  vi.stubGlobal("fetch", request);
  const custom = "https://bridge.test/alternate";
  await pair(bridge, custom, slot, "abcd", base);
  expect(request).toHaveBeenCalledWith(custom + "/api/pair", expect.anything());
  expect(await savedPairing(bridge, slot, base)).toEqual({ endpoint: custom, key: "other-key" });
  expect(await bridge.getLocalStorage(slot)).toBe("original-binding");
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(pair(bridge, base, slot, "invalid", base)).rejects.toThrow();
  expect(await savedPairing(bridge, slot, base)).toEqual({ endpoint: custom, key: "other-key" });
});

it("keeps an existing 0.1.0 enrollment scoped to its original URL", async () => {
  const bridge = storage();
  await bridge.setLocalStorage(slot, "binding");
  await bridge.setLocalStorage(slot + ".interactive", "previous");
  expect(await savedPairing(bridge, slot, base)).toEqual({ endpoint: base, key: "previous" });
  await bridge.setLocalStorage(slot + ".interactive", "{bad");
  expect(await savedPairing(bridge, slot, base)).toBeNull();
});

it("rejects insecure URLs, embedded credentials and failed storage writes", async () => {
  const bridge = storage();
  const request = vi.fn(async () => Response.json({ binding: "read-only", interactive: "new-device" }));
  vi.stubGlobal("fetch", request);
  for (const url of [
    "http://bridge.test",
    "https://user@bridge.test",
    base + "?k=abcdef",
    base + "#bad",
    "not a URL",
  ]) {
    expect(() => dashboardUrl(url)).toThrow();
    await expect(pair(bridge, url, slot, "abc", base)).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
  bridge.setLocalStorage.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(pair(bridge, base, slot, "abc", base)).rejects.toThrow();
  expect(await savedPairing(bridge, slot, base)).toBeNull();
});
