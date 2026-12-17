import {
  BRIDGE_BASE_URL,
  BRIDGE_REQUEST_TIMEOUT_MS,
  SUPPORTED_API_MAJOR,
} from "../shared/constants.js";

/**
 * @typedef {Object} BridgeResult
 * @property {boolean} ok
 * @property {number} status - HTTP status code, or 0 for network/timeout error
 * @property {string} [code] - Normalized error code
 * @property {string} [message] - Safe user-readable error message
 * @property {any} [data] - Parsed JSON payload on success
 */

/**
 * Verifies that the desktop bridge apiVersion is compatible with major version 1.x.
 * @param {unknown} apiVersion
 * @returns {boolean}
 */
export function isCompatibleApiVersion(apiVersion) {
  if (typeof apiVersion !== "string") return false;
  return apiVersion === `${SUPPORTED_API_MAJOR}.0` || apiVersion.startsWith(`${SUPPORTED_API_MAJOR}.`);
}

/**
 * Performs a fixed-origin GET request against the local Prompty desktop bridge.
 * Never accepts arbitrary URLs or non-GET methods; never logs Bearer tokens.
 *
 * @param {string} path - Relative path starting with "/"
 * @param {string | null} token - Bearer token (background-only)
 * @param {typeof fetch} [fetchImpl] - Optional fetch override for unit tests
 * @returns {Promise<BridgeResult>}
 */
async function bridgeGet(path, token, fetchImpl = fetch) {
  if (typeof path !== "string" || !path.startsWith("/")) {
    return { ok: false, status: 0, code: "INVALID_PATH", message: "Invalid bridge path." };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BRIDGE_REQUEST_TIMEOUT_MS);

  /** @type {Record<string, string>} */
  const headers = { Accept: "application/json" };
  if (typeof token === "string" && token.length > 0) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const response = await fetchImpl(`${BRIDGE_BASE_URL}${path}`, {
      method: "GET",
      headers,
      signal: controller.signal,
      cache: "no-store",
    });

    let parsed = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }

    if (response.ok) {
      if (!parsed || !isCompatibleApiVersion(parsed.apiVersion)) {
        return {
          ok: false,
          status: response.status,
          code: "UPDATE_REQUIRED",
          message: "Desktop API version is incompatible. Please update Prompty.",
        };
      }
      return { ok: true, status: response.status, data: parsed };
    }

    const errorCode =
      parsed && parsed.error && typeof parsed.error.code === "string"
        ? parsed.error.code
        : `HTTP_${response.status}`;

    const safeMessage =
      parsed && parsed.error && typeof parsed.error.message === "string"
        ? parsed.error.message
        : "Desktop bridge rejected the request.";

    return {
      ok: false,
      status: response.status,
      code: errorCode,
      message: safeMessage,
    };
  } catch (err) {
    const isTimeout = err && typeof err === "object" && err.name === "AbortError";
    return {
      ok: false,
      status: 0,
      code: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
      message: isTimeout
        ? "Desktop bridge request timed out."
        : "Prompty desktop bridge is unreachable.",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/** @param {typeof fetch} [fetchImpl] */
export async function checkHealth(fetchImpl = fetch) {
  return bridgeGet("/health", null, fetchImpl);
}

/**
 * Validates a candidate pairing token against GET /api/v1/prompts?limit=1.
 * Only HTTP 200 with a compatible apiVersion is accepted as valid pairing.
 *
 * @param {string} token
 * @param {typeof fetch} [fetchImpl]
 */
export async function validatePairingToken(token, fetchImpl = fetch) {
  if (typeof token !== "string" || token.trim().length === 0) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_TOKEN",
      message: "Pairing token cannot be empty.",
    };
  }
  return bridgeGet("/prompts?limit=1", token.trim(), fetchImpl);
}

/**
 * @param {string} token
 * @param {{ search?: string, categoryId?: string, projectId?: string, favorite?: boolean, limit?: number, offset?: number }} [params]
 * @param {typeof fetch} [fetchImpl]
 */
export async function getPrompts(token, params = {}, fetchImpl = fetch) {
  const qs = new URLSearchParams();
  if (typeof params.search === "string" && params.search.trim().length > 0) {
    qs.set("search", params.search.trim());
  }
  if (typeof params.categoryId === "string" && params.categoryId.trim().length > 0) {
    qs.set("categoryId", params.categoryId.trim());
  }
  if (typeof params.projectId === "string" && params.projectId.trim().length > 0) {
    qs.set("projectId", params.projectId.trim());
  }
  if (typeof params.favorite === "boolean") {
    qs.set("favorite", String(params.favorite));
  }
  if (typeof params.limit === "number" && Number.isInteger(params.limit)) {
    qs.set("limit", String(params.limit));
  }
  if (typeof params.offset === "number" && Number.isInteger(params.offset)) {
    qs.set("offset", String(params.offset));
  }
  const suffix = qs.toString();
  return bridgeGet(suffix ? `/prompts?${suffix}` : "/prompts", token, fetchImpl);
}

/** @param {string} token @param {typeof fetch} [fetchImpl] */
export async function getCategories(token, fetchImpl = fetch) {
  return bridgeGet("/categories", token, fetchImpl);
}

/** @param {string} token @param {typeof fetch} [fetchImpl] */
export async function getProjects(token, fetchImpl = fetch) {
  return bridgeGet("/projects", token, fetchImpl);
}
