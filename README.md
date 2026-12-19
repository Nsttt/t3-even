# t3-even

A glanceable [T3 Code](https://github.com/pingdotgg/t3code) inbox for Even Realities G2 glasses. It shows which agents finished, failed, are still working, or are waiting on you. You can read the latest reply and answer an agent's multiple-choice questions with the ring or the temple touchpads.

The **Dashboard widget** combines counts from your Mac and its linked T3 machines. Expand it to see the machine, project and thread for the top four items, with questions, approvals and failures first. **Native notifications** can alert you to new questions, tool approvals and failures while the interactive plugin is closed. Completions stay quiet.

![The t3-even inbox on the glasses, with a question, an approval, a failure, a finished thread, and one still working](docs/inbox.png)

```
[G2] ←BLE→ [Even app on Android phone] ←HTTPS→ [Mac bridge] ←MCP→ [T3 server]
              ├─ Plugin WebView for reading and answering
              └─ Native widget and notification schedules
```

The bridge talks to T3 only through T3's MCP endpoint, the supported door for outside clients. It does not depend on T3's internal protocol. It also serves the glasses app itself, so the T3 credential stays on your Mac and the phone holds only bridge credentials.

## Quick start with the interactive QR

You need T3 Code running on your Mac and Node 24 or newer. For the local QR demo, connect your Android phone to the same trusted LAN as your Mac.

```sh
pnpm install
pnpm start
```

On the first run the bridge opens T3's sign-in page. Enter a pairing code from **Settings → Connections** (or `t3 auth pairing create`), then choose an access level:

- **Read only** is enough to see the inbox and read replies.
- **Supervised** or higher also lets you answer agent questions from the glasses.

The sign-in lasts 30 days, and you can revoke it from **Settings → Connections**. Credentials live in `~/.config/t3-even` (override with `T3_EVEN_HOME`).

Once it's running, the bridge prints a URL and QR code. In the Even app, open Even Hub's developer QR scanner and scan it; the inbox appears on the glasses. The URL includes the bridge key, so treat it like a password.

Use the HTTP QR only on a trusted network. The QR flow still works on its own. Widget preview uses a separate, keyless URL. Notifications require an installed build.

## Dashboard and alerts

Use Even Realities App **2.5.0 or newer**, a signed-in Android phone and bound G2 glasses. The Mac bridge must stay running and reachable. The phone schedules two independent HTTPS POSTs at 60-second intervals, the shortest Even supports. A locked phone can suspend the host app. When the app stops, refreshes stop and the glasses can keep the last card. There is no date or clock on the card. If the phone cannot reach the bridge, the last display can remain on the glasses without a warning.

### Linked machines

One phone pairing covers the T3 environment on the Mac and all environments linked to it. Link or unlink machines in T3. The bridge discovers changes automatically through MCP. No extra bridge, phone login or VPN is needed for each linked machine. Older T3 servers without environment links still show the local inbox.

The bridge polls each reachable machine in parallel and applies the 20-item interactive limit after merging. Counts include every page. Thread reads, question lookups and answers go back to the original machine under its existing T3 permissions. The bridge shows a warning and excludes unavailable machines from totals while the others keep updating. If all fail, the last snapshot is marked offline. A machine's first successful sync or reconnection is quiet. Pending alerts for that machine pause until the next successful sync and expire as usual.

### Personal HTTPS gateway

The phone needs a reachable HTTPS endpoint. It does not need a VPN. The Mac runs the bridge, keeps the T3 login local and trusts one reverse proxy over mutual TLS. Set the origin and a separate app path when building. The app allowlist receives only the HTTPS origin. The WebView and native endpoints include the app path.

```sh
export T3_EVEN_ORIGIN=https://even.example.com
export T3_EVEN_PATH=/t3
pnpm build
node src/bridge/main.ts --sign-in
node src/bridge/main.ts --gateway /path/to/peer-certs --host <mac-lan-address> --port 7374 --allow-preview
```

The gateway needs `bridge.crt`, `bridge.key` and the trusted `proxy.crt`. The proxy verifies the bridge certificate and presents its own client certificate. Strip the app prefix when forwarding requests. Allow only `/api/pair`, `/api/inbox`, `/api/threads/<id>`, `/api/threads/<id>/answer`, `/api/widget` and `/api/notifications`. Limit requests per IP, especially pairing. Disable access logs and avoid logging query strings, headers and request bodies. Restrict `/preview/` to trusted home Wi-Fi or omit `--allow-preview`. Keep separate state directories, app credentials and upstream routes for other apps.

The installed service can run independently of the QR demo. It reads the saved T3 session and retries after a disconnect. If sign-in expires, run `node src/bridge/main.ts --sign-in` locally. Keep the Mac awake, signed in and connected to T3.

### Preview on Android and G2

1. On home Wi-Fi, generate a QR from the same HTTPS origin and prefix used above.

   ```sh
   pnpm --package=@evenrealities/evenhub-cli@0.3.1 dlx evenhub qr --url "${T3_EVEN_ORIGIN}${T3_EVEN_PATH}/preview/"
   ```

2. In Even Hub → profile → Developer hub → **Widget preview**, scan the QR. Keep the entire URL including the trailing slash stable. Missing settings can show **needs setup**. The initial card is labeled **Sample**.
3. Run `pnpm pair` in a private terminal on the Mac. Open plugin settings and check **Dashboard URL**. Enter the visible uppercase code within ten minutes. Lowercase codes and pasted spaces work too. The code clears after successful pairing. Never enter your T3 sign-in code here. Tap **Pair with Mac**, wait for **Saved**, then close settings to refresh. If a storage write fails, generate a new code. A successful pairing replaces the previous enrollment for this app.
4. Choose **Add to Dashboard**. Compare counts against unsettled, unsnoozed top-level threads, expand to check ordering and long titles, then settle a thread and check the next refresh. Disconnect one linked machine and check for an offline warning while the other machines continue updating. Reconnect and verify that old alerts do not replay. Disconnect the Mac and the phone should retain the last successful display.
5. For the interactive inbox, scan the same URL in **Prototype mode**. Check a multiple-choice question and the approval handoff to T3.

**Dashboard URL** is editable. The interactive inbox uses the saved HTTPS address after successful pairing. Changing the address requires a new code. Even Hub restricts WebView requests to the origins allowed in the package. The native widget and notifications keep their packaged endpoints and separate binding. To move those too, rebuild with the new origin and path and pair again.

Widget preview never delivers notifications. Opening the preview requires access to the preview files. A Private installation includes those files locally and can fetch data on cellular.

### Package locally and test an installed Private build

With the same origin and path exported, run `pnpm pack:private` on the Mac. It builds the app and runs Even CLI 0.3.1 for SDK 0.0.16. It writes the personal package under `~/.config/t3-even/private/t3-even.ehpk` without uploading anything. Ordinary builds and QR previews contain no personal notification address.

The optional Even Hub listing icon can be regenerated with ImageMagick. It uses opaque 2 × 2 blocks on a transparent background.

```sh
magick -size 12x12 xc:none -fill '#F4F4F4' \
  -draw 'rectangle 0,2 4,3 rectangle 2,4 2,9 rectangle 6,2 10,3 rectangle 10,3 11,5 rectangle 7,5 10,6 rectangle 10,6 11,8 rectangle 6,8 10,9' \
  -sample 200% PNG32:icon.png
```

The widget uses a mapped POST body to keep the binding out of URLs. CLI acceptance does not establish Portal acceptance. Check the package ID in `app.json` against your developer account before any authorized upload.

The following checks require a separately authorized Private upload and physical devices. Keep the Mac bridge and HTTPS proxy running.

1. Install through **Developer hub → In development** and launch from the phone. Check the active version. A Beta or store build can take precedence. Generate a fresh code with `pnpm pair` and pair again in the installed plugin. Switch off Wi-Fi and verify data on cellular with ZeroTier off. Verify that opening threads and answering a multiple-choice question still work. Check that approvals direct you to T3.
2. Accept the prompt or enable **Settings → General → Notifications → Glasses → Glasses notifications**, **Sources → Plugins → T3 Code**, and **Display → Notification pop-ups**. Exit the interactive plugin. Check for a successful widget POST and a notification POST with zero ACKs. Existing threads should stay quiet. Placement on the Dashboard is optional for alerts.
3. Trigger a new question, a tool approval and a failing run, one at a time. Leave each unresolved for at least one poll. Check the generic pop-up, then look for an ACK on the following request and no duplicate. A handoff can be acknowledged even with pop-ups disabled. Check that a completion updates the widget silently.
4. Remove the Dashboard widget, leave alerts enabled and trigger a question. Repeat with the glasses disconnected and with the plugin open. The phone can still poll, but should defer acceptance until the glasses reconnect or the plugin exits. Reconnect within 15 minutes for retry. Resolve a second question before reconnecting and check that it disappears.
5. Lock the Android phone for five minutes and create a new event from the Mac. Record actual refresh and alert timing before unlocking. Reopen the app, check saved settings, live inbox recovery and catch-up without duplicates. Repeat after restarting the phone app, restarting G2 and restarting the bridge with a pending event. Force-quitting the app stops polling. Private builds do not establish Beta lock-screen behavior.
6. Add the widget back, disable notifications and check that widget refresh continues. Restore notifications, then test a proxy or network outage and recovery. Failed notification requests can back off to 30 minutes. Test reinstalling and pairing again with the new recipient. Check that old pending alerts do not transfer.

### What the bridge trusts

In gateway mode, plugin settings exchange a one-time code over HTTPS for two independently random credentials. The bridge stores their hashes. The plugin saves both via the Even SDK using keys scoped to this server and app. Only the widget credential goes in the native `POST /api/widget` body. The response includes counts, sync status and clipped project/thread titles. Prompts, replies and answers require the interactive credential. Public reads are limited to the current glasses inbox.

The native `POST /api/notifications` body is fixed to `{"receivedIds":[]}`. It has no slot for a custom credential. The private pack command gives this installation a random notification-only URL. The URL can be extracted from the package, so **keep the package private**. It cannot authorize inbox reads, widget requests, pairing or answers. The recipient ID must also match a prior authenticated widget request for the current enrollment. Alerts contain only a generic event type. Never distribute this build as a public or shared app.

Run `pnpm revoke` to immediately invalidate the enrolled credentials, outstanding pairing code and notification address. Rebuild the private package and pair again. For a routine re-pair on the same device, `pnpm pair` alone suffices. If changing phones, revoke first.

The original direct QR mode remains separate. It accepts a bridge key. The optional local Serve integration can use `T3_EVEN_NOTIFY_USER` with a trusted loopback proxy. Public gateway mode ignores this identity header, QR keys and query-string authentication for the interactive API.

This is a single-user bridge with one active recipient. A new authenticated recipient replaces the old queue. State under `T3_EVEN_HOME` stores hashed routing and event keys, randomly generated notification IDs, event kinds and expiry times. The first successful poll after launch establishes a baseline and reconciles saved alerts. New events observed while running are retained until acknowledged, resolved, displaced by a recipient change or expired after 15 minutes. The queue holds at most 64 alerts. Each poll processes up to 64 acknowledgments and offers one event, using the same ID for retries. The optional native trace logs HTTP status, ACK count and availability only.

See Even's [Widgets](https://hub.evenrealities.com/docs/build/widgets), [Notifications](https://hub.evenrealities.com/docs/build/notifications) and [Background & Lifecycle](https://hub.evenrealities.com/docs/build/background-lifecycle) guides.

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
- The interactive list has 20 slots. Widget counts cover all inbox pages. Stopped threads share the failed count, but only actual failures generate failure alerts. T3 exposes question IDs but hides approval IDs. Approval alerts rely on observed waiting transitions or a new run, so consecutive approvals within a single polling gap can look like one.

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

Opened in a normal browser with the QR link, the page shows a text preview of what the glasses display. `src/glasses/screens.ts` and `src/glasses/navigation.ts` hold the display and input logic. The SDK integration lives in `src/glasses/main.ts` and `src/glasses/pairing.ts`.
