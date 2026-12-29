import { checkBridgeHealth } from "./protocol.js";
import { loadSettings, saveSettings, type TransportMode } from "./storage.js";

export function formatExtensionOrigin(runtimeId: string, runtimeBaseUrl?: string): string {
  if (runtimeBaseUrl) {
    try {
      return new URL(runtimeBaseUrl).origin;
    } catch {
      // Fallback below
    }
  }
  return runtimeId ? `chrome-extension://${runtimeId}` : "";
}

function setStatus(el: HTMLElement, message: string, kind: "idle" | "ok" | "err" = "idle"): void {
  el.textContent = message;
  el.className = "status";
  if (kind === "ok") el.classList.add("status--ok");
  if (kind === "err") el.classList.add("status--err");
}

function setBadge(badge: HTMLElement, text: string, kind: "ok" | "warn" | "err"): void {
  badge.textContent = text;
  badge.className = `badge badge--${kind}`;
}

export async function initOptions(): Promise<void> {
  const form = document.getElementById("settings-form") as HTMLFormElement | null;
  const portInput = document.getElementById("port-input") as HTMLInputElement | null;
  const tokenInput = document.getElementById("token-input") as HTMLInputElement | null;
  const modeSelect = document.getElementById("mode-select") as HTMLSelectElement | null;
  const extOriginInput = document.getElementById("ext-origin") as HTMLInputElement | null;
  const extIdEl = document.getElementById("ext-id");
  const btnCopyOrigin = document.getElementById("btn-copy-origin") as HTMLButtonElement | null;
  const btnToggleToken = document.getElementById("btn-toggle-token") as HTMLButtonElement | null;
  const btnTest = document.getElementById("btn-test") as HTMLButtonElement | null;
  const statusEl = document.getElementById("status");
  const connBadge = document.getElementById("conn-badge");

  if (
    !form ||
    !portInput ||
    !tokenInput ||
    !modeSelect ||
    !extOriginInput ||
    !extIdEl ||
    !btnCopyOrigin ||
    !btnToggleToken ||
    !btnTest ||
    !statusEl ||
    !connBadge
  ) {
    return;
  }

  const runtimeId = typeof chrome !== "undefined" ? chrome.runtime?.id ?? "" : "";
  const runtimeUrl =
    typeof chrome !== "undefined" && chrome.runtime?.getURL
      ? chrome.runtime.getURL("")
      : undefined;
  const origin = formatExtensionOrigin(runtimeId, runtimeUrl);

  extIdEl.textContent = runtimeId || "(unavailable)";
  extOriginInput.value = origin;

  const settings = await loadSettings();
  portInput.value = String(settings.port);
  tokenInput.value = settings.token;
  modeSelect.value = settings.transportMode;

  btnCopyOrigin.addEventListener("click", async () => {
    if (!origin) return;
    try {
      await navigator.clipboard.writeText(origin);
      setStatus(statusEl, "Copied extension origin to clipboard", "ok");
    } catch {
      extOriginInput.select();
      setStatus(statusEl, "Select and copy the extension origin above", "idle");
    }
  });

  btnToggleToken.addEventListener("click", () => {
    const showing = tokenInput.type === "text";
    tokenInput.type = showing ? "password" : "text";
    btnToggleToken.textContent = showing ? "Show" : "Hide";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const port = Number.parseInt(portInput.value, 10);
      const saved = await saveSettings({
        port,
        token: tokenInput.value,
        transportMode: modeSelect.value as TransportMode,
      });
      portInput.value = String(saved.port);
      tokenInput.value = saved.token;
      setStatus(statusEl, "Settings saved", "ok");
    } catch (err) {
      setStatus(statusEl, err instanceof Error ? err.message : String(err), "err");
    }
  });

  btnTest.addEventListener("click", async () => {
    const port = Number.parseInt(portInput.value, 10);
    setStatus(statusEl, "Checking Desktop bridge…", "idle");
    const result = await checkBridgeHealth({ port, token: tokenInput.value });
    if (result.ok) {
      const ver = result.version ? ` (v${result.version})` : "";
      setBadge(connBadge, `Connected${ver}`, "ok");
      setStatus(statusEl, `Connected to http://127.0.0.1:${port}/ext/v1/health${ver}`, "ok");
    } else {
      setBadge(connBadge, "Unreachable", "err");
      setStatus(statusEl, result.error ?? "Could not reach Desktop bridge", "err");
    }
  });
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    void initOptions();
  });
}
