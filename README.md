# t3-even

A glanceable [T3 Code](https://github.com/pingdotgg/t3code) inbox for Even Realities G2 glasses. It shows which agents finished, failed, are still working, or are waiting on you. You can read the latest reply and answer an agent's multiple-choice questions with the ring or the temple touchpads.

The **Dashboard widget** combines counts from your T3 server and its linked machines. Expand it to see the machine, project and thread for the top four items, with questions, approvals and failures first. **Private builds** can send native notifications to alert you to new questions, tool approvals and failures while the interactive plugin is closed. Completion alerts are optional.

![The t3-even inbox on the glasses, with a question, an approval, a failure, a finished thread, and one still working](docs/inbox.png)

```
[G2] ←BLE→ [Even app on phone] ←HTTPS→ [Self-hosted bridge] ←MCP→ [T3 server]
              ├─ Plugin WebView for reading and answering
              └─ Native widget and notification schedules
```

The bridge uses T3's MCP endpoint. Your T3 login stays on the bridge host. The phone holds only bridge credentials.

## Quick start with the interactive QR

Use the full source checkout with Node 24 or newer, pnpm 12 and a running T3 Code server. Connect the phone and bridge host to the same trusted LAN. For an installed plugin, see [Self-host the bridge](#self-host-the-bridge).

```sh
pnpm install
pnpm start
```

On the first run follow the T3 sign-in link printed by the bridge. Enter a pairing code from **Settings → Connections** (or `t3 auth pairing create`), then choose an access level:

- **Read only** is enough to see the inbox and read replies.
- **Supervised** or higher also lets you answer agent questions from the glasses.

The sign-in lasts 30 days, and you can revoke it from **Settings → Connections**. Credentials live in `~/.config/t3-even` (override with `T3_EVEN_HOME`).

Once it's running, the bridge prints a URL and QR code. In the Even app, open Even Hub's developer QR scanner and scan it; the inbox appears on the glasses. The URL includes the bridge key, so treat it like a password.

Use the HTTP QR only on a trusted network. The QR flow still works on its own. Widget preview uses a separate, keyless URL. Notifications require an installed build.

## Dashboard and alerts

Use Even Realities App **2.5.0 or newer**, a signed-in Android phone and bound G2 glasses. The bridge must stay running and reachable. In a Private build the phone schedules two independent HTTPS POSTs at 60-second intervals, the shortest Even supports. A locked phone can suspend the host app. When the app stops, refreshes stop and the glasses can keep the last card. There is no date or clock on the card. If the phone cannot reach the bridge, the last display can remain on the glasses without a warning.

Set `T3_EVEN_NOTIFY_COMPLETIONS=1` on the bridge for one notification per completed job. Close T3 Code on the glasses to receive pop-ups. The system's Display Off command can leave the plugin running, which defers Even Hub notification delivery. Each successful notification poll offers one event. Jobs that finish together may therefore appear a minute or more apart. The bridge watches unsnoozed, unsettled top-level threads. It detects transitions to completed and new run IDs between polls. Multiple runs in one chat entirely between two polls can look like one run.

### Linked machines

One phone pairing covers the T3 environment configured on the bridge and all environments linked to it. Link or unlink machines in T3. The bridge discovers changes automatically through MCP. No extra bridge, phone login or VPN is needed for each linked machine. Older T3 servers without environment links still show the local inbox.

The bridge polls each reachable machine in parallel and applies the 20-item interactive limit after merging. Counts include every page. Thread reads, question lookups and answers go back to the original machine under its existing T3 permissions. The bridge shows a warning and excludes unavailable machines from totals while the others keep updating. If all fail, the last snapshot is marked offline. A machine's first successful sync or reconnection is quiet. Pending alerts for that machine pause until the next successful sync and expire as usual.

## Self-host the bridge

The bridge runs on a computer or server you control. Each instance serves **one T3 account and one enrolled phone**. Use separate state directories, listeners and routes for different users. There is no shared service. Keep the T3 credential on the bridge host.

For an installed plugin, [Even Hub requires exact HTTPS origins](https://hub.evenrealities.com/docs/build/networking) and the widget has a fixed URL. **Each independent origin needs its own build.** You can also use the local QR demo above without an Even developer account.

### Docker Compose

Use [compose.yaml](compose.yaml) with Docker Compose v2 or newer. The image contains the API bridge for Linux AMD64 and ARM64. Set `T3_URL` to your **T3 Code server**, reachable from both the container and your browser. Use HTTPS for a remote server. Inside Docker, `127.0.0.1` refers to the container itself.

```sh
export T3_URL=https://t3.example.com
docker compose pull
docker compose run --rm -p 127.0.0.1:7375:7375 bridge --sign-in
docker compose up -d
docker compose exec bridge node apps/bridge/scripts/device.ts pair
```

Open the printed sign-in URL in your browser. Only the sign-in command publishes the callback on port 7375. For a remote Docker host, first run `ssh -N -L 7375:127.0.0.1:7375 user@host` on your workstation. Repeat the sign-in command when the session expires.

The running service publishes the enrolled API on `127.0.0.1:7374`. Use the [HTTPS proxy example below](#run-behind-a-local-https-proxy) on the Docker host. Use that proxy's HTTPS origin for `T3_EVEN_ORIGIN` when you build the plugin. Enter the phone pairing code in plugin settings. To revoke access, run `docker compose exec bridge node apps/bridge/scripts/device.ts revoke`.

The `bridge-data` volume holds the login and phone enrollment under `/data`. Keep it private. Run `docker compose pull && docker compose up -d` to upgrade. Removing the volume requires signing in and pairing again. To pin a release, set `T3_EVEN_IMAGE=ghcr.io/nsttt/t3-even:0.2.0` in your Compose `.env` file. For a local build, run `docker build -t t3-even:local .`, export `T3_EVEN_IMAGE=t3-even:local` and skip the pull.

### Run behind a local HTTPS proxy

Use Node 24 or newer and pnpm 12. Extract the bridge archive from a GitHub Release and run these commands inside it. The archive is API-only. Use the full source from the same tag and `pnpm install --frozen-lockfile` for packaging, preview or the QR demo.

```sh
pnpm install --prod --frozen-lockfile
# Set T3_URL to your T3 server origin if it runs elsewhere.
pnpm bridge --sign-in
pnpm bridge --behind-proxy --port 7374
```

Sign in on the bridge host. On a headless server use `--sign-in --no-browser` and forward the loopback port from the sign-in link's `redirect_uri` over SSH, using the same port on both ends. The bridge reads the saved session and retries after a disconnect. Repeat sign-in when the session expires. Run the server and `pnpm pair` as the same user with the same `T3_EVEN_HOME`. Keep that directory private and persistent across upgrades.

`--behind-proxy` binds to `127.0.0.1` and requires enrollment. Terminate HTTPS on that same host. For example, point a hostname you control at the host and use this Caddyfile with a dedicated origin.

```caddyfile
even.example.com {
    reverse_proxy /api/* 127.0.0.1:7374
}
```

Keep request logs off and limit pairing attempts at the proxy. Never forward the LAN demo port. To host under a prefix such as `/t3`, use `handle_path /t3/*` around the proxy to strip it, and set `T3_EVEN_PATH=/t3` when building. Leave it unset for the example above.

For a **remote reverse proxy**, use `--gateway /path/to/peer-certs --host <bridge-address> --port 7374` instead. Provide `bridge.crt`, `bridge.key` and the trusted `proxy.crt`. The proxy verifies the bridge certificate and presents its own client certificate. Forward only the enrolled API routes under `/api/`. Keep the bridge process and your T3 server running.

### Build for your HTTPS origin

From the full source, set the public address. Packaging also requires a package ID in your Even Hub developer namespace. Use your existing ID for updates. The checked-in ID and origin are placeholders.

```sh
pnpm install --frozen-lockfile
export T3_EVEN_ORIGIN=https://even.example.com
export T3_EVEN_PACKAGE_ID=com.yourdomain.t3even
pnpm build
```

Set `T3_EVEN_TEXT_MENUS=1` before building or packing for the G2 focus layout. Four image tiles and three text containers stay in place across screens. Swipe to highlight a session and tap to open it. For a text-only fallback, choose **Use simple text on next launch** on the phone and reopen the app. Builds without this flag start with native lists and fall back to text if a list fails to render.

To preview, add `--allow-preview` to the server command and forward `/preview/*` through the proxy **only on a trusted network**. For an installed build, skip preview and use the packaging commands below. In either case, run `pnpm pair` on the bridge host and enter the one-time code in the plugin.

### Preview on Android and G2

1. On home Wi-Fi, generate a QR from the same HTTPS origin and prefix used above.

   ```sh
   pnpm evenhub qr --url "${T3_EVEN_ORIGIN}${T3_EVEN_PATH:-}/preview/"
   ```

2. In Even Hub → profile → Developer hub → **Widget preview**, scan the QR. Keep the entire URL including the trailing slash stable. Missing settings can show **needs setup**. The initial card is labeled **Sample**.
3. Run `pnpm pair` in a private terminal on the bridge host. Open plugin settings and check **Dashboard URL**. Enter the visible uppercase code within ten minutes. Lowercase codes and pasted spaces work too. The code clears after successful pairing. Never enter your T3 sign-in code here. Tap **Pair with bridge**, wait for **Saved**, then close settings to refresh. If a storage write fails, generate a new code. A successful pairing replaces the previous enrollment for this app.
4. Choose **Add to Dashboard**. Compare counts against unsettled, unsnoozed top-level threads, expand to check ordering and long titles, then settle a thread and check the next refresh. Disconnect one linked machine and check for an offline warning while the other machines continue updating. Reconnect and verify that old alerts do not replay. Disconnect the bridge and the phone should retain the last successful display.
5. For the interactive inbox, scan the same URL in **Prototype mode**. Check a multiple-choice question and the approval handoff to T3.

**Dashboard URL** is editable. The interactive inbox uses the saved HTTPS address after successful pairing. Changing the address requires a new code. Even Hub restricts WebView requests to the origins allowed in the package. The native widget and notifications keep their packaged endpoints and separate binding. To move those too, rebuild with the new origin and path and pair again.

Widget preview never delivers notifications. Opening the preview requires access to the preview files. A Private installation includes those files locally and can fetch data on cellular.

### Package locally and test an installed Private build

With your origin, package ID and optional path exported, run `pnpm pack:private` on the bridge host. It builds the app and runs Even CLI 0.3.1 for SDK 0.0.16. It writes the personal package under `~/.config/t3-even/private/t3-even.ehpk` without uploading anything. Ordinary builds and QR previews contain no personal notification address.

The optional Even Hub listing icon can be regenerated with ImageMagick. It uses opaque 2 × 2 blocks on a transparent background.

```sh
magick -size 12x12 xc:none -fill '#F4F4F4' \
  -draw 'rectangle 0,2 4,3 rectangle 2,4 2,9 rectangle 6,2 10,3 rectangle 10,3 11,5 rectangle 7,5 10,6 rectangle 10,6 11,8 rectangle 6,8 10,9' \
  -sample 200% PNG32:icon.png
```

The widget uses a mapped POST body to keep the binding out of URLs. CLI acceptance does not establish Portal acceptance. Check the package ID in `apps/even/app.generated.json` against your developer account before any authorized upload.

The following checks require a separately authorized Private upload and physical devices. Keep the bridge and HTTPS proxy running.

1. Install through **Developer hub → In development** and launch from the phone. Check the active version. A Beta or store build can take precedence. Generate a fresh code with `pnpm pair` and pair again in the installed plugin. Switch off Wi-Fi and verify data on cellular if your gateway is reachable there. Verify that opening threads and answering a multiple-choice question still work. Check that approvals direct you to T3.
2. Accept the prompt or enable **Settings → General → Notifications → Glasses → Glasses notifications**, **Sources → Plugins → T3 Code**, and **Display → Notification pop-ups**. Exit the interactive plugin. Check for a successful widget POST and a notification POST with zero ACKs. Existing threads should stay quiet. Placement on the Dashboard is optional for alerts.
3. Trigger a new question, a tool approval and a failing run, one at a time. Leave each unresolved for at least one poll. Check the generic pop-up, then look for an ACK on the following request and no duplicate. A handoff can be acknowledged even with pop-ups disabled. With completion alerts enabled, finish two running jobs together. Check for two distinct completion IDs on successive polls, then acknowledge both.
4. Remove the Dashboard widget, leave alerts enabled and trigger a question. Repeat with the glasses disconnected and with the plugin open. The phone can still poll, but should defer acceptance until the glasses reconnect or the plugin exits. Reconnect within 15 minutes for retry. Resolve a second question before reconnecting and check that it disappears.
5. Lock the Android phone for five minutes and create a new event from T3. Record actual refresh and alert timing before unlocking. Reopen the app, check saved settings, live inbox recovery and catch-up without duplicates. Repeat after restarting the phone app, restarting G2 and restarting the bridge with a pending event. Force-quitting the app stops polling. Private builds do not establish Beta lock-screen behavior.
6. Add the widget back, disable notifications and check that widget refresh continues. Restore notifications, then test a proxy or network outage and recovery. Failed notification requests can back off to 30 minutes. Test reinstalling and pairing again with the new recipient. Check that old pending alerts do not transfer.

### What the bridge trusts

In gateway mode, plugin settings exchange a one-time code over HTTPS for two independently random credentials. The bridge stores their hashes. The plugin saves both via the Even SDK using keys scoped to this server and app. Only the widget credential goes in the native `POST /api/widget` body. The response includes counts, sync status and clipped project/thread titles. Prompts, replies and answers require the interactive credential. Reads are limited to the current glasses inbox and, when history is enabled, the selected page of sessions.

The native `POST /api/notifications` body is fixed to `{"receivedIds":[]}`. It has no slot for a custom credential. The private pack command gives this installation a random notification-only URL. The URL can be extracted from the package, so **keep the package private**. It cannot authorize inbox reads, widget requests, pairing or answers. The recipient ID must also match a prior authenticated widget request for the current enrollment. Alerts contain only a generic event type. Never distribute this build as a public or shared app.

Run `pnpm revoke` to immediately invalidate the enrolled credentials, outstanding pairing code and notification address. Rebuild Private packages to renew the notification address. Store packages only need a fresh pairing code. For a routine re-pair on the same device, `pnpm pair` alone suffices. If changing phones, revoke first.

The original direct QR mode remains separate. It accepts a bridge key. The optional local Serve integration can use `T3_EVEN_NOTIFY_USER` with a trusted loopback proxy. Public gateway mode ignores this identity header, QR keys and query-string authentication for the interactive API.

This is a single-user bridge with one active recipient. A new authenticated recipient replaces the old queue. State under `T3_EVEN_HOME` stores hashed routing and event keys, randomly generated notification IDs, event kinds and expiry times. The first successful poll after launch establishes a baseline and reconciles saved alerts. New events observed while running are retained until acknowledged, resolved, displaced by a recipient change or expired. Completions expire after 90 minutes, other alerts after 15 minutes. Questions, approvals and failures take priority over completions. The queue holds at most 64 alerts. Each poll processes up to 64 acknowledgments and offers one event, using the same ID for retries. The optional native trace logs HTTP status, ACK count and availability only.

See Even's [Widgets](https://hub.evenrealities.com/docs/build/widgets), [Notifications](https://hub.evenrealities.com/docs/build/notifications) and [Background & Lifecycle](https://hub.evenrealities.com/docs/build/background-lifecycle) guides.

## Releases and Even Hub

Use Conventional Commits on `main`. Release Please opens or updates a release PR after verification. A `feat:` changes the minor version and a `fix:` changes the patch version. Merging the release PR updates the root and both app versions, `apps/even/app.json`, the release manifest and changelog, then creates a `vX.Y.Z` tag and GitHub Release. The workflow uses the built-in token. Forks must allow Actions to create pull requests.

Every release includes `t3-even-bridge-vX.Y.Z.tar.gz` for self-hosting. The workflow publishes `ghcr.io/nsttt/t3-even:X.Y.Z` from the same commit using GitHub's built-in token. Only the latest stable GitHub Release updates the `latest` image tag. After the first push, check package visibility in GitHub Packages and make it public to allow anonymous pulls.

To also attach a store package, set **public** GitHub Actions repository variables `EVEN_STORE_PACKAGE_ID` and `EVEN_STORE_ORIGIN`, plus `EVEN_STORE_PATH` if needed. Leave them unset for bridge-only releases. To retry image publishing or add missing assets later, run **Verify and release** against the release tag. The workflow never signs into Even Hub.

To package locally, use the full tagged source with your own origin and package ID as above.

```sh
pnpm pack:store
```

This produces `apps/even/t3-even-X.Y.Z.ehpk` with the interactive inbox and widget. It omits the private notification channel. The origin and package ID are visible to anyone with the file. A store package targets one configured deployment. Do not direct the general public to a single user's bridge.

Test pairing, the widget and the inbox on the target deployment before submission. In the [Even Hub portal](https://hub.evenrealities.com/) create the listing or select the existing app, upload the matching package with a new version, and request review. For an existing app you can also upload a build from a trusted terminal after `pnpm evenhub login`.

```sh
pnpm evenhub upload "t3-even-$(node -p 'require("./apps/even/app.json").version').ehpk" \
  --package-id "$T3_EVEN_PACKAGE_ID" -m "Describe the user-visible changes here"
```

Pass the ID explicitly because the source manifest contains a placeholder. Public review and publication happen in the portal. See [Even's submission guidelines](https://hub.evenrealities.com/docs/ship/app-submission).

## Controls

| Where    | Tap                         | Swipe                 | Double tap   |
| -------- | --------------------------- | --------------------- | ------------ |
| Inbox    | Open thread                 | Move selection        | Exit the app |
| Thread   | Answer, record if enabled, or go back | Next or previous page | Back |
| Recording | Stop and transcribe | — | Discard |
| Preview | Send the displayed message | Read more | Discard |
| Queued | Choose the highlighted action | Read more or move selection | Keep queued |
| Question | Pick option                 | Move selection        | Back         |

| Thread                                                         | Question                                            | Long reply                                       |
| -------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| ![A thread with the agent's question flagged](docs/thread.png) | ![Answering an agent's question](docs/question.png) | ![A long reply split into pages](docs/reply.png) |

Inbox markers: `◆` question for you, `▲` waiting for approval, `×` failed or stopped, `●` finished, `◐` working. The inbox shows unsettled, unsnoozed top-level threads across all projects; settling a thread in T3 removes it.

### G2 focus layout

The fast inbox uses a single text update per swipe. The **Use illustrated list** button on the phone switches to larger graphical cards. The following simulator captures use sample conversations.

| Inbox | Reply to a question |
| --- | --- |
| ![A pending question in the fast inbox](docs/g2/focus.png) | ![Selecting a cache location](docs/g2/choices.png) |
| **Record while reading** | **Review before sending** |
| ![Recording in the footer of the release notes](docs/g2/record.png) | ![Reviewing a draft before sending it](docs/g2/preview.png) |

### Opening a recent alert on G2

Install the Beta build and assign **T3 Code** under **Settings → Gesture Customization → Long-press → Glasses → Custom Long-press**. Choose the left or right touchpad. After a notification, open T3 Code from the glasses menu or with this shortcut. A single waiting question opens its options. When several chats have questions, select one from **Questions**. Double-tap to return to the inbox. Approval, failure and completion alerts open the matching chat for context when it is still visible and the same run is current.

The five-minute window starts when the bridge first offers an alert to the phone. Even Hub does not report a tap or confirm that the pop-up was seen. The plugin saves the last handled alert ID on the phone so that a second launch opens the usual inbox. A phone-menu launch stays in the inbox. If the SDK omits the launch source, an untouched initial screen can follow the alert after a short delay. Regular refreshes leave your current screen alone. Dashboard cards still expand on tap and notification taps dismiss the pop-up.

### Browsing earlier sessions on G2

Set `T3_EVEN_HISTORY=1` on the bridge to enable **All sessions** at the bottom of the inbox. The enrolled phone can browse top-level conversations from the bridge host and its linked T3 environments across projects, including settled and snoozed threads. The list merges them by update time. Each row identifies its machine, and opening it fetches the reply from that machine. Link each remote environment from the bridge host in T3. A desktop client's saved connections alone do not grant the bridge access. History uses 12 rows per page and is read-only unless you enable voice messages. Select **Older** or **Newer** to change pages and **Inbox** to return to live questions. Neither QR keys nor widget credentials grant access to history. Leave the setting off to restrict access to the live inbox.

The focus layout leaves 32 pixels for the title and 27 for controls. Short replies use large lettering. Longer replies scroll inside the glasses’ eight-line reader. For content beyond the single-update budget, each swipe shifts the window one line. The simple text layout uses pages. Double-tap to return to the list. When the header says **Tap: answer**, tap to open the question and choose a response or **Back to list**. After **Answer sent**, tap to return to the same conversation. The last known messages remain visible while the conversation refreshes. If delivery fails, read the status before deciding whether to try again.

### Voice messages on a paired G2

Voice is optional. Set `T3_EVEN_VOICE=1` both when packing the glasses app and when starting the gateway bridge. Only voice-enabled packages request G2 microphone permission. Allow it in the Even app. The interactive credential can then send reviewed messages to writable chats in the inbox and the current history page. Keep that credential private. A pending inbox question still opens its answer choices.

In the focus layout, tap **Record** in a chat and wait for **Recording** in the footer. Tap again to stop, or double-tap to discard. Recording stops automatically after 60 seconds. Stopping sends the recording to your own bridge for local transcription. Cancelling a preview prevents delivery to T3. Scroll to review longer drafts, then tap once to confirm. T3 starts idle chats immediately and queues the message behind a running task. On **Queued**, tap to steer the current task with that message, or double-tap to keep it queued.

Tapping **Record** checks the live queue first. If a message is waiting, you can read it and tap **Send now (Steer)**. Swipe down through the text to **Record replacement** and tap to record again. Stop, review the new text, then tap to replace the queued text and steer with it. T3 keeps any attachments. Double-tapping before confirmation leaves the queue untouched. The original message can still start while you record. If it has started or changed, check T3 before retrying. When multiple items are queued, use **Next queued message** to select another.

Install [OpenAI Whisper](https://github.com/openai/whisper#setup) (`pip install -U openai-whisper`) and FFmpeg on the bridge host. Both `whisper` and `ffmpeg` must be on the bridge process’s PATH. The stock container does not include these tools. Run `python -c "import whisper; whisper.load_model('base')"` as the bridge user before first use to cache the multilingual base model. Language detection runs locally. No API key is required.

The bridge puts the WAV and transcript in a private temporary directory, removes it after success or failure, and expires unconfirmed drafts after ten minutes. Only a confirmed message is sent to T3.

## Limits

- **Tool approvals happen in T3.** T3's MCP API deliberately cannot approve permission requests, so the glasses only flag them with `▲`.
- Questions that need a typed answer must be answered in T3. For multi-select questions the glasses send the one option you pick.
- The interactive list has 20 slots. Widget counts cover all inbox pages. Stopped threads share the failed count, but only actual failures generate failure alerts. T3 exposes question IDs but hides approval IDs. Approval alerts rely on observed waiting transitions or a new run, so consecutive approvals within a single polling gap can look like one.

## Options

```
--t3 <url>            T3 environment origin (default: read from ~/.t3/userdata/server-runtime.json)
--host <addr>         Address to listen on (default: 0.0.0.0)
--port <n>            Port (default: 7373)
--public-host <addr>  QR address override (defaults to the default route)
--interval <s>        Seconds between T3 polls (default: 5)
--no-browser          Print the T3 sign-in link instead of opening it
--behind-proxy        Enrolled API on loopback behind a local HTTPS proxy
--container           Enrolled API on port 7374 inside the Docker network
--gateway <dir>       Enrolled API with mutual TLS for a remote proxy
--allow-preview       Serve preview files behind a restricted gateway route
--sign-in             Save a T3 session and exit
--dev                 Serve the glasses app through Vite with hot reload
```

## Development

The pnpm workspace has two apps. `apps/bridge` runs the Node server, manages pairing and talks to T3. `apps/even` owns the glasses interface, widget files, Even SDK and package commands. Both use `packages/shared` for the inbox types and display text helpers.

Run commands from the repository root. `pnpm build` uses Turborepo to build both apps. `pnpm build:bridge` stages the API-only distribution in `apps/bridge/dist`. Copy it outside the checkout before installing production dependencies. `pnpm build:even` builds the WebView and widget in `apps/even/dist`. The bridge serves those files for the QR demo and preview.

Turbo tracks the HTTPS origin, path and package ID for the Even build. Commands that handle sign-in, pairing codes, QR keys or private packages run directly so Turbo never caches their output.

```sh
pnpm dev                                   # bridge + Vite hot reload
pnpm bridge --help                         # server options
pnpm simulator "http://127.0.0.1:7373/?k=<key>"   # Even Hub simulator
pnpm test && pnpm typecheck
pnpm screenshots                           # regenerate docs/*.png from made-up threads (needs ImageMagick)
```

Opened in a normal browser with the QR link, the page shows a text preview of what the glasses display. `apps/even/src/screens.ts` and `apps/even/src/navigation.ts` hold the display and input logic. The SDK integration lives in `apps/even/src/main.ts` and `apps/even/src/pairing.ts`.
