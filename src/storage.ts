import { DEFAULT_BRIDGE_PORT, validateBridgePort } from "./protocol.js";

export type TransportMode = "auto" | "deeplink" | "bridge";

export interface ExtensionSettings {
  port: number;
  token: string;
  transportMode: TransportMode;
}

export interface StorageBackend {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  port: DEFAULT_BRIDGE_PORT,
  token: "",
  transportMode: "auto",
};

const STORAGE_KEYS = ["port", "token", "transportMode"];
const VALID_MODES: ReadonlySet<string> = new Set<TransportMode>([
  "auto",
  "deeplink",
  "bridge",
]);

function defaultStorageBackend(): StorageBackend {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    throw new Error("chrome.storage.local is unavailable in this environment");
  }
  return {
    get: (keys) => chrome.storage.local.get(keys),
    set: (items) => chrome.storage.local.set(items),
  };
}

function isTransportMode(value: unknown): value is TransportMode {
  return typeof value === "string" && VALID_MODES.has(value);
}

export async function loadSettings(
  backend: StorageBackend = defaultStorageBackend(),
): Promise<ExtensionSettings> {
  const raw = await backend.get(STORAGE_KEYS);

  let port = DEFAULT_SETTINGS.port;
  if (typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535) {
    port = raw.port;
  }

  const token = typeof raw.token === "string" ? raw.token.trim() : DEFAULT_SETTINGS.token;
  const transportMode = isTransportMode(raw.transportMode)
    ? raw.transportMode
    : DEFAULT_SETTINGS.transportMode;

  return { port, token, transportMode };
}

export async function saveSettings(
  partial: Partial<ExtensionSettings>,
  backend: StorageBackend = defaultStorageBackend(),
): Promise<ExtensionSettings> {
  const current = await loadSettings(backend);

  const nextPort =
    partial.port !== undefined ? validateBridgePort(partial.port) : current.port;
  const nextToken =
    partial.token !== undefined ? partial.token.trim() : current.token;

  let nextMode = current.transportMode;
  if (partial.transportMode !== undefined) {
    if (!isTransportMode(partial.transportMode)) {
      throw new Error(`Invalid transportMode: ${String(partial.transportMode)}`);
    }
    nextMode = partial.transportMode;
  }

  const next: ExtensionSettings = {
    port: nextPort,
    token: nextToken,
    transportMode: nextMode,
  };

  await backend.set({
    port: next.port,
    token: next.token,
    transportMode: next.transportMode,
  });

  return next;
}
