import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BridgeError,
  DEFAULT_BRIDGE_PORT,
  MAX_BODY_BYTES,
  buildMagpieDeepLink,
  checkBridgeHealth,
  sendToBridge,
  validateHttpUrl,
} from "../src/protocol.js";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  type StorageBackend,
} from "../src/storage.js";
import {
  MENU_IDS,
  initBackground,
  registerContextMenus,
  type BackgroundChromeApi,
  type DispatchRequest,
  type DispatchResponse,
} from "../src/background.js";

describe("protocol: deep links", () => {
  it("builds magpie://scrape, crawl, and research links for valid inputs", () => {
    expect(buildMagpieDeepLink("scrape", "https://example.com/articles?id=1&ref=top")).toBe(
      "magpie://scrape?url=https%3A%2F%2Fexample.com%2Farticles%3Fid%3D1%26ref%3Dtop",
    );
    expect(buildMagpieDeepLink("crawl", "http://localhost:8080/docs")).toBe(
      "magpie://crawl?url=http%3A%2F%2Flocalhost%3A8080%2Fdocs",
    );
    expect(buildMagpieDeepLink("research", "rust async runtimes comparison")).toBe(
      "magpie://research?q=rust%20async%20runtimes%20comparison",
    );
  });

  it("refuses dangerous or non-http(s) URL schemes", () => {
    const blocked = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "chrome://extensions",
      "chrome-extension://abcdef/popup.html",
      "about:blank",
      "data:text/html,<script>alert(1)</script>",
      "ftp://files.example.com/data.csv",
      "",
      "   ",
      "https://example.com/\ninjected",
    ];

    for (const bad of blocked) {
      expect(() => buildMagpieDeepLink("scrape", bad), `scrape should reject ${bad}`).toThrow();
      expect(() => buildMagpieDeepLink("crawl", bad), `crawl should reject ${bad}`).toThrow();
      expect(() => validateHttpUrl(bad), `validateHttpUrl should reject ${bad}`).toThrow();
    }
  });

  it("refuses empty or control-char research queries and overly long deep links", () => {
    expect(() => buildMagpieDeepLink("research", "")).toThrow();
    expect(() => buildMagpieDeepLink("research", "   ")).toThrow();
    expect(() => buildMagpieDeepLink("research", "hello\x00world")).toThrow();
    expect(() =>
      buildMagpieDeepLink("scrape", `https://example.com/${"a".repeat(4200)}`),
    ).toThrow(/length/i);
  });
});

