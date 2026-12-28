import {
  ALLOWED_MESSAGE_TYPES,
  CONNECTION_STATES,
  CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES,
  MESSAGE_TYPES,
} from "../shared/constants.js";
import {
  checkHealth,
  getCategories,
  getProjects,
  getPrompts,
  validatePairingToken,
} from "./bridge-client.js";
import {
  clearCache,
  deletePairingToken,
  enforceTrustedStorageAccess,
  loadPairingToken,
  readCache,
  savePairingToken,
  writeCache,
} from "./cache-store.js";

/**
 * Maps an HTTP error status from a protected endpoint to a connection state and
 * enforces mandatory cache invalidation on 401, 403, and 423.
 *
 * @param {number} status
 * @param {string | undefined} code
 * @param {any} storageArea
 */
async function handleProtectedErrorStatus(status, code, storageArea) {
  if (status === 401) {
    await clearCache(storageArea);
    return {
      state: CONNECTION_STATES.AUTH_REJECTED,
      message: "Pairing token was rejected. Please re-pair with Prompty Desktop.",
    };
  }
  if (status === 403) {
    await clearCache(storageArea);
    return {
      state: CONNECTION_STATES.ORIGIN_REJECTED,
      message: "Extension origin is not authorized in Prompty Desktop Settings.",
    };
  }
  if (status === 423) {
    await clearCache(storageArea);
    return {
      state: CONNECTION_STATES.DESKTOP_LOCKED,
      message: "Prompty Desktop is locked. Unlock the desktop app to access prompts.",
    };
  }
  if (status === 429) {
    return {
      state: CONNECTION_STATES.RATE_LIMITED,
      message: "Too many authentication requests. Please wait a moment and try again.",
    };
  }
  if (status === 503) {
    return {
      state: CONNECTION_STATES.SNAPSHOT_UNAVAILABLE,
      message: "Prompty Desktop is still synchronizing its library snapshot.",
    };
  }
  if (code === "UPDATE_REQUIRED") {
    return {
      state: CONNECTION_STATES.UPDATE_REQUIRED,
      message: "Incompatible desktop API version. Please update Prompty.",
    };
  }
  return {
    state: CONNECTION_STATES.OFFLINE_UNAVAILABLE,
    message: "Unable to communicate with Prompty Desktop.",
  };
}

/**
 * Checks whether a tab URL is eligible for explicit user-triggered overlay injection.
 * Rejects restricted browser, extension, and Web Store pages.
 * @param {string | undefined} url
 * @returns {boolean}
 */
export function isInjectablePageUrl(url) {
  if (typeof url !== "string" || url.length === 0) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  if (/^https:\/\/chromewebstore\.google\.com(\/|$)/i.test(url)) return false;
  if (/^https:\/\/chrome\.google\.com\/webstore(\/|$)/i.test(url)) return false;
  return true;
}

/**
 * Core message handler (exported for unit testing with injected storage/fetch).
 * Security invariant: NEVER returns the pairing token in any response.
 *
 * @param {any} message
 * @param {{ storageArea?: any, fetchImpl?: typeof fetch, sender?: any, tabsApi?: any, scriptingApi?: any }} [deps]
 */
