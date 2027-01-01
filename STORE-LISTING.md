# Send to Magpie — Chrome Web Store & Firefox AMO Submission Packet (`v0.1.0`)

Ready-to-paste metadata, permission justifications, privacy declarations, and Firefox AMO source-build instructions for publishing **Send to Magpie** (`magpie-ext`).

---

## 1. Store Listing Metadata

- **Extension Name:** `Send to Magpie`
- **Version:** `0.1.0`
- **License:** MIT
- **Homepage / Website:** `https://magpiescraper.com`
- **Source Repository:** `https://github.com/motherlodelab/magpie-ext`
- **Support URL:** `https://magpiescraper.com/contact/`
- **Privacy Policy URL:** `https://magpiescraper.com/privacy/`
- **Firefox Gecko Add-on ID:** `magpie-ext@motherlodelab.com` (`strict_min_version: "121.0"`)
- **Suggested Category:** Developer Tools / Productivity

### Short Description (≤ 132 characters — 119 chars)

```text
Send pages, crawls, research queries, and rendered DOM selections to Magpie Desktop. Zero telemetry, activeTab only.
```

### Detailed Description

```text
Send to Magpie is the official companion browser extension for Magpie Desktop, the local-first web scraping and research workbench.

With one click from the toolbar popup or right-click context menu, hand off the active tab or a highlighted DOM selection directly to Magpie Desktop running on your machine:

• Scrape Page — send the active http(s) URL to Magpie Desktop for clean Markdown or structured extraction.
• Crawl Site — start a Magpie Desktop site crawl seeded from the current page or link.
• Research Query — send a research topic directly to Magpie Desktop's multi-source research workflow.
• Send Rendered Selection / DOM — capture the highlighted selection (or full rendered document when nothing is selected) in the active tab and send it to Magpie Desktop's authenticated loopback bridge.

Dual local-only transport:
1. Deep links (`magpie://scrape`, `magpie://crawl`, `magpie://research`) work immediately with Magpie Desktop even when the HTTP bridge is off.
2. Opt-in Loopback Bridge (`http://127.0.0.1:<port>/ext/v1/health` and `POST /ext/v1/ingest`) uses an explicit one-time pairing flow (Desktop port, default 47822 + Bearer token + paired extension origin) and enforces a 4 MiB payload cap.

Privacy & Security by Design:
• Zero telemetry, zero analytics, zero remote servers — no network request ever leaves 127.0.0.1.
• Minimal permissions — never requests `<all_urls>`, `tabs`, `cookies`, or `webRequest`.
• Refuses `file://`, `javascript:`, `chrome://`, `about:`, `data:`, and other non-http(s) URL schemes before dispatch.
• Open source (MIT).
```

---

## 2. Single-Purpose Statement (Chrome Web Store)

```text
Send the user's explicitly chosen active browser tab URL, research query, or rendered DOM selection to their local Magpie Desktop application via a `magpie://` deep link or an authenticated `http://127.0.0.1` loopback bridge.
```

---

## 3. Permission Justifications

All permissions requested in `manifest.chrome.json` (and the generated Firefox MV3 `manifest.json`):

| Permission / Host | Why It Is Needed |
| --- | --- |
| `activeTab` | Grants temporary, user-invoked access to the current tab's URL, title, and DOM strictly when the user clicks the extension toolbar icon or selects a "Send to Magpie" context menu item. Eliminates any need for `<all_urls>` or persistent `tabs` access. |
| `contextMenus` | Registers three right-click menu items (`Send Page to Magpie (Scrape)`, `Send Page to Magpie (Crawl)`, `Send Selection to Magpie (DOM)`) so users can dispatch pages, links, or selections without opening the popup. |
| `storage` | Persists the user's local bridge preferences in `chrome.storage.local`: loopback port (default `47822`), user-entered pairing Bearer token, and transport mode (`auto`, `deeplink`, or `bridge`). Data never leaves the browser profile. |
| `scripting` | Executes a self-contained, user-initiated function (`extractSelectionOrDocument`) in the active tab via `chrome.scripting.executeScript` solely when the user triggers **Send Selection / DOM** to read the selected HTML (or rendered `documentElement.outerHTML`). No remote code is ever fetched or executed. |
| `host_permissions`: `http://127.0.0.1/*` | Allows the extension popup, options page, and background service worker to check health (`GET /ext/v1/health`) and send explicitly dispatched payloads (`POST /ext/v1/ingest`) exclusively to the user's local Magpie Desktop loopback server on `127.0.0.1`. No external domain is ever contacted. |

**Explicitly NOT requested:** `<all_urls>`, `http://*/*`, `https://*/*`, `tabs`, `cookies`, `webRequest`, `history`, or `nativeMessaging`.

---

## 4. Privacy & Data-Use Declaration (CWS & AMO)

- **Privacy Policy URL:** `https://magpiescraper.com/privacy/`
- **Telemetry / Analytics:** **None.** Zero crash reporting, zero usage analytics, zero third-party SDKs, and zero outbound network requests to any non-loopback address (enforced by automated tests in `tests/extension.test.ts`).
- **Data Handling:**
  - Does this extension collect, transmit, or sell user data to the developer or any third party? **No.**
  - What data is processed locally? When explicitly triggered by the user, the active tab's `http(s)` URL, page title, optional research query, or rendered DOM/selection HTML (capped at 4 MiB) is handed directly to the user's own local Magpie Desktop process via `magpie://` or `http://127.0.0.1:<port>`.
  - Settings (`port`, `token`, `transportMode`) are stored locally in `chrome.storage.local` only.
- **Remote Code:** **No.** All JavaScript is bundled at build time via `esbuild` from the audited TypeScript sources in `src/`.

---

## 5. Screenshots & Store Assets Checklist (Operator)

- Extension icons already bundled in `assets/icons/`: `icon16.png`, `icon48.png`, `icon128.png`.
- Chrome Web Store screenshots (`1280×800` PNG/JPEG, at least 1 required):
  1. Extension popup open on a sample article page showing **Desktop Connected**, **Scrape**, **Crawl**, **Research**, and **Send Selection / DOM**.
  2. Extension Options page showing Extension Origin copy control, loopback port (`47822`), pairing token field, and **Test Connection** success state.
  3. Right-click context menu showing the three **Send to Magpie** entries.

---

## 6. Firefox AMO Source-Code Build Instructions (Reviewer Notes)

Because the extension bundles TypeScript sources in `src/` with `esbuild`, upload `dist/magpie-ext-source.zip` alongside `dist/magpie-ext-firefox.zip` and paste the following into the AMO "Notes to Reviewer / Source Code" field:

```text
Environment:
- OS: Linux / macOS / Windows
- Node.js: >= 20.x (tested on Node 20/22)
- Package manager: pnpm (pinned via pnpm-lock.yaml)

Build steps from the unpacked source archive (`magpie-ext-source.zip`):
1. pnpm install --frozen-lockfile
2. pnpm run build
3. pnpm run validate:manifest

Output:
- The built Firefox MV3 extension is generated at `dist/firefox/`.
- `dist/firefox/` is deterministic and byte-for-byte identical to the contents of `magpie-ext-firefox.zip`.
- `esbuild` bundles `src/background.ts`, `src/popup.ts`, and `src/options.ts` with `minify: false` and `format: "esm"` so reviewer inspection of the output JS is straightforward.
```