describe("protocol: loopback bridge client", () => {
  it("exposes expected constants", () => {
    expect(DEFAULT_BRIDGE_PORT).toBe(47822);
    expect(MAX_BODY_BYTES).toBe(4 * 1024 * 1024);
  });

  it("rejects DOM payloads exceeding 4 MiB before making any HTTP request", async () => {
    let called = false;
    const mockFetch: typeof fetch = async () => {
      called = true;
      return new Response("ok", { status: 200 });
    };

    const hugeHtml = "x".repeat(MAX_BODY_BYTES + 1024);
    await expect(
      sendToBridge(
        { port: 47822, token: "secret-token" },
        {
          action: "dom",
          url: "https://example.com/page",
          html: hugeHtml,
          title: "Huge",
        },
        mockFetch,
      ),
    ).rejects.toMatchObject({
      name: "BridgeError",
      code: "PAYLOAD_TOO_LARGE",
    });

    expect(called).toBe(false);
  });

  it("sends exact Authorization header and JSON payload over real loopback HTTP and handles CORS/PNA & 401/403", async () => {
    const PAIRED_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    const EXPECTED_TOKEN = "magpie-pair-token-123";
    const received: Array<{
      method: string | undefined;
      url: string | undefined;
      auth: string | undefined;
      contentType: string | undefined;
      body: string;
    }> = [];

    const server = http.createServer((req, res) => {
      const origin = req.headers.origin;
      const isPaired = !origin || origin === PAIRED_ORIGIN;

      if (req.method === "OPTIONS") {
        if (!isPaired) {
          res.writeHead(403);
          res.end();
          return;
        }
        res.writeHead(204, {
          "Access-Control-Allow-Origin": PAIRED_ORIGIN,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Allow-Private-Network": "true",
        });
        res.end();
        return;
      }

      if (!isPaired) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "origin not paired" }));
        return;
      }

      if (req.url === "/ext/v1/health" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, version: "1.3.0" }));
        return;
      }

      if (req.url === "/ext/v1/ingest" && req.method === "POST") {
        if (req.headers.authorization !== `Bearer ${EXPECTED_TOKEN}`) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }

        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          received.push({
            method: req.method,
            url: req.url,
            auth: req.headers.authorization,
            contentType: req.headers["content-type"],
            body,
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, queued: true }));
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      // 1. OPTIONS CORS + Chrome PNA preflight check (paired vs unpaired)
      const okPreflight = await fetch(`http://127.0.0.1:${port}/ext/v1/ingest`, {
        method: "OPTIONS",
        headers: {
          Origin: PAIRED_ORIGIN,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Authorization, Content-Type",
          "Access-Control-Request-Private-Network": "true",
        },
      });
      expect(okPreflight.status).toBe(204);
      expect(okPreflight.headers.get("access-control-allow-origin")).toBe(PAIRED_ORIGIN);
      expect(okPreflight.headers.get("access-control-allow-headers")).toBe(
        "Authorization, Content-Type",
      );
      expect(okPreflight.headers.get("access-control-allow-private-network")).toBe("true");

      const badPreflight = await fetch(`http://127.0.0.1:${port}/ext/v1/ingest`, {
        method: "OPTIONS",
        headers: { Origin: "https://evil.test" },
      });
      expect(badPreflight.status).toBe(403);
      expect(badPreflight.headers.get("access-control-allow-origin")).toBeNull();

      // 2. Health check
      const health = await checkBridgeHealth({ port, token: EXPECTED_TOKEN });
      expect(health.ok).toBe(true);
      expect(health.status).toBe(200);

      // 3. Valid POST /ext/v1/ingest with DOM payload
      const res = await sendToBridge(
        { port, token: EXPECTED_TOKEN },
        {
          action: "dom",
          url: "https://example.com/post",
          html: "<article><h1>Hello</h1></article>",
          title: "Hello",
        },
      );
      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect(received).toHaveLength(1);
      expect(received[0]?.auth).toBe(`Bearer ${EXPECTED_TOKEN}`);
      expect(received[0]?.contentType).toBe("application/json");
      expect(JSON.parse(received[0]?.body ?? "{}")).toEqual({
        action: "dom",
        url: "https://example.com/post",
        html: "<article><h1>Hello</h1></article>",
        title: "Hello",
      });

      // 4. 401 unauthorized token handling
      await expect(
        sendToBridge(
          { port, token: "wrong-token" },
          { action: "scrape", url: "https://example.com" },
        ),
      ).rejects.toSatisfy((err: unknown) => err instanceof BridgeError && err.status === 401);

      // 5. 403 forbidden origin handling
      const unpairedFetch: typeof fetch = (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("Origin", "chrome-extension://unpaired-id");
        return fetch(input, { ...init, headers });
      };
      await expect(
        sendToBridge(
          { port, token: EXPECTED_TOKEN },
          { action: "scrape", url: "https://example.com" },
          unpairedFetch,
        ),
      ).rejects.toSatisfy((err: unknown) => err instanceof BridgeError && err.status === 403);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});

function createMemoryStorage(initial: Record<string, unknown> = {}): StorageBackend {
  const store = { ...initial };
  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        if (key in store) {
          out[key] = store[key];
        }
      }
      return out;
    },
    async set(items) {
      Object.assign(store, items);
    },
  };
}

describe("storage: extension settings", () => {
  it("loads defaults when storage is empty or contains invalid values", async () => {
    expect(await loadSettings(createMemoryStorage())).toEqual(DEFAULT_SETTINGS);
    expect(
      await loadSettings(
        createMemoryStorage({ port: 99999, token: 42, transportMode: "invalid" }),
      ),
    ).toEqual(DEFAULT_SETTINGS);
  });

  it("persists and reloads valid settings and rejects invalid ports", async () => {
    const backend = createMemoryStorage();
    const saved = await saveSettings(
      { port: 48000, token: "  tok-abc  ", transportMode: "bridge" },
      backend,
    );
    expect(saved).toEqual({
      port: 48000,
      token: "tok-abc",
      transportMode: "bridge",
    });
    expect(await loadSettings(backend)).toEqual(saved);

    await expect(saveSettings({ port: 0 }, backend)).rejects.toThrow(/port/i);
    await expect(saveSettings({ port: 70000 }, backend)).rejects.toThrow(/port/i);
  });
});

