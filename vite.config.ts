import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { defineConfig } from "vite";

const placeholder = "https://bridge.invalid";
const url = new URL(process.env.T3_EVEN_ORIGIN ?? (process.env.VITEST ? "https://bridge.test" : placeholder));
if (url.protocol !== "https:" || url.href !== url.origin + "/" || url.username || url.password) {
  throw new Error("T3_EVEN_ORIGIN must be an HTTPS origin without credentials, path, query or fragment.");
}
// Native endpoints are static. Scope saved credentials to the same origin as the package.
const prefix = process.env.T3_EVEN_PATH ?? "";
if (prefix && !/^\/[a-z][a-z0-9-]*$/.test(prefix)) throw new Error("Expected a single application path like /t3.");
const api = url.origin + prefix;
const bindingKey = "t3even.binding." + createHash("sha256").update(api).digest("hex").slice(0, 16);
const manifest = () =>
  readFileSync("public/widget/manifest.json", "utf8")
    .replaceAll(placeholder, api)
    .replace('"t3even.binding"', JSON.stringify(bindingKey));

export default defineConfig({
  base: "./",
  define: {
    __BRIDGE_ORIGIN__: JSON.stringify(url.origin === placeholder ? "" : api),
    __BINDING_KEY__: JSON.stringify(bindingKey),
  },
  plugins: [
    {
      name: "even-package",
      configureServer(server) {
        server.middlewares.use("/widget/manifest.json", (_request, response) => {
          response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(manifest());
        });
      },
      writeBundle() {
        writeFileSync("dist/widget/manifest.json", manifest());
        writeFileSync("app.generated.json", readFileSync("app.json", "utf8").replaceAll(placeholder, url.origin));
      },
    },
  ],
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
});
