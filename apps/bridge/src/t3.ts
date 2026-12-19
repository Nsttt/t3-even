import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { readJson, writeJson } from "./store.ts";
import pkg from "../package.json" with { type: "json" };

interface SavedAuth {
  origin?: string;
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
}

export class ToolError extends Error {}

export interface T3Features {
  links: boolean;
  allProjects: boolean;
  pendingRequest: boolean;
}

export async function pendingRequest<T>(
  t3: T3Client,
  action: "list" | "read" | "respond",
  args: Record<string, unknown>,
  signal?: AbortSignal,
) {
  // Select the advertised API before calling. A response must never be attempted twice.
  return (await t3.features()).pendingRequest
    ? t3.call<T>("t3_pending_request", { action, ...args }, signal)
    : t3.call<T>(`t3_pending_request_${action}`, args, signal);
}

/**
 * MCP client for one T3 environment. T3 only signs outside clients in over HTTPS or a
 * loopback redirect. The browser always returns to 127.0.0.1, including when
 * Docker forwards the callback into a one-off sign-in container.
 */
export class T3Client {
  readonly origin: string;
  #callback: Server | undefined;
  #pending: PendingSignIn | undefined;
  #client: Client | undefined;
  #connecting: Promise<Client> | undefined;
  #features = new WeakMap<Client, T3Features>();

  readonly #openBrowser: boolean;
  readonly #unattended: boolean;
  readonly #containerCallback: boolean;

  constructor(origin: string, options: { openBrowser: boolean; unattended?: boolean; containerCallback?: boolean }) {
    this.origin = origin;
    this.#openBrowser = options.openBrowser;
    this.#unattended = options.unattended ?? false;
    this.#containerCallback = options.containerCallback ?? false;
  }

