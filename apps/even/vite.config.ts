import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { defineConfig } from "vite";

const root = import.meta.dirname;
const placeholder = "https://bridge.invalid";
const url = new URL(process.env.T3_EVEN_ORIGIN ?? (process.env.VITEST ? "https://bridge.test" : placeholder));
if (url.protocol !== "https:" || url.href !== url.origin + "/" || url.hostname.includes("*")) {
  throw new Error("T3_EVEN_ORIGIN must be an exact HTTPS origin without credentials, path, query or fragment.");
}
// Native endpoints are static. Scope saved credentials to the same origin as the package.
const prefix = process.env.T3_EVEN_PATH ?? "";
if (prefix && !/^\/[a-z][a-z0-9-]*$/.test(prefix)) throw new Error("Expected a single application path like /t3.");
const api = url.origin + prefix;
const bindingKey = "t3even.binding." + createHash("sha256").update(api).digest("hex").slice(0, 16);
export default defineConfig(({ mode }) => {
  const store = mode === "store";
  const voice = process.env.T3_EVEN_VOICE === "1";
  function manifest() {
    const widget = JSON.parse(readFileSync(join(root, "public/widget/manifest.json"), "utf8"));
    widget.config.binding.source.localStorage = bindingKey;
    widget.data.endpoint = widget.data.request.url = api + "/api/widget";
    if (store) delete widget.notify;
    else widget.notify.endpoint = api + "/api/notifications";
    return JSON.stringify(widget);
  }

  return {
    root,
    base: "./",
    define: {
      __STORE_BUILD__: store,
      __VOICE_ENABLED__: voice || mode === "test",
      __TEXT_MENUS__: process.env.T3_EVEN_TEXT_MENUS === "1",
      __BRIDGE_ORIGIN__: JSON.stringify(url.origin === placeholder ? "" : api),
      __BINDING_KEY__: JSON.stringify(bindingKey),
    },
    plugins: [
      {
        name: "even-package",
        transform(code, id) {
          // SDK 0.0.16 logs every event, including raw microphone samples.
          // Silence its debug output without changing the WebView's global console.
          if (id.replaceAll("\\", "/").endsWith("/@evenrealities/even_hub_sdk/dist/index.js")) {
            return "const console = {...globalThis.console, log(){}, info(){}, debug(){}};\n" + code;
          }
        },
        configureServer(server) {
          server.middlewares.use("/widget/manifest.json", (_request, response) => {
            response
              .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
              .end(manifest());
          });
        },
        writeBundle() {
          writeFileSync(join(root, "dist/widget/manifest.json"), manifest());
          const app = JSON.parse(readFileSync(join(root, "app.json"), "utf8"));
          if (voice)
            app.permissions.push({
              name: "g2-microphone",
              desc: "Record a voice message on tap and transcribe it on your paired bridge with local Whisper.",
            });
          app.package_id = process.env.T3_EVEN_PACKAGE_ID ?? app.package_id;
          app.permissions.find((p: { name: string }) => p.name === "network").whitelist = [url.origin];
          writeFileSync(join(root, "app.generated.json"), JSON.stringify(app, null, 2));
        },
      },
    ],
    build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
  };
});
