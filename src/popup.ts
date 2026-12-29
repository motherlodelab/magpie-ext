import type { DispatchRequest, DispatchResponse } from "./background.js";
import { checkBridgeHealth, validateHttpUrl } from "./protocol.js";
import { loadSettings } from "./storage.js";

interface ActiveTabInfo {
  id?: number;
  url: string;
  title: string;
  supported: boolean;
}

function setStatus(el: HTMLElement, message: string, kind: "idle" | "ok" | "err" = "idle"): void {
  el.textContent = message;
  el.className = "status";
  if (kind === "ok") el.classList.add("status--ok");
  if (kind === "err") el.classList.add("status--err");
}

function setHealthBadge(
  badge: HTMLElement,
  text: string,
  kind: "ok" | "warn" | "err",
): void {
  badge.textContent = text;
  badge.className = `badge badge--${kind}`;
}

async function queryActiveTab(): Promise<ActiveTabInfo> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  const url = tab?.url ?? "";
  const title = tab?.title ?? "";

  let supported = false;
  if (url) {
    try {
      validateHttpUrl(url);
      supported = true;
    } catch {
      supported = false;
    }
  }

  return { id: tab?.id, url, title, supported };
}

async function sendDispatch(req: DispatchRequest): Promise<DispatchResponse> {
  return chrome.runtime.sendMessage(req) as Promise<DispatchResponse>;
}

export async function initPopup(): Promise<void> {
  const healthBadge = document.getElementById("health-badge");
  const tabUrlEl = document.getElementById("tab-url");
  const statusEl = document.getElementById("status");
  const researchInput = document.getElementById("research-input") as HTMLInputElement | null;
  const btnScrape = document.getElementById("btn-scrape") as HTMLButtonElement | null;
  const btnCrawl = document.getElementById("btn-crawl") as HTMLButtonElement | null;
  const btnDom = document.getElementById("btn-dom") as HTMLButtonElement | null;
  const btnResearch = document.getElementById("btn-research") as HTMLButtonElement | null;
  const btnOptions = document.getElementById("btn-options") as HTMLButtonElement | null;

  if (
    !healthBadge ||
    !tabUrlEl ||
    !statusEl ||
    !researchInput ||
    !btnScrape ||
    !btnCrawl ||
    !btnDom ||
    !btnResearch ||
    !btnOptions
  ) {
    return;
  }

  btnOptions.addEventListener("click", () => {
    void chrome.runtime.openOptionsPage();
  });

  const [tab, settings] = await Promise.all([queryActiveTab(), loadSettings()]);

  if (tab.supported) {
    tabUrlEl.textContent = tab.url;
    if (!researchInput.value) {
      researchInput.value = tab.title || tab.url;
    }
  } else {
    tabUrlEl.textContent = tab.url
      ? `Unsupported page (${tab.url.split(":")[0]}://)`
      : "No active web page";
    btnScrape.disabled = true;
    btnCrawl.disabled = true;
    btnDom.disabled = true;
  }

  const health = await checkBridgeHealth({
    port: settings.port,
    token: settings.token,
    timeoutMs: 2500,
  });

  if (health.ok) {
    const label = health.version ? `Bridge v${health.version}` : "Bridge connected";
    setHealthBadge(healthBadge, label, "ok");
  } else if (!settings.token) {
    setHealthBadge(healthBadge, "Deep link mode", "warn");
  } else {
    setHealthBadge(healthBadge, "Bridge offline", "err");
  }

  const runAction = async (req: DispatchRequest, label: string): Promise<void> => {
    setStatus(statusEl, `${label}…`, "idle");
    const res = await sendDispatch(req);
    if (res.ok) {
      const via = res.transport === "bridge" ? "via Desktop bridge" : "via magpie://";
      const extra = res.isSelection ? " (selection)" : "";
      setStatus(statusEl, `Sent ${via}${extra}`, "ok");
    } else {
      setStatus(statusEl, res.error ?? "Failed to send to Magpie Desktop", "err");
    }
  };

  btnScrape.addEventListener("click", () => {
    void runAction(
      { type: "MAGPIE_DISPATCH", action: "scrape", url: tab.url, title: tab.title },
      "Sending Scrape",
    );
  });

  btnCrawl.addEventListener("click", () => {
    void runAction(
      { type: "MAGPIE_DISPATCH", action: "crawl", url: tab.url, title: tab.title },
      "Sending Crawl",
    );
  });

  btnDom.addEventListener("click", () => {
    void runAction(
      {
        type: "MAGPIE_DISPATCH",
        action: "dom",
        tabId: tab.id,
        url: tab.url,
        title: tab.title,
      },
      "Capturing DOM",
    );
  });

  btnResearch.addEventListener("click", () => {
    const query = researchInput.value.trim();
    if (!query) {
      setStatus(statusEl, "Enter a research query first", "err");
      return;
    }
    void runAction(
      { type: "MAGPIE_DISPATCH", action: "research", query, title: tab.title },
      "Sending Research",
    );
  });
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    void initPopup();
  });
}
