import { AdminApiError, type ApiErrorKind } from "../types/api.ts";

export const DEFAULT_API_TIMEOUT_MS = 10_000;

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  bearerToken?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ApiClientConfig {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  defaultTimeoutMs?: number;
}

export function resolveApiBaseUrl(raw?: string): string {
  const value = (raw ?? "http://127.0.0.1:8080").trim();
  return value.replace(/\/+$/, "");
}

function classifyHttpStatus(status: number): ApiErrorKind {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500) return "SERVER_ERROR";
  return "HTTP_ERROR";
}

function safeHttpMessage(kind: ApiErrorKind, serverMessage?: string): string {
  if (kind === "UNAUTHORIZED") return "Authentication required to access this endpoint.";
  if (kind === "FORBIDDEN") return "Permission denied by backend RBAC policy.";
  if (kind === "NOT_FOUND") return "Requested backend endpoint was not found.";
  if (kind === "RATE_LIMITED") return "Too many requests. Please wait before retrying.";
  if (kind === "SERVER_ERROR") return "Backend service encountered an internal error.";
  return serverMessage || "Backend request failed.";
}

export class AdminApiClient {
  public readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultTimeoutMs: number;

  constructor(config: ApiClientConfig) {
    this.baseUrl = resolveApiBaseUrl(config.baseUrl);
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  }

  public async request<T>(
    options: ApiRequestOptions,
    validateData: (data: unknown) => T | null
  ): Promise<{ data: T; requestId: string }> {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    let timedOut = false;

    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });

    const headers: Record<string, string> = {
      Accept: "application/json",
      "Cache-Control": "no-store",
    };
    if (options.bearerToken) {
      headers.Authorization = `Bearer ${options.bearerToken}`;
    }

    const url = `${this.baseUrl}${options.path.startsWith("/") ? options.path : `/${options.path}`}`;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: options.method ?? "GET",
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new AdminApiError({
          kind: "TIMEOUT",
          message: `Request timed out after ${timeoutMs}ms.`,
        });
      }
      throw new AdminApiError({
        kind: "NETWORK_ERROR",
        message:
          err instanceof Error && err.name === "AbortError"
            ? "Request was cancelled."
            : "Unable to reach the Prompty Admin backend.",
      });
    } finally {
      clearTimeout(timeoutId);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      if (!response.ok) {
        const kind = classifyHttpStatus(response.status);
        throw new AdminApiError({
          kind,
          statusCode: response.status,
          message: safeHttpMessage(kind),
        });
      }
      throw new AdminApiError({
        kind: "INVALID_JSON",
        statusCode: response.status,
        message: "Backend returned invalid JSON.",
      });
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new AdminApiError({
        kind: "INVALID_SCHEMA",
        statusCode: response.status,
        message: "Backend returned an unexpected response envelope.",
      });
    }

    const envelope = parsed as Record<string, unknown>;
    const requestId = typeof envelope.requestId === "string" ? envelope.requestId : "unknown";

    if (!response.ok || envelope.ok !== true) {
      const kind = classifyHttpStatus(response.status);
      const errObj =
        envelope.error && typeof envelope.error === "object"
          ? (envelope.error as Record<string, unknown>)
          : undefined;
      const code = typeof errObj?.code === "string" ? errObj.code : undefined;
      const serverMsg = typeof errObj?.message === "string" ? errObj.message : undefined;
      throw new AdminApiError({
        kind: response.ok ? "INVALID_SCHEMA" : kind,
        statusCode: response.status,
        code,
        requestId,
        message: response.ok ? "Backend returned an error envelope." : safeHttpMessage(kind, serverMsg),
      });
    }

    const validated = validateData(envelope.data);
    if (validated === null) {
      throw new AdminApiError({
        kind: "INVALID_SCHEMA",
        statusCode: response.status,
        requestId,
        message: "Backend response payload did not match expected schema.",
      });
    }

    return { data: validated, requestId };
  }
}

export function createDefaultApiClient(): AdminApiClient {
  const envUrl =
    typeof import.meta !== "undefined" && import.meta.env
      ? (import.meta.env.VITE_ADMIN_API_BASE_URL as string | undefined)
      : undefined;
  return new AdminApiClient({
    baseUrl: resolveApiBaseUrl(envUrl),
  });
}
