import type { EvenAppBridge } from "@evenrealities/even_hub_sdk";

type Storage = Pick<EvenAppBridge, "getLocalStorage" | "setLocalStorage">;

export function dashboardUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "https:" || url.username || url.password || /[?#]/.test(url.href)) {
    throw new Error("Enter an HTTPS dashboard URL without credentials, a query or a fragment.");
  }
  return url.href.replace(/\/+$/, "");
}

export function pairingCode(value: string): string {
  // The old QR demo also accepts a case-sensitive base64url key. Only one-time codes are hexadecimal.
  if (/^[a-zA-Z0-9_-]{32}$/.test(value)) return value;
  return value.replace(/\s/g, "").toUpperCase();
}

export async function savedPairing(storage: Storage, bindingKey: string, defaultUrl: string) {
  const value = await storage.getLocalStorage(bindingKey + ".interactive");
  if (!value) return null;
  // v0.1.0 stored only the credential, scoped to the original build endpoint.
  if (!value.startsWith("{")) {
    if (!defaultUrl || !(await storage.getLocalStorage(bindingKey))) return null;
    return { endpoint: defaultUrl, key: value };
  }
  try {
    const saved = JSON.parse(value);
    if (typeof saved.key !== "string" || !saved.key) return null;
    return { endpoint: dashboardUrl(saved.endpoint), key: saved.key as string };
  } catch {
    return null;
  }
}

export async function pair(storage: Storage, url: string, bindingKey: string, code: string, defaultUrl: string) {
  const endpoint = dashboardUrl(url);
  const entered = pairingCode(code.trim());
  if (!entered) throw new Error("Missing pairing code.");
  const response = await fetch(endpoint + "/api/pair", {
    method: "POST",
    headers: { authorization: `Bearer ${entered}` },
    redirect: "error",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Pairing failed.");
  const { binding, interactive = entered } = (await response.json()) as { binding?: unknown; interactive?: unknown };
  if (typeof interactive !== "string" || !interactive) throw new Error("Missing interactive credential.");
  if (typeof binding !== "string" || !binding) throw new Error("Missing widget binding.");
  // A custom server's binding must never be sent to the packaged native endpoint.
  if (endpoint === defaultUrl && !(await storage.setLocalStorage(bindingKey, binding))) {
    throw new Error("Could not save widget pairing.");
  }
  const session = { endpoint, key: interactive };
  if (!(await storage.setLocalStorage(bindingKey + ".interactive", JSON.stringify(session)))) {
    throw new Error("Could not save pairing.");
  }
  return session;
}
