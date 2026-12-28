import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { createPrompt, type PromptItem, type PromptVersion } from "@/services/prompts/promptService";
import { getStoredCategories, type CategoryItem } from "@/services/categories/categoryService";
import type { SubcategoryItem } from "@/services/categories/subcategoryService";
import { getStoredProjects, type ProjectItem } from "@/services/projects/projectService";
import type {
  ExtensionBridgeStatus,
  ExtensionCategory,
  ExtensionPairingStatus,
  ExtensionProject,
  ExtensionPrompt,
  ExtensionPromptVersion,
  ExtensionSubcategory,
  OriginEnvironment,
  PairingBootstrapResponse,
} from "./types";

const PROMPTS_KEY = "ai_prompt_library_prompts_v1";
const SUBCATEGORIES_KEY = "ai_prompt_library_subcategories_v1";
const LOCKED_KEY = "ai_prompt_library_is_locked";

export const LIBRARY_CHANGED_EVENT = "prompty:library-changed";
const SYNC_DEBOUNCE_MS = 200;

export interface SanitizedSnapshotPayload {
  syncedAt: number;
  prompts: ExtensionPrompt[];
  categories: ExtensionCategory[];
  subcategories: ExtensionSubcategory[];
  projects: ExtensionProject[];
}

function safeReadArray<T>(key: string): T[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function isDesktopLocked(): boolean {
  if (typeof window === "undefined") return false;
  return localStorage.getItem(LOCKED_KEY) === "true";
}

function sanitizeVersion(v: PromptVersion): ExtensionPromptVersion {
  return {
    id: String(v.id ?? ""),
    version_number: Number(v.version_number ?? 1),
    content: String(v.content ?? ""),
    change_summary: v.change_summary,
    created_at: Number(v.created_at ?? 0),
  };
}

/**
 * Explicit allowlist DTO mapper: never spreads raw application models,
 * never includes filesystem paths, `folder_name`, credentials, or private settings.
 */
export function sanitizePrompt(p: PromptItem): ExtensionPrompt {
  return {
    id: String(p.id ?? ""),
    title: String(p.title ?? ""),
    description: p.description,
    category: String(p.category ?? "General"),
    category_id: p.category_id,
    subcategory_id: p.subcategory_id ?? null,
    subcategory_name: p.subcategory_name ?? null,
    project_id: p.project_id,
    project_name: p.project_name,
    project_color: p.project_color,
    is_favorite: Boolean(p.is_favorite),
    is_archived: Boolean(p.is_archived),
    current_version: Number(p.current_version ?? 1),
    created_at: Number(p.created_at ?? 0),
    updated_at: Number(p.updated_at ?? 0),
    current_content: p.current_content,
    tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
    text_direction: p.text_direction,
    language: p.language,
    versions: Array.isArray(p.versions) ? p.versions.map(sanitizeVersion) : undefined,
  };
}

export function sanitizeCategory(c: CategoryItem): ExtensionCategory {
  return {
    id: String(c.id ?? ""),
    name: String(c.name ?? ""),
    sort_order: Number(c.sort_order ?? 0),
    is_default: Boolean(c.is_default),
    created_at: Number(c.created_at ?? 0),
    updated_at: Number(c.updated_at ?? 0),
  };
}

export function sanitizeSubcategory(s: SubcategoryItem): ExtensionSubcategory {
  return {
    id: String(s.id ?? ""),
    category_id: String(s.category_id ?? ""),
    name: String(s.name ?? ""),
    sort_order: Number(s.sort_order ?? 0),
    created_at: Number(s.created_at ?? 0),
    updated_at: Number(s.updated_at ?? 0),
  };
}

export function sanitizeProject(p: ProjectItem): ExtensionProject {
  return {
    id: String(p.id ?? ""),
    name: String(p.name ?? ""),
    description: p.description ?? null,
    color: String(p.color ?? "#6366f1"),
    icon: String(p.icon ?? "folder"),
    sort_order: Number(p.sort_order ?? 0),
    is_default: Boolean(p.is_default),
    prompt_count: typeof p.prompt_count === "number" ? p.prompt_count : undefined,
    created_at: Number(p.created_at ?? 0),
    updated_at: Number(p.updated_at ?? 0),
  };
}

export function buildSanitizedSnapshot(): SanitizedSnapshotPayload {
  const prompts = safeReadArray<PromptItem>(PROMPTS_KEY)
    .filter((p) => p && typeof p.id === "string" && p.id.trim().length > 0)
    .map(sanitizePrompt);
  const rawCategories = getStoredCategories();
  const categories = (Array.isArray(rawCategories) ? rawCategories : [])
    .filter((c) => c && typeof c.id === "string" && c.id.trim().length > 0)
    .map(sanitizeCategory);
  const subcategories = safeReadArray<SubcategoryItem>(SUBCATEGORIES_KEY)
    .filter((s) => s && typeof s.id === "string" && s.id.trim().length > 0)
    .map(sanitizeSubcategory);
  const rawProjects = getStoredProjects();
  const projects = (Array.isArray(rawProjects) ? rawProjects : [])
    .filter((p) => p && typeof p.id === "string" && p.id.trim().length > 0)
    .map(sanitizeProject);

  return {
    syncedAt: Date.now(),
    prompts,
    categories,
    subcategories,
    projects,
  };
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let latestSyncSeq = 0;

function isTauriSafe(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return isTauri();
  } catch {
    return false;
  }
}

export function cancelPendingSnapshotSync(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

/**
 * Immediately locks the Rust bridge (0ms, never debounced) and clears in-memory snapshot.
 */
export async function lockExtensionBridgeNow(): Promise<ExtensionBridgeStatus | null> {
  cancelPendingSnapshotSync();
  latestSyncSeq += 1;
  if (!isTauriSafe()) return null;
  try {
    return await invoke<ExtensionBridgeStatus>("lock_extension_bridge");
  } catch (err) {
    console.warn("[ExtensionBridge] Failed to lock bridge:", err);
    return null;
  }
}

/**
 * Pushes a complete sanitized snapshot to Rust immediately.
 * Uses a monotonic sequence guard so out-of-order async calls cannot overwrite newer state.
 */
export async function syncExtensionSnapshotNow(): Promise<ExtensionBridgeStatus | null> {
  if (!isTauriSafe()) return null;
  if (isDesktopLocked()) {
    return lockExtensionBridgeNow();
  }

  const seq = ++latestSyncSeq;
  const payload = buildSanitizedSnapshot();

  // Abort if a newer sync or lock occurred while building payload
  if (seq !== latestSyncSeq || isDesktopLocked()) {
    return null;
  }

  try {
    return await invoke<ExtensionBridgeStatus>("sync_extension_snapshot", { payload });
  } catch (err) {
    console.warn("[ExtensionBridge] Snapshot sync failed:", err);
    return null;
  }
}

/**
 * Trusted unlock sequence: unlocks Rust (keeps endpoints 503 until fresh sync) then pushes fresh snapshot.
 */
export async function unlockExtensionBridgeAndSync(): Promise<ExtensionBridgeStatus | null> {
  cancelPendingSnapshotSync();
  latestSyncSeq += 1;
  if (!isTauriSafe()) return null;
  try {
    await invoke<ExtensionBridgeStatus>("unlock_extension_bridge");
    return await syncExtensionSnapshotNow();
  } catch (err) {
    console.warn("[ExtensionBridge] Unlock + sync failed:", err);
    return null;
  }
}

/**
 * Debounced (200ms) full snapshot push after library mutations.
 */
export function scheduleExtensionSnapshotSync(): void {
  if (!isTauriSafe()) return;
  if (isDesktopLocked()) {
    void lockExtensionBridgeNow();
    return;
  }
  cancelPendingSnapshotSync();
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncExtensionSnapshotNow();
  }, SYNC_DEBOUNCE_MS);
}

