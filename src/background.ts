import {
  BridgeError,
  buildMagpieDeepLink,
  sendToBridge,
  type DeepLinkAction,
  type IngestAction,
} from "./protocol.js";
import { loadSettings, type StorageBackend } from "./storage.js";

export const MENU_IDS = {
  SCRAPE: "magpie-send-scrape",
  CRAWL: "magpie-send-crawl",
  DOM: "magpie-send-dom",
} as const;

export interface CapturedDOM {
  html: string;
  title: string;
  url: string;
  isSelection: boolean;
}

export interface DispatchRequest {
  type: "MAGPIE_DISPATCH";
  action: IngestAction;
  url?: string;
  query?: string;
  title?: string;
  html?: string;
  tabId?: number;
}

export interface DispatchResponse {
  ok: boolean;
  transport?: "bridge" | "deeplink";
  deepLink?: string;
  isSelection?: boolean;
  error?: string;
}

export interface BackgroundChromeApi {
  contextMenus: {
    removeAll(callback?: () => void): void;
    create(createProperties: chrome.contextMenus.CreateProperties): string | number;
    onClicked: {
      addListener(
        callback: (
          info: chrome.contextMenus.OnClickData,
          tab?: chrome.tabs.Tab,
        ) => void | Promise<void>,
      ): void;
    };
  };
  runtime: {
    onInstalled: {
      addListener(callback: () => void): void;
    };
    onMessage: {
      addListener(
        callback: (
          message: DispatchRequest,
          sender: chrome.runtime.MessageSender,
          sendResponse: (response: DispatchResponse) => void,
        ) => boolean | void,
      ): void;
    };
  };
  scripting: {
    executeScript<T>(injection: {
      target: { tabId: number };
      func: () => T;
    }): Promise<Array<{ result?: T }>>;
  };
  tabs: {
    create(createProperties: { url?: string }): Promise<chrome.tabs.Tab>;
  };
  storage: {
    local: StorageBackend;
  };
}

/**
 * Executed in the active tab via chrome.scripting.executeScript.
 * Must stay self-contained (no outer-scope references).
 */
export function extractSelectionOrDocument(): CapturedDOM {
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
    const container = document.createElement("div");
    for (let i = 0; i < selection.rangeCount; i += 1) {
      container.appendChild(selection.getRangeAt(i).cloneContents());
    }
    const html = container.innerHTML.trim();
    if (html.length > 0) {
      return {
        html,
        title: document.title || "",
        url: window.location.href,
        isSelection: true,
      };
    }
  }

  return {
    html: document.documentElement ? document.documentElement.outerHTML : "",
    title: document.title || "",
    url: window.location.href,
    isSelection: false,
  };
}

export function registerContextMenus(chromeApi: BackgroundChromeApi): void {
  chromeApi.contextMenus.removeAll(() => {
    chromeApi.contextMenus.create({
      id: MENU_IDS.SCRAPE,
      title: "Send Page to Magpie (Scrape)",
      contexts: ["page", "link"],
    });
    chromeApi.contextMenus.create({
      id: MENU_IDS.CRAWL,
      title: "Send Page to Magpie (Crawl)",
      contexts: ["page", "link"],
    });
    chromeApi.contextMenus.create({
      id: MENU_IDS.DOM,
      title: "Send Selection to Magpie (DOM)",
      contexts: ["page", "selection"],
    });
  });
}

async function captureTabDOM(
  tabId: number,
  chromeApi: BackgroundChromeApi,
): Promise<CapturedDOM> {
  const results = await chromeApi.scripting.executeScript({
    target: { tabId },
    func: extractSelectionOrDocument,
  });
  const first = results[0]?.result;
  if (!first || typeof first.html !== "string") {
    throw new Error("Unable to read rendered DOM from active tab");
  }
  return first;
}