  async features(): Promise<T3Features> {
    const client = await this.#connected();
    const cached = this.#features.get(client);
    if (cached) return cached;
    const tools = new Map<string, Record<string, unknown>>();
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ cursor });
      for (const tool of page.tools) tools.set(tool.name, tool.inputSchema.properties ?? {});
      cursor = page.nextCursor;
    } while (cursor);
    const features = {
      links: tools.has("t3_environment_links"),
      allProjects: !!tools.get("t3_thread_list")?.allProjects,
      pendingRequest: tools.has("t3_pending_request"),
    };
    this.#features.set(client, features);
    return features;
  }

  async call<T>(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    const client = await this.#connected();
    try {
      return parseResult<T>(name, await client.callTool({ name, arguments: args }, undefined, { signal }));
    } catch (error) {
      if (signal?.aborted || error instanceof McpError) throw error;
      if (this.#unattended && !(error instanceof ToolError)) {
        // Re-read the local session on the next poll. Never replay a phone write.
        if (this.#client === client) this.#client = undefined;
        await client.close().catch(() => {});
        throw error;
      }
      if (!(error instanceof UnauthorizedError)) throw error;
      // The 30-day sign-in expired or was revoked in Settings → Connections.
      this.#client = undefined;
      await client.close().catch(() => {});
      return parseResult<T>(
        name,
        await (await this.#connected()).callTool({ name, arguments: args }, undefined, { signal }),
      );
    }
  }

  async close(): Promise<void> {
    await this.#client?.close();
    this.#callback?.close();
  }

  #connected(): Promise<Client> {
    if (this.#client) return Promise.resolve(this.#client);
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  async #connect(): Promise<Client> {
    const url = new URL("/mcp", this.origin);
    if (this.#unattended) {
      // Only a local interactive sign-in may register a client or change the session.
      const saved = readJson<SavedAuth>("auth.json");
      const access = saved?.origin === this.origin && saved.tokens?.access_token;
      if (!access) throw new Error("Sign in to T3 locally.");
      const client = new Client({ name: "t3-even", version: pkg.version });
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { authorization: `Bearer ${access}` }, redirect: "error" },
        }),
      );
      this.#client = client;
      return client;
    }
    const redirectUrl = await this.#listenForCallback();
    const provider = this.#provider(redirectUrl);
    const attempt = async () => {
      const client = new Client({ name: "t3-even", version: pkg.version });
      await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
      return client;
    };
    try {
      this.#client = await attempt();
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) throw error;
      const code = await this.#awaitCode();
      await new StreamableHTTPClientTransport(url, { authProvider: provider }).finishAuth(code);
      this.#client = await attempt();
      console.log("Signed in to T3.");
    }
    return this.#client;
  }

  #provider(redirectUrl: string): OAuthClientProvider {
    const origin = this.origin;
    const load = (): SavedAuth => {
      const saved = readJson<SavedAuth>("auth.json") ?? {};
      // A credential for another environment must never be presented here.
      return saved.origin === origin ? saved : {};
    };
    const save = (patch: SavedAuth) => writeJson("auth.json", { ...load(), ...patch, origin });
    return {
      redirectUrl,
      clientMetadata: {
        client_name: "t3-even (Even G2 glasses)",
        redirect_uris: [redirectUrl],
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      } satisfies OAuthClientMetadata,
      state: () => {
        this.#pending = pendingSignIn();
        return this.#pending.state;
      },
      clientInformation: () => load().client,
      saveClientInformation: (client) => save({ client }),
      tokens: () => load().tokens,
      saveTokens: (tokens) => save({ tokens }),
      saveCodeVerifier: (verifier) => save({ verifier }),
      codeVerifier: () => {
        const verifier = load().verifier;
        if (!verifier) throw new Error("No PKCE verifier saved for this sign-in.");
        return verifier;
      },
      invalidateCredentials: (scope) => {
        const saved = load();
        if (scope === "all") writeJson("auth.json", { origin });
        else if (scope === "client") writeJson("auth.json", { ...saved, client: undefined, tokens: undefined });
        else if (scope === "tokens") writeJson("auth.json", { ...saved, tokens: undefined });
        else if (scope === "verifier") writeJson("auth.json", { ...saved, verifier: undefined });
      },
      redirectToAuthorization: (authorizationUrl) => {
        console.log(
          `\nApprove t3-even in T3 (a pairing code from Settings → Connections works):\n  ${authorizationUrl.href}\n`,
        );
        if (this.#openBrowser && process.platform === "darwin") execFile("open", [authorizationUrl.href], () => {});
      },
    };
  }

  #awaitCode(): Promise<string> {
    return this.#pending?.code ?? Promise.reject(new Error("T3 asked for sign-in without starting one."));
  }

  async #listenForCallback(): Promise<string> {
    if (!this.#callback) {
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const pending = this.#pending;
        if (url.pathname !== "/callback" || !pending || url.searchParams.get("state") !== pending.state) {
          response.writeHead(404).end();
          return;
        }
        const code = url.searchParams.get("code");
        if (code) {
          response
            .writeHead(200, { "content-type": "text/plain" })
            .end("t3-even is signed in. You can close this tab.");
          pending.resolve(code);
        } else {
          const reason = url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "denied";
          response.writeHead(400, { "content-type": "text/plain" }).end(`Sign-in failed: ${reason}`);
          pending.reject(new Error(`T3 sign-in failed: ${reason}`));
        }
      });
      const listen = this.#containerCallback ? { host: "0.0.0.0", port: 7375 } : { host: "127.0.0.1", port: 0 };
      await new Promise<void>((resolve) => server.listen(listen, resolve));
      this.#callback = server;
    }
    const { port } = this.#callback.address() as AddressInfo;
    return `http://127.0.0.1:${port}/callback`;
  }
}

interface PendingSignIn {
  readonly state: string;
  readonly code: Promise<string>;
  readonly resolve: (code: string) => void;
  readonly reject: (error: Error) => void;
}

function pendingSignIn(): PendingSignIn {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  return { state: randomBytes(16).toString("base64url"), code: promise, resolve, reject };
}

function parseResult<T>(name: string, result: Record<string, unknown>): T {
  const text = Array.isArray(result.content)
    ? result.content
        .filter((part): part is { type: "text"; text: string } => part?.type === "text")
        .map((part) => part.text)
        .join("\n")
    : "";
  if (result.isError) throw new ToolError(`${name}: ${text || "failed"}`);
  if (result.structuredContent !== undefined) return result.structuredContent as T;
  return (text ? JSON.parse(text) : {}) as T;
}