/**
 * Initializes desktop-to-Rust snapshot synchronization on app startup and binds
 * mutation + lock-state listeners. Returns a cleanup function for unmount.
 */
export function initExtensionBridgeSync(): () => void {
  if (!isTauriSafe()) {
    return () => {};
  }

  // Initial sync or lock enforcement on startup
  if (isDesktopLocked()) {
    void lockExtensionBridgeNow();
  } else {
    void syncExtensionSnapshotNow();
  }

  const handleLibraryChanged = () => {
    scheduleExtensionSnapshotSync();
  };

  const handleLockStateChanged = () => {
    if (isDesktopLocked()) {
      void lockExtensionBridgeNow();
    } else {
      void unlockExtensionBridgeAndSync();
    }
  };

  window.addEventListener(LIBRARY_CHANGED_EVENT, handleLibraryChanged);
  window.addEventListener("app:lock-state-changed", handleLockStateChanged);

  // Stage 3B-2: Listen for authenticated browser captures from Rust bridge and ACK after persistence
  let unlistenCapture: UnlistenFn | null = null;
  let disposed = false;
  void listen<{
    correlationId: string;
    clientRequestId: string;
    title: string;
    content: string;
    description?: string;
    categoryId?: string;
    subcategoryId?: string;
    projectId?: string;
    tags?: string[];
  }>("prompty:extension-capture", async (event) => {
    const payload = event.payload;
    const sendAck = async (ack: {
      correlationId: string;
      ok: boolean;
      promptId?: string;
      errorCode?: string;
      error?: string;
    }) => {
      try {
        await invoke("ack_extension_capture", { ack });
      } catch (err) {
        console.warn("[ExtensionBridge] Failed to send capture ACK:", err);
      }
    };

    if (!payload || !payload.correlationId) return;

    if (isDesktopLocked()) {
      await sendAck({
        correlationId: payload.correlationId,
        ok: false,
        errorCode: "DESKTOP_LOCKED",
        error: "Prompty Desktop is currently locked.",
      });
      return;
    }

    try {
      const categories = getStoredCategories();
      const projects = getStoredProjects();
      const subcategories = safeReadArray<SubcategoryItem>(SUBCATEGORIES_KEY);

      let resolvedCategoryName = "General";
      let resolvedCategoryId: string | undefined = undefined;
      if (payload.categoryId) {
        const matchedCat = categories.find((c) => c.id === payload.categoryId);
        if (!matchedCat) {
          await sendAck({
            correlationId: payload.correlationId,
            ok: false,
            errorCode: "INVALID_PAYLOAD",
            error: "Selected category does not exist in Prompty Desktop.",
          });
          return;
        }
        resolvedCategoryId = matchedCat.id;
        resolvedCategoryName = matchedCat.name;
      }

      let resolvedSubcategoryId: string | null = null;
      if (payload.subcategoryId) {
        const matchedSub = subcategories.find((s) => s.id === payload.subcategoryId);
        if (!matchedSub || (resolvedCategoryId && matchedSub.category_id !== resolvedCategoryId)) {
          await sendAck({
            correlationId: payload.correlationId,
            ok: false,
            errorCode: "INVALID_PAYLOAD",
            error: "Selected subcategory does not belong to the chosen category.",
          });
          return;
        }
        resolvedSubcategoryId = matchedSub.id;
      }

      let resolvedProjectId = "proj_default";
      if (payload.projectId) {
        const matchedProj = projects.find((p) => p.id === payload.projectId);
        if (!matchedProj) {
          await sendAck({
            correlationId: payload.correlationId,
            ok: false,
            errorCode: "INVALID_PAYLOAD",
            error: "Selected project does not exist in Prompty Desktop.",
          });
          return;
        }
        resolvedProjectId = matchedProj.id;
      }

      const tags = Array.isArray(payload.tags) ? [...payload.tags] : [];
      if (!tags.includes("captured")) {
        tags.unshift("captured");
      }

      const created = await createPrompt({
        title: payload.title,
        content: payload.content,
        description: payload.description,
        category: resolvedCategoryName,
        categoryId: resolvedCategoryId,
        subcategoryId: resolvedSubcategoryId,
        projectId: resolvedProjectId,
        tags,
      });

      if (!created.success || !created.promptId) {
        await sendAck({
          correlationId: payload.correlationId,
          ok: false,
          errorCode: "INTERNAL_ERROR",
          error: "Desktop failed to persist captured prompt.",
        });
        return;
      }

      await sendAck({
        correlationId: payload.correlationId,
        ok: true,
        promptId: created.promptId,
      });
    } catch (err) {
      await sendAck({
        correlationId: payload.correlationId,
        ok: false,
        errorCode: "INTERNAL_ERROR",
        error: err instanceof Error ? err.message : "Unexpected desktop persistence error.",
      });
    }
  }).then((unlisten) => {
    if (disposed) {
      unlisten();
    } else {
      unlistenCapture = unlisten;
    }
  });

  return () => {
    disposed = true;
    if (unlistenCapture) {
      unlistenCapture();
      unlistenCapture = null;
    }
    cancelPendingSnapshotSync();
    window.removeEventListener(LIBRARY_CHANGED_EVENT, handleLibraryChanged);
    window.removeEventListener("app:lock-state-changed", handleLockStateChanged);
  };
}

