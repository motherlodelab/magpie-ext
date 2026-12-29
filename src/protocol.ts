export const DEFAULT_BRIDGE_PORT = 47822;
export const MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB
export const MAX_DEEPLINK_BYTES = 4096;
export const DEFAULT_TIMEOUT_MS = 5000;

export type DeepLinkAction = "scrape" | "crawl" | "research";
export type IngestAction = "scrape" | "crawl" | "research" | "dom";

export interface IngestPayload {
  action: IngestAction;
  url: string;
  html?: string;
  title?: string;
}

export interface BridgeConfig {
  port: number;
  token: string;
  timeoutMs?: number;
}

export interface BridgeHealthResult {
  ok: boolean;
  status: number;
  version?: string;
  error?: string;
}

export interface BridgeIngestResult {
  ok: boolean;
  status: number;
  body?: unknown;
}

export type BridgeErrorCode =
  | "INVALID_URL"
  | "INVALID_PORT"
  | "MISSING_TOKEN"
  | "INVALID_PAYLOAD"
  | "PAYLOAD_TOO_LARGE"
  | "HTTP_ERROR"
  | "NETWORK_ERROR";

export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly status?: number;

  constructor(code: BridgeErrorCode, message: string, status?: number) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.status = status;
  }
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ALLOWED_INGEST_ACTIONS: ReadonlySet<IngestAction> = new Set([
  "scrape",
  "crawl",
  "research",
  "dom",
]);

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function validateHttpUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(raw)) {
    throw new BridgeError("INVALID_URL", "URL must be a non-empty http:// or https:// URL without control characters");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BridgeError("INVALID_URL", `Malformed URL: ${trimmed}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BridgeError(
      "INVALID_URL",
      `Unsupported URL scheme "${parsed.protocol}"; only http:// and https:// are allowed`,
    );
  }

  return parsed;
}

export function validateBridgePort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new BridgeError("INVALID_PORT", `Bridge port must be an integer between 1 and 65535 (got ${port})`);
  }
  return port;
}

export function buildMagpieDeepLink(action: DeepLinkAction, targetOrQuery: string): string {
  let deepLink: string;

  if (action === "research") {
    const trimmed = targetOrQuery.trim();
    if (!trimmed || CONTROL_CHAR_RE.test(targetOrQuery)) {
      throw new BridgeError(
        "INVALID_PAYLOAD",
        "Research query must be non-empty and free of control characters",
      );
    }
    deepLink = `magpie://research?q=${encodeURIComponent(trimmed)}`;
  } else if (action === "scrape" || action === "crawl") {
    const parsed = validateHttpUrl(targetOrQuery);
    deepLink = `magpie://${action}?url=${encodeURIComponent(parsed.href)}`;
  } else {
    throw new BridgeError("INVALID_PAYLOAD", `Unsupported deep link action: ${String(action)}`);
  }

  if (utf8ByteLength(deepLink) > MAX_DEEPLINK_BYTES) {
    throw new BridgeError(
      "PAYLOAD_TOO_LARGE",
      `Deep link exceeds maximum length of ${MAX_DEEPLINK_BYTES} bytes`,
    );
  }

  return deepLink;
}

export function bridgeBaseUrl(port: number): string {
  const validPort = validateBridgePort(port);
  return `http://127.0.0.1:${validPort}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new BridgeError("NETWORK_ERROR", `Unable to reach Magpie Desktop bridge: ${detail}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkBridgeHealth(
  config: Pick<BridgeConfig, "port" | "token" | "timeoutMs">,
  fetchImpl: typeof fetch = fetch,
): Promise<BridgeHealthResult> {
  const base = bridgeBaseUrl(config.port);
  const headers: Record<string, string> = {};
  const trimmedToken = config.token.trim();
  if (trimmedToken) {
    headers["Authorization"] = `Bearer ${trimmedToken}`;
  }

  try {
    const res = await fetchWithTimeout(
      `${base}/ext/v1/health`,
      { method: "GET", headers },
      config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      fetchImpl,
    );

    let version: string | undefined;
    try {
      const data = (await res.json()) as { version?: unknown };
      if (typeof data?.version === "string") {
        version = data.version;
      }
    } catch {
      // Non-JSON health body is still acceptable if status is 2xx.
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        version,
        error: `Desktop bridge returned HTTP ${res.status}`,
      };
    }

    return { ok: true, status: res.status, version };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendToBridge(
  config: BridgeConfig,
  payload: IngestPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<BridgeIngestResult> {
  const base = bridgeBaseUrl(config.port);
  const token = config.token.trim();
  if (!token) {
    throw new BridgeError(
      "MISSING_TOKEN",
      "Bridge pairing token is required. Configure it in Extension Options.",
    );
  }

  if (!ALLOWED_INGEST_ACTIONS.has(payload.action)) {
    throw new BridgeError("INVALID_PAYLOAD", `Unsupported ingest action: ${String(payload.action)}`);
  }

  let normalizedUrl: string;
  if (payload.action === "research") {
    const trimmed = payload.url.trim();
    if (!trimmed || CONTROL_CHAR_RE.test(payload.url)) {
      throw new BridgeError(
        "INVALID_PAYLOAD",
        "Research query must be non-empty and free of control characters",
      );
    }
    normalizedUrl = trimmed;
  } else {
    normalizedUrl = validateHttpUrl(payload.url).href;
  }

  const wirePayload: IngestPayload = {
    action: payload.action,
    url: normalizedUrl,
    ...(payload.html !== undefined ? { html: payload.html } : {}),
    ...(payload.title !== undefined ? { title: payload.title } : {}),
  };

  const body = JSON.stringify(wirePayload);
  const byteLen = utf8ByteLength(body);
  if (byteLen > MAX_BODY_BYTES) {
    throw new BridgeError(
      "PAYLOAD_TOO_LARGE",
      `Payload size (${byteLen} bytes) exceeds maximum allowed ${MAX_BODY_BYTES} bytes (4 MiB)`,
    );
  }

  const res = await fetchWithTimeout(
    `${base}/ext/v1/ingest`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body,
    },
    config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    fetchImpl,
  );

  let parsedBody: unknown;
  try {
    parsedBody = await res.json();
  } catch {
    parsedBody = undefined;
  }

  if (!res.ok) {
    const serverMsg =
      typeof parsedBody === "object" &&
      parsedBody !== null &&
      "error" in parsedBody &&
      typeof (parsedBody as { error?: unknown }).error === "string"
        ? (parsedBody as { error: string }).error
        : res.statusText || `HTTP ${res.status}`;
    throw new BridgeError(
      "HTTP_ERROR",
      `Desktop bridge rejected request (${res.status}): ${serverMsg}`,
      res.status,
    );
  }

  return { ok: true, status: res.status, body: parsedBody };
}