export async function handleRuntimeMessage(message, deps = {}) {
  const storageArea = deps.storageArea ?? chrome?.storage?.local;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sender = deps.sender ?? null;

  if (!message || typeof message !== "object" || !ALLOWED_MESSAGE_TYPES.has(message.type)) {
    return { ok: false, error: "Unsupported message type." };
  }

  // Content scripts (which have sender.tab) are strictly restricted to read-only library messages.
  if (sender && sender.tab && !CONTENT_SCRIPT_ALLOWED_MESSAGE_TYPES.has(message.type)) {
    return { ok: false, error: "Message type not permitted from content script." };
  }

  switch (message.type) {
    case MESSAGE_TYPES.GET_CONNECTION_STATUS:
    case MESSAGE_TYPES.REFRESH_CONNECTION: {
      const token = await loadPairingToken(storageArea);
      const cached = await readCache(storageArea);

      if (!token) {
        const health = await checkHealth(fetchImpl);
        return {
          ok: true,
          paired: false,
          state: CONNECTION_STATES.UNPAIRED,
          desktopReachable: health.ok,
          hasCache: false,
          syncedAt: null,
          snapshotVersion: null,
        };
      }

      const probe = await validatePairingToken(token, fetchImpl);
      if (probe.ok) {
        return {
          ok: true,
          paired: true,
          state: CONNECTION_STATES.CONNECTED,
          desktopReachable: true,
          hasCache: Boolean(cached),
          syncedAt: probe.data?.syncedAt ?? cached?.syncedAt ?? null,
          snapshotVersion: probe.data?.snapshotVersion ?? cached?.snapshotVersion ?? null,
          promptTotal: probe.data?.pagination?.total ?? null,
        };
      }

      // Network failure alone permits last-known-good cached data with stale/offline indicator.
      if (probe.status === 0) {
        return {
          ok: true,
          paired: true,
          state: cached
            ? CONNECTION_STATES.OFFLINE_CACHED
            : CONNECTION_STATES.OFFLINE_UNAVAILABLE,
          desktopReachable: false,
          hasCache: Boolean(cached),
          syncedAt: cached?.syncedAt ?? null,
          snapshotVersion: cached?.snapshotVersion ?? null,
          message: cached
            ? "Desktop offline — showing last-known-good cached metadata."
            : "Prompty Desktop bridge is not reachable.",
        };
      }

      const mapped = await handleProtectedErrorStatus(probe.status, probe.code, storageArea);
      const postCache = await readCache(storageArea);
      return {
        ok: true,
        paired: true,
        state: mapped.state,
        desktopReachable: true,
        hasCache: Boolean(postCache),
        syncedAt: postCache?.syncedAt ?? null,
        snapshotVersion: postCache?.snapshotVersion ?? null,
        message: mapped.message,
      };
    }

    case MESSAGE_TYPES.PAIR_EXTENSION: {
      const candidateToken = typeof message.token === "string" ? message.token.trim() : "";
      if (!candidateToken) {
        return { ok: false, state: CONNECTION_STATES.UNPAIRED, error: "Please enter a pairing token." };
      }

      const check = await validatePairingToken(candidateToken, fetchImpl);
      if (!check.ok) {
        // 503, 401, 403, 423, 429, or network error: NEVER persist token on non-200.
        if (check.status === 0) {
          return {
            ok: false,
            state: CONNECTION_STATES.OFFLINE_UNAVAILABLE,
            error: "Prompty Desktop bridge is unreachable. Start the bridge in Desktop Settings.",
          };
        }
        const mapped = await handleProtectedErrorStatus(check.status, check.code, storageArea);
        return { ok: false, state: mapped.state, error: mapped.message };
      }

      const saved = await savePairingToken(candidateToken, storageArea);
      if (!saved.ok) {
        return { ok: false, state: CONNECTION_STATES.UNPAIRED, error: saved.error };
      }

      return {
        ok: true,
        paired: true,
        state: CONNECTION_STATES.CONNECTED,
        desktopReachable: true,
        syncedAt: check.data?.syncedAt ?? null,
        snapshotVersion: check.data?.snapshotVersion ?? null,
      };
    }

    case MESSAGE_TYPES.DISCONNECT_EXTENSION: {
      await deletePairingToken(storageArea);
      await clearCache(storageArea);
      return {
        ok: true,
        paired: false,
        state: CONNECTION_STATES.UNPAIRED,
        hasCache: false,
      };
    }

    case MESSAGE_TYPES.CLEAR_CACHE: {
      await clearCache(storageArea);
      return { ok: true, hasCache: false };
    }

    case MESSAGE_TYPES.GET_PROMPTS: {
      const token = await loadPairingToken(storageArea);
      if (!token) {
        return { ok: false, state: CONNECTION_STATES.UNPAIRED, error: "Extension is not paired." };
      }

      const res = await getPrompts(token, message.params ?? {}, fetchImpl);
      if (res.ok) {
        if (!Array.isArray(res.data?.items)) {
          return { ok: false, error: "Malformed prompts response from desktop bridge." };
        }
        const existing = await readCache(storageArea);
        await writeCache(
          {
            prompts: res.data.items,
            categories: existing?.categories ?? [],
            subcategories: existing?.subcategories ?? [],
            projects: existing?.projects ?? [],
            snapshotVersion: res.data?.snapshotVersion ?? null,
            syncedAt: res.data?.syncedAt ?? null,
          },
          storageArea
        );
        return { ok: true, cached: false, data: res.data };
      }

      if (res.status === 0) {
        const cached = await readCache(storageArea);
        if (cached) {
          return {
            ok: true,
            cached: true,
            state: CONNECTION_STATES.OFFLINE_CACHED,
            data: {
              items: cached.prompts,
              snapshotVersion: cached.snapshotVersion,
              syncedAt: cached.syncedAt,
            },
          };
        }
        return {
          ok: false,
          state: CONNECTION_STATES.OFFLINE_UNAVAILABLE,
          error: "Desktop unavailable and no cached prompts found.",
        };
      }

      const mapped = await handleProtectedErrorStatus(res.status, res.code, storageArea);
      return { ok: false, state: mapped.state, error: mapped.message };
    }

    case MESSAGE_TYPES.GET_CATEGORIES: {
      const token = await loadPairingToken(storageArea);
      if (!token) {
        return { ok: false, state: CONNECTION_STATES.UNPAIRED, error: "Extension is not paired." };
      }
      const res = await getCategories(token, fetchImpl);
      if (res.ok) {
        if (
          !Array.isArray(res.data?.categories) ||
          (res.data?.subcategories !== undefined && !Array.isArray(res.data?.subcategories))
        ) {
          return { ok: false, error: "Malformed categories response from desktop bridge." };
        }
        const existing = await readCache(storageArea);
        const subcategories = Array.isArray(res.data?.subcategories) ? res.data.subcategories : [];
        await writeCache(
          {
            prompts: existing?.prompts ?? [],
            categories: res.data.categories,
            subcategories,
            projects: existing?.projects ?? [],
            snapshotVersion: res.data?.snapshotVersion ?? existing?.snapshotVersion ?? null,
            syncedAt: res.data?.syncedAt ?? existing?.syncedAt ?? null,
          },
          storageArea
        );
        return { ok: true, cached: false, data: { ...res.data, subcategories } };
      }
      if (res.status === 0) {
        const cached = await readCache(storageArea);
        if (cached) {
          return {
            ok: true,
            cached: true,
            state: CONNECTION_STATES.OFFLINE_CACHED,
            data: {
              categories: cached.categories,
              subcategories: cached.subcategories ?? [],
            },
          };
        }
        return { ok: false, state: CONNECTION_STATES.OFFLINE_UNAVAILABLE, error: "Desktop unavailable." };
      }
      const mapped = await handleProtectedErrorStatus(res.status, res.code, storageArea);
      return { ok: false, state: mapped.state, error: mapped.message };
    }

    case MESSAGE_TYPES.GET_PROJECTS: {
      const token = await loadPairingToken(storageArea);
      if (!token) {
        return { ok: false, state: CONNECTION_STATES.UNPAIRED, error: "Extension is not paired." };
      }
      const res = await getProjects(token, fetchImpl);
      if (res.ok) {
        if (!Array.isArray(res.data?.projects)) {
          return { ok: false, error: "Malformed projects response from desktop bridge." };
        }
        const existing = await readCache(storageArea);
        await writeCache(
          {
            prompts: existing?.prompts ?? [],
            categories: existing?.categories ?? [],
            subcategories: existing?.subcategories ?? [],
            projects: res.data.projects,
            snapshotVersion: res.data?.snapshotVersion ?? existing?.snapshotVersion ?? null,
            syncedAt: res.data?.syncedAt ?? existing?.syncedAt ?? null,
          },
          storageArea
        );
        return { ok: true, cached: false, data: res.data };
      }
      if (res.status === 0) {
        const cached = await readCache(storageArea);
        if (cached) {
          return { ok: true, cached: true, state: CONNECTION_STATES.OFFLINE_CACHED, data: { projects: cached.projects } };
        }
        return { ok: false, state: CONNECTION_STATES.OFFLINE_UNAVAILABLE, error: "Desktop unavailable." };
      }
      const mapped = await handleProtectedErrorStatus(res.status, res.code, storageArea);
      return { ok: false, state: mapped.state, error: mapped.message };
    }

    case MESSAGE_TYPES.OPEN_FLOATING_OVERLAY: {
      const tabsApi = deps.tabsApi ?? chrome?.tabs;
      const scriptingApi = deps.scriptingApi ?? chrome?.scripting;
      if (!tabsApi || !scriptingApi) {
        return { ok: false, error: "Browser scripting API is unavailable." };
      }
      try {
        const tabs = await tabsApi.query({ active: true, currentWindow: true });
        const tab = Array.isArray(tabs) ? tabs[0] : null;
        if (!tab || typeof tab.id !== "number") {
          return { ok: false, error: "No active browser tab found." };
        }
        if (!isInjectablePageUrl(tab.url)) {
          return {
            ok: false,
            error: "Floating overlay cannot open on restricted browser pages. Use the popup instead.",
          };
        }
        await scriptingApi.executeScript({
          target: { tabId: tab.id },
          files: ["src/content/editor-adapters.js", "src/content/overlay.js"],
        });
        return { ok: true, tabId: tab.id };
      } catch {
        return {
          ok: false,
          error: "Could not open floating overlay on this page. Use the popup instead.",
        };
      }
    }

    default:
      return { ok: false, error: "Unsupported message type." };
  }
}

// Register Chrome MV3 lifecycle & message listeners only when running inside Chrome
if (typeof chrome !== "undefined" && chrome.runtime) {
  chrome.runtime.onInstalled?.addListener(() => {
    void enforceTrustedStorageAccess();
  });

  chrome.runtime.onStartup?.addListener(() => {
    void enforceTrustedStorageAccess();
  });

  chrome.runtime.onMessage?.addListener((message, sender, sendResponse) => {
    void handleRuntimeMessage(message, { sender }).then(sendResponse);
    return true;
  });
}
