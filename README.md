# t3-even

A glanceable [T3 Code](https://github.com/pingdotgg/t3code) inbox for Even Realities G2 glasses. It shows which agents finished, failed, are still working, or are waiting on you. You can read the latest reply and answer an agent's multiple-choice questions with the ring or the temple touchpads.

![The t3-even inbox on the glasses, with a question, an approval, a failure, a finished thread, and one still working](docs/inbox.png)

```
[G2 glasses] ←BLE→ [Even app WebView on iPhone] ←Tailscale/LAN→ [t3-even bridge on your Mac] ←MCP→ [T3 server]
```

The bridge talks to T3 only through T3's MCP endpoint, the supported door for outside clients. It does not depend on T3's internal protocol. It also serves the glasses app itself, so the T3 credential stays on your Mac and the phone holds only a key for the bridge.

## Setup

You need T3 Code running on your Mac and Node 24 or newer. Your iPhone must be able to reach the Mac; Tailscale on both is easiest.

```sh
pnpm install
pnpm start
```

On the first run the bridge opens T3's sign-in page. Enter a pairing code from **Settings → Connections** (or `t3 auth pairing create`), then choose an access level:

- **Read only** is enough to see the inbox and read replies.
- **Supervised** or higher also lets you answer agent questions from the glasses.

The sign-in lasts 30 days, and you can revoke it from **Settings → Connections**. Credentials live in `~/.config/t3-even` (override with `T3_EVEN_HOME`).

Once it's running, the bridge prints a URL and QR code. In the Even app, open Even Hub's developer QR scanner and scan it; the inbox appears on the glasses. The URL includes the bridge key, so treat it like a password.

## Controls

| Where    | Tap                         | Swipe                 | Double tap   |
| -------- | --------------------------- | --------------------- | ------------ |
| Inbox    | Open thread                 | Move selection        | Exit the app |
| Thread   | Answer question / next page | Next or previous page | Back         |
| Question | Pick option                 | Move selection        | Back         |

| Thread                                                         | Question                                            | Long reply                                       |
| -------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| ![A thread with the agent's question flagged](docs/thread.png) | ![Answering an agent's question](docs/question.png) | ![A long reply split into pages](docs/reply.png) |

Inbox markers: `◆` question for you, `▲` waiting for approval, `×` failed or stopped, `●` finished, `◐` working. The inbox shows unsettled, unsnoozed top-level threads across all projects; settling a thread in T3 removes it.

## Limits

- **Tool approvals happen in T3.** T3's MCP API deliberately cannot approve permission requests, so the glasses only flag them with `▲`.
- Questions that need a typed answer must be answered in T3. For multi-select questions the glasses send the one option you pick.
- The glasses show what you open, but they don't alert you while the Even app is in the background. For alerts, enable T3's mobile notifications and allow T3 Code in the Even app's notification settings.

## Options

```
--t3 <url>            T3 environment origin (default: read from ~/.t3/userdata/server-runtime.json)
--host <addr>         Address to listen on (default: 0.0.0.0)
--port <n>            Port (default: 7373)
--public-host <addr>  Address for the QR code (default: tailnet IP, then LAN IP)
--interval <s>        Seconds between T3 polls (default: 5)
--no-browser          Print the T3 sign-in link instead of opening it
--dev                 Serve the glasses app through Vite with hot reload
```

## Development

```sh
pnpm dev                                   # bridge + Vite hot reload
pnpm simulator "http://127.0.0.1:7373/?k=<key>"   # Even Hub simulator
pnpm test && pnpm typecheck
pnpm screenshots                           # regenerate docs/*.png from made-up threads (needs ImageMagick)
```

Opened in a normal browser, the page shows a text preview of what the glasses display. `src/glasses/screens.ts` and `src/glasses/navigation.ts` hold the display and input logic as pure functions; `src/glasses/main.ts` is the only code that touches the Even Hub SDK.