async function openDeepLink(
  action: DeepLinkAction,
  targetOrQuery: string,
  chromeApi: BackgroundChromeApi,
): Promise<DispatchResponse> {
  const deepLink = buildMagpieDeepLink(action, targetOrQuery);
  await chromeApi.tabs.create({ url: deepLink });
  return { ok: true, transport: "deeplink", deepLink };
}

export async function dispatchToMagpie(
  req: DispatchRequest,
  chromeApi: BackgroundChromeApi,
  fetchImpl: typeof fetch = fetch,
): Promise<DispatchResponse> {
  try {
    const settings = await loadSettings(chromeApi.storage.local);

    if (req.action === "dom") {
      let html = req.html;
      let url = req.url ?? "";
      let title = req.title;
      let isSelection = false;

      if (html === undefined) {
        if (typeof req.tabId !== "number") {
          return { ok: false, error: "Active tab ID is required to capture DOM" };
        }
        const captured = await captureTabDOM(req.tabId, chromeApi);
        html = captured.html;
        url = captured.url || url;
        title = captured.title || title;
        isSelection = captured.isSelection;
      }

      await sendToBridge(
        { port: settings.port, token: settings.token },
        { action: "dom", url, html, title },
        fetchImpl,
      );
      return { ok: true, transport: "bridge", isSelection };
    }

    const target = req.action === "research" ? (req.query ?? req.url ?? "") : (req.url ?? "");

    if (settings.transportMode === "deeplink") {
      return await openDeepLink(req.action, target, chromeApi);
    }

    if (settings.transportMode === "bridge") {
      await sendToBridge(
        { port: settings.port, token: settings.token },
        { action: req.action, url: target, title: req.title },
        fetchImpl,
      );
      return { ok: true, transport: "bridge" };
    }

    // transportMode === "auto": use bridge when paired, fallback to magpie:// deep link if offline.
    if (settings.token.trim().length > 0) {
      try {
        await sendToBridge(
          { port: settings.port, token: settings.token },
          { action: req.action, url: target, title: req.title },
          fetchImpl,
        );
        return { ok: true, transport: "bridge" };
      } catch (err) {
        if (!(err instanceof BridgeError) || err.code !== "NETWORK_ERROR") {
          throw err;
        }
      }
    }

    return await openDeepLink(req.action, target, chromeApi);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function initBackground(
  chromeApi: BackgroundChromeApi,
  fetchImpl: typeof fetch = fetch,
): void {
  chromeApi.runtime.onInstalled.addListener(() => {
    registerContextMenus(chromeApi);
  });

  chromeApi.contextMenus.onClicked.addListener(async (info, tab) => {
    const targetUrl = info.linkUrl || info.pageUrl || tab?.url || "";
    if (info.menuItemId === MENU_IDS.SCRAPE) {
      await dispatchToMagpie(
        { type: "MAGPIE_DISPATCH", action: "scrape", url: targetUrl, title: tab?.title },
        chromeApi,
        fetchImpl,
      );
    } else if (info.menuItemId === MENU_IDS.CRAWL) {
      await dispatchToMagpie(
        { type: "MAGPIE_DISPATCH", action: "crawl", url: targetUrl, title: tab?.title },
        chromeApi,
        fetchImpl,
      );
    } else if (info.menuItemId === MENU_IDS.DOM) {
      await dispatchToMagpie(
        {
          type: "MAGPIE_DISPATCH",
          action: "dom",
          url: targetUrl,
          title: tab?.title,
          tabId: tab?.id,
        },
        chromeApi,
        fetchImpl,
      );
    }
  });

  chromeApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== "MAGPIE_DISPATCH") {
      return false;
    }
    void dispatchToMagpie(message, chromeApi, fetchImpl).then(sendResponse);
    return true;
  });
}

if (
  typeof chrome !== "undefined" &&
  chrome.runtime?.onInstalled &&
  chrome.contextMenus?.onClicked &&
  chrome.storage?.local
) {
  initBackground(chrome as unknown as BackgroundChromeApi);
}
