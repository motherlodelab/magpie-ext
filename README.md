# Send to Magpie (`magpie-ext`)

Manifest V3 browser extension for **Chrome, Brave, and Firefox** that sends active tabs, research queries, and rendered DOM selections directly to **Magpie Desktop**.

## Privacy & Security Guarantees

- **Zero telemetry, zero analytics, zero remote servers.** No network request ever leaves `127.0.0.1`.
- **Minimal permissions — never `<all_urls>`.**
  - `permissions`: `["activeTab", "contextMenus", "storage", "scripting"]`
  - `host_permissions`: `["http://127.0.0.1/*"]` only.
- **Strict URL scheme validation:** refuses `file://`, `javascript:`, `chrome://`, `about:`, `data:`, and non-`http(s)` schemes before dispatching.
- **Authenticated loopback bridge:** rendered DOM sends require an explicit one-time pairing (Desktop loopback port + Bearer token + paired `chrome-extension://<id>` / `moz-extension://<uuid>` origin) and enforce a **4 MiB** client-side payload cap.

## Features

- **Popup UI:** displays active tab URL, Desktop bridge health status, and one-click actions for **Scrape**, **Crawl**, **Research**, and **Send Rendered Selection / DOM**.
- **Context Menus:**
  - *Send Page to Magpie (Scrape)*
  - *Send Page to Magpie (Crawl)*
  - *Send Selection to Magpie (DOM)*
- **Dual Transport:**
  - `magpie://` custom URL scheme deep links (`scrape`, `crawl`, `research`) — works even when the HTTP bridge is disabled.
  - Opt-in loopback bridge (`http://127.0.0.1:<port>/ext/v1/health` and `POST /ext/v1/ingest`) for rendered DOM selection/page capture and background sends.

## Build & Test

Requires Node.js 20+ and `pnpm`.

```bash
pnpm install
pnpm run typecheck
pnpm run build      # outputs dist/chrome/ and dist/firefox/ + validates MV3 manifests
pnpm test           # runs vitest unit, loopback HTTP smoke, and manifest/privacy tests
pnpm run pack       # creates dist/magpie-ext-chrome.zip and dist/magpie-ext-firefox.zip
```

## Install Locally

### Chrome / Brave / Edge (Chromium MV3)
1. Run `pnpm run build`.
2. Open `chrome://extensions` (or `brave://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select `dist/chrome/`.

### Firefox (121+ MV3)
1. Run `pnpm run build`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `dist/firefox/manifest.json`.
   - Firefox Gecko ID: `magpie-ext@motherlodelab.com` (`strict_min_version: "121.0"`).

## Pairing with Magpie Desktop

1. Open the extension's **Options** page (via the **Options** link in the popup).
2. Copy the displayed **Extension Origin** (e.g., `chrome-extension://<id>` or `moz-extension://<uuid>`).
3. In **Magpie Desktop → Settings → Integrations**, enable the **Browser Extension Bridge**, paste the Extension Origin, and copy the generated Bearer token (and port, default `47822`).
4. Paste the Bearer token into the extension **Options** page, click **Save Settings**, and click **Test Connection** to verify `/ext/v1/health`.
