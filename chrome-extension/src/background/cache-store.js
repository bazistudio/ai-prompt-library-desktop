import { CACHE_SCHEMA_VERSION, STORAGE_KEYS } from "../shared/constants.js";

/**
 * @typedef {Object} LibraryCache
 * @property {number} cacheSchemaVersion
 * @property {number | null} snapshotVersion
 * @property {number | null} syncedAt
 * @property {Array<any>} prompts
 * @property {Array<any>} categories
 * @property {Array<any>} [subcategories]
 * @property {Array<any>} projects
 */

/**
 * Explicitly restricts chrome.storage.local to TRUSTED_CONTEXTS so content scripts
 * cannot read pairing credentials or cached library data.
 * Fails closed if setAccessLevel is unavailable or throws.
 *
 * @param {any} [storageArea]
 * @returns {Promise<boolean>}
 */
export async function enforceTrustedStorageAccess(storageArea = chrome?.storage?.local) {
  if (!storageArea || typeof storageArea.setAccessLevel !== "function") {
    return false;
  }
  try {
    await storageArea.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Stores the pairing token in chrome.storage.local ONLY after restricting access to TRUSTED_CONTEXTS.
 * Never stores tokens in cache objects or chrome.storage.sync.
 *
 * @param {string} token
 * @param {any} [storageArea]
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function savePairingToken(token, storageArea = chrome?.storage?.local) {
  const restricted = await enforceTrustedStorageAccess(storageArea);
  if (!restricted) {
    return {
      ok: false,
      error: "Browser storage could not be restricted to trusted contexts.",
    };
  }
  try {
    await storageArea.set({ [STORAGE_KEYS.PAIRING_TOKEN]: token });
    return { ok: true };
  } catch {
    return { ok: false, error: "Failed to persist pairing token." };
  }
}

/**
 * Reads the stored pairing token (background-only).
 * @param {any} [storageArea]
 * @returns {Promise<string | null>}
 */
export async function loadPairingToken(storageArea = chrome?.storage?.local) {
  if (!storageArea || typeof storageArea.get !== "function") return null;
  try {
    const result = await storageArea.get(STORAGE_KEYS.PAIRING_TOKEN);
    const val = result?.[STORAGE_KEYS.PAIRING_TOKEN];
    return typeof val === "string" && val.length > 0 ? val : null;
  } catch {
    return null;
  }
}

/**
 * Removes the stored pairing token.
 * @param {any} [storageArea]
 */
export async function deletePairingToken(storageArea = chrome?.storage?.local) {
  if (!storageArea || typeof storageArea.remove !== "function") return;
  try {
    await storageArea.remove(STORAGE_KEYS.PAIRING_TOKEN);
  } catch {
    // Ignore storage removal errors on disconnect
  }
}

/**
 * Validates that a cache object matches the strict schema and contains no token/secret fields.
 * @param {any} candidate
 * @returns {candidate is LibraryCache}
 */
export function isValidLibraryCache(candidate) {
  if (!candidate || typeof candidate !== "object") return false;
  if (candidate.cacheSchemaVersion !== CACHE_SCHEMA_VERSION) return false;
  if ("token" in candidate || "pairingToken" in candidate || "authorization" in candidate) {
    return false;
  }
  if (!Array.isArray(candidate.prompts)) return false;
  if (!Array.isArray(candidate.categories)) return false;
  if (candidate.subcategories !== undefined && !Array.isArray(candidate.subcategories)) return false;
  if (!Array.isArray(candidate.projects)) return false;
  if (candidate.snapshotVersion !== null && typeof candidate.snapshotVersion !== "number") {
    return false;
  }
  if (candidate.syncedAt !== null && typeof candidate.syncedAt !== "number") {
    return false;
  }
  return true;
}

/**
 * Reads and validates the non-authoritative last-known-good library cache.
 * @param {any} [storageArea]
 * @returns {Promise<LibraryCache | null>}
 */
export async function readCache(storageArea = chrome?.storage?.local) {
  if (!storageArea || typeof storageArea.get !== "function") return null;
  try {
    const result = await storageArea.get(STORAGE_KEYS.LIBRARY_CACHE);
    const raw = result?.[STORAGE_KEYS.LIBRARY_CACHE];
    if (!isValidLibraryCache(raw)) return null;
    return {
      ...raw,
      subcategories: Array.isArray(raw.subcategories) ? raw.subcategories : [],
    };
  } catch {
    return null;
  }
}

/**
 * Writes a sanitized library cache snapshot (never includes tokens or secrets).
 * @param {{ prompts: Array<any>, categories?: Array<any>, projects?: Array<any>, snapshotVersion?: number | null, syncedAt?: number | null }} data
 * @param {any} [storageArea]
 * @returns {Promise<boolean>}
 */
export async function writeCache(data, storageArea = chrome?.storage?.local) {
  if (!storageArea || typeof storageArea.set !== "function") return false;
  const cacheObj = {
    cacheSchemaVersion: CACHE_SCHEMA_VERSION,
    snapshotVersion: typeof data.snapshotVersion === "number" ? data.snapshotVersion : null,
    syncedAt: typeof data.syncedAt === "number" ? data.syncedAt : null,
    prompts: Array.isArray(data.prompts) ? data.prompts : [],
    categories: Array.isArray(data.categories) ? data.categories : [],
    subcategories: Array.isArray(data.subcategories) ? data.subcategories : [],
    projects: Array.isArray(data.projects) ? data.projects : [],
  };
  if (!isValidLibraryCache(cacheObj)) return false;
  try {
    await storageArea.set({ [STORAGE_KEYS.LIBRARY_CACHE]: cacheObj });
    return true;
  } catch {
    return false;
  }
}

/**
 * Immediately clears the protected library cache.
 * @param {any} [storageArea]
 */
export async function clearCache(storageArea = chrome?.storage?.local) {
  if (!storageArea || typeof storageArea.remove !== "function") return;
  try {
    await storageArea.remove(STORAGE_KEYS.LIBRARY_CACHE);
  } catch {
    // Ignore errors during cache clear
  }
}