// --- Desktop Settings & Pairing IPC Wrappers (Rust remains sole security authority) ---

function assertTauriRuntime(): void {
  if (!isTauriSafe()) {
    throw new Error("Browser Extension bridge is only available in the Prompty desktop app.");
  }
}

export async function getExtensionBridgeStatus(): Promise<ExtensionBridgeStatus> {
  assertTauriRuntime();
  return invoke<ExtensionBridgeStatus>("get_extension_bridge_status");
}

export async function startExtensionBridge(): Promise<ExtensionBridgeStatus> {
  assertTauriRuntime();
  return invoke<ExtensionBridgeStatus>("start_extension_bridge");
}

export async function stopExtensionBridge(): Promise<ExtensionBridgeStatus> {
  assertTauriRuntime();
  return invoke<ExtensionBridgeStatus>("stop_extension_bridge");
}

export async function getExtensionPairingStatus(): Promise<ExtensionPairingStatus> {
  assertTauriRuntime();
  return invoke<ExtensionPairingStatus>("get_extension_pairing_status");
}

export async function initializeExtensionPairing(): Promise<PairingBootstrapResponse> {
  assertTauriRuntime();
  return invoke<PairingBootstrapResponse>("initialize_extension_pairing");
}

export async function rotateExtensionPairingToken(): Promise<PairingBootstrapResponse> {
  assertTauriRuntime();
  return invoke<PairingBootstrapResponse>("rotate_extension_pairing_token");
}

export async function revokeExtensionPairingToken(): Promise<ExtensionPairingStatus> {
  assertTauriRuntime();
  return invoke<ExtensionPairingStatus>("revoke_extension_pairing_token");
}

export async function registerExtensionOrigin(
  origin: string,
  environment: OriginEnvironment
): Promise<ExtensionPairingStatus> {
  assertTauriRuntime();
  return invoke<ExtensionPairingStatus>("register_extension_origin", { origin, environment });
}

export async function removeExtensionOrigin(origin: string): Promise<ExtensionPairingStatus> {
  assertTauriRuntime();
  return invoke<ExtensionPairingStatus>("remove_extension_origin", { origin });
}