describe("background: context menus and message dispatch", () => {
  function createMockChrome(initialSettings: Record<string, unknown> = {}) {
    const createdMenus: chrome.contextMenus.CreateProperties[] = [];
    const openedUrls: string[] = [];
    const storage = createMemoryStorage(initialSettings);

    let onInstalledListener: (() => void) | undefined;
    let onClickedListener:
      | ((info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => void | Promise<void>)
      | undefined;
    let onMessageListener:
      | ((
          message: DispatchRequest,
          sender: chrome.runtime.MessageSender,
          sendResponse: (response: DispatchResponse) => void,
        ) => boolean | void)
      | undefined;

    const chromeApi: BackgroundChromeApi = {
      contextMenus: {
        removeAll: (cb?: () => void) => {
          createdMenus.length = 0;
          cb?.();
        },
        create: (props) => {
          createdMenus.push(props);
          return props.id ?? "";
        },
        onClicked: {
          addListener: (fn) => {
            onClickedListener = fn;
          },
        },
      },
      runtime: {
        onInstalled: {
          addListener: (fn) => {
            onInstalledListener = fn;
          },
        },
        onMessage: {
          addListener: (fn) => {
            onMessageListener = fn;
          },
        },
      },
      scripting: {
        executeScript: async <T,>() => [
          {
            result: {
              html: "<section>Selected content</section>",
              title: "Captured Page",
              url: "https://example.com/article",
              isSelection: true,
            } as unknown as T,
          },
        ],
      },
      tabs: {
        create: async ({ url }) => {
          if (url) openedUrls.push(url);
          return { id: 99 } as chrome.tabs.Tab;
        },
      },
      storage: {
        local: storage,
      },
    };

    return {
      chromeApi,
      createdMenus,
      openedUrls,
      triggerInstalled: () => onInstalledListener?.(),
      triggerMenuClick: (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) =>
        onClickedListener?.(info, tab),
      sendMessage: (msg: DispatchRequest) =>
        new Promise<DispatchResponse>((resolve) => {
          onMessageListener?.(msg, {} as chrome.runtime.MessageSender, resolve);
        }),
    };
  }

  it("registers the three required context menu items on install", () => {
    const mock = createMockChrome();
    registerContextMenus(mock.chromeApi);

    expect(mock.createdMenus.map((m) => ({ id: m.id, title: m.title }))).toEqual([
      { id: MENU_IDS.SCRAPE, title: "Send Page to Magpie (Scrape)" },
      { id: MENU_IDS.CRAWL, title: "Send Page to Magpie (Crawl)" },
      { id: MENU_IDS.DOM, title: "Send Selection to Magpie (DOM)" },
    ]);
  });

  it("opens magpie:// deep link on Scrape context menu click when in deeplink/auto without token", async () => {
    const mock = createMockChrome({ transportMode: "auto", token: "" });
    initBackground(mock.chromeApi);
    mock.triggerInstalled();

    await mock.triggerMenuClick(
      {
        menuItemId: MENU_IDS.SCRAPE,
        editable: false,
        pageUrl: "https://example.com/news",
      },
      { id: 7, url: "https://example.com/news" } as chrome.tabs.Tab,
    );

    expect(mock.openedUrls).toEqual([
      "magpie://scrape?url=https%3A%2F%2Fexample.com%2Fnews",
    ]);
  });

  it("captures rendered DOM via chrome.scripting.executeScript and POSTs to bridge on DOM menu click", async () => {
    const requests: Array<{ url: string; auth: string | null; body: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(input),
        auth: headers.get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const mock = createMockChrome({
      port: 47822,
      token: "pair-tok-xyz",
      transportMode: "bridge",
    });
    initBackground(mock.chromeApi, mockFetch);

    const response = await mock.sendMessage({
      type: "MAGPIE_DISPATCH",
      action: "dom",
      tabId: 12,
      url: "https://example.com/article",
      title: "Article",
    });

    expect(response.ok).toBe(true);
    expect(response.transport).toBe("bridge");
    expect(requests).toEqual([
      {
        url: "http://127.0.0.1:47822/ext/v1/ingest",
        auth: "Bearer pair-tok-xyz",
        body: {
          action: "dom",
          url: "https://example.com/article",
          html: "<section>Selected content</section>",
          title: "Captured Page",
        },
      },
    ]);
  });
});

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORBIDDEN_PERMS = new Set([
  "<all_urls>",
  "http://*/*",
  "https://*/*",
  "*://*/*",
  "tabs",
  "webRequest",
  "cookies",
]);

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (/\.(ts|js|html|css|json)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("manifest & privacy invariants (Chrome + Firefox MV3)", () => {
  it("validates dist/chrome/manifest.json and dist/firefox/manifest.json", () => {
    const chromePath = path.join(REPO_ROOT, "dist", "chrome", "manifest.json");
    const firefoxPath = path.join(REPO_ROOT, "dist", "firefox", "manifest.json");

    expect(fs.existsSync(chromePath), "dist/chrome/manifest.json must exist (run pnpm build)").toBe(
      true,
    );
    expect(
      fs.existsSync(firefoxPath),
      "dist/firefox/manifest.json must exist (run pnpm build)",
    ).toBe(true);

    const chromeManifest = JSON.parse(fs.readFileSync(chromePath, "utf8")) as Record<
      string,
      unknown
    >;
    const firefoxManifest = JSON.parse(fs.readFileSync(firefoxPath, "utf8")) as Record<
      string,
      unknown
    >;

    for (const [label, manifest] of [
      ["chrome", chromeManifest],
      ["firefox", firefoxManifest],
    ] as const) {
      expect(manifest.manifest_version, `${label} manifest_version`).toBe(3);

      const perms = (manifest.permissions ?? []) as string[];
      const hostPerms = (manifest.host_permissions ?? []) as string[];

      expect(perms, `${label} permissions`).toEqual(
        expect.arrayContaining(["activeTab", "contextMenus", "storage", "scripting"]),
      );
      for (const perm of [...perms, ...hostPerms]) {
        expect(FORBIDDEN_PERMS.has(perm), `${label} must not request ${perm}`).toBe(false);
      }

      expect(hostPerms, `${label} host_permissions`).toEqual(["http://127.0.0.1/*"]);
    }

    const gecko = (
      firefoxManifest.browser_specific_settings as
        | { gecko?: { id?: string; strict_min_version?: string } }
        | undefined
    )?.gecko;
    expect(gecko?.id).toBe("magpie-ext@motherlodelab.com");
    expect(gecko?.strict_min_version).toBe("121.0");
  });

  it("contains zero telemetry or non-loopback remote URLs in src/ and dist/", () => {
    const dirsToScan = [
      path.join(REPO_ROOT, "src"),
      path.join(REPO_ROOT, "dist", "chrome"),
      path.join(REPO_ROOT, "dist", "firefox"),
    ];

    const urlRe = /https?:\/\/[^\s"'`)<>]+/g;
    const allowedPrefix = "http://127.0.0.1";

    for (const dir of dirsToScan) {
      expect(fs.existsSync(dir), `${dir} should exist`).toBe(true);
      for (const file of walkFiles(dir)) {
        const content = fs.readFileSync(file, "utf8");
        const matches = content.match(urlRe) ?? [];
        for (const match of matches) {
          // Allow scheme documentation literals like "http://" or "https://" with no host,
          // and strictly allow loopback http://127.0.0.1* only.
          if (match === "http://" || match === "https://") {
            continue;
          }
          expect(
            match.startsWith(allowedPrefix),
            `Unexpected remote/telemetry URL "${match}" in ${path.relative(REPO_ROOT, file)}`,
          ).toBe(true);
        }
      }
    }
  });
});

describe("pre-publish hygiene (LICENSE & AMO source archive)", () => {
  it("ships an MIT LICENSE file for Motherlode Lab", () => {
    const licensePath = path.join(REPO_ROOT, "LICENSE");
    expect(fs.existsSync(licensePath), "LICENSE must exist at repo root").toBe(true);
    const content = fs.readFileSync(licensePath, "utf8");
    expect(content).toContain("MIT License");
    expect(content).toContain("Copyright (c) 2026-2027 Motherlode Lab");
    expect(content).toContain("Permission is hereby granted, free of charge");
  });

  it("pack:source builds dist/magpie-ext-source.zip with required sources and zero node_modules/dist/.git", () => {
    const scriptPath = path.join(REPO_ROOT, "scripts", "pack-source.mjs");
    expect(fs.existsSync(scriptPath), "scripts/pack-source.mjs must exist").toBe(true);

    execFileSync(process.execPath, [scriptPath], { cwd: REPO_ROOT, stdio: "pipe" });

    const zipPath = path.join(REPO_ROOT, "dist", "magpie-ext-source.zip");
    expect(fs.existsSync(zipPath), "dist/magpie-ext-source.zip must be created").toBe(true);

    const listing = execFileSync("unzip", ["-Z1", zipPath], { encoding: "utf8" })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    expect(listing.some((entry) => entry.startsWith("src/"))).toBe(true);
    expect(listing.some((entry) => entry.startsWith("scripts/"))).toBe(true);
    expect(listing.some((entry) => entry.startsWith("assets/"))).toBe(true);
    expect(listing).toContain("manifest.chrome.json");
    expect(listing).toContain("package.json");
    expect(listing).toContain("pnpm-lock.yaml");
    expect(listing).toContain("pnpm-workspace.yaml");
    expect(listing).toContain("tsconfig.json");
    expect(listing).toContain("README.md");
    expect(listing).toContain("LICENSE");

    for (const entry of listing) {
      expect(entry.startsWith("node_modules/"), `unexpected node_modules entry: ${entry}`).toBe(
        false,
      );
      expect(entry.startsWith("dist/"), `unexpected dist entry: ${entry}`).toBe(false);
      expect(entry.startsWith(".git/"), `unexpected .git entry: ${entry}`).toBe(false);
    }
  });
});
