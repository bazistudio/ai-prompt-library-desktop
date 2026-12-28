import type { PromptItem, PromptVersion } from "@/services/prompts/promptService";
import type { CategoryItem } from "@/services/categories/categoryService";
import type { SubcategoryItem } from "@/services/categories/subcategoryService";
import type { ProjectItem } from "@/services/projects/projectService";

/**
 * Versioned Browser Extension Bridge Contract (API v1.0).
 *
 * Pure TypeScript types — zero runtime dependencies, React-independent.
 * The Desktop application remains the sole source of truth; Rust serves
 * an in-memory read-only snapshot conforming to these interfaces.
 *
 * Security invariant: ExtensionSnapshot MUST NEVER contain pairing tokens,
 * password/PIN hashes, license secrets, desktop filesystem paths, or
 * unnecessary personal information.
 */

export const EXTENSION_API_VERSION = "1.0" as const;
export const DEFAULT_EXTENSION_BRIDGE_PORT = 47821;
export const DEFAULT_PROMPT_PAGE_LIMIT = 50;
export const MAX_PROMPT_PAGE_LIMIT = 200;

export type ExtensionPromptVersion = Pick<
  PromptVersion,
  "id" | "version_number" | "content" | "change_summary" | "created_at"
>;

export type ExtensionPrompt = Pick<
  PromptItem,
  | "id"
  | "title"
  | "description"
  | "category"
  | "category_id"
  | "subcategory_id"
  | "subcategory_name"
  | "project_id"
  | "project_name"
  | "project_color"
  | "is_favorite"
  | "is_archived"
  | "current_version"
  | "created_at"
  | "updated_at"
  | "current_content"
  | "tags"
  | "text_direction"
  | "language"
> & {
  versions?: ExtensionPromptVersion[];
};

export type ExtensionCategory = Pick<
  CategoryItem,
  "id" | "name" | "sort_order" | "is_default" | "created_at" | "updated_at"
>;

export type ExtensionSubcategory = Pick<
  SubcategoryItem,
  "id" | "category_id" | "name" | "sort_order" | "created_at" | "updated_at"
>;

export type ExtensionProject = Pick<
  ProjectItem,
  | "id"
  | "name"
  | "description"
  | "color"
  | "icon"
  | "sort_order"
  | "is_default"
  | "prompt_count"
  | "created_at"
  | "updated_at"
>;

/**
 * Sanitized read-only snapshot pushed from the Desktop React app to Rust memory.
 */
export interface ExtensionSnapshot {
  apiVersion: typeof EXTENSION_API_VERSION;
  snapshotVersion: number;
  syncedAt: number;
  isLocked: boolean;
  prompts: ExtensionPrompt[];
  categories: ExtensionCategory[];
  subcategories: ExtensionSubcategory[];
  projects: ExtensionProject[];
}

/**
 * Local desktop bridge configuration (managed inside Desktop Settings;
 * never serialized into ExtensionSnapshot).
 */
export interface ExtensionBridgeConfig {
  enabled: boolean;
  port: number;
  allowedExtensionIds?: string[];
}

/**
 * Runtime status returned by the Tauri Rust bridge to Desktop Settings.
 */
export interface ExtensionBridgeStatus {
  running: boolean;
  enabled: boolean;
  host: "127.0.0.1";
  port: number;
  isLocked: boolean;
  snapshotVersion: number;
  lastSyncedAt: number | null;
  promptCount: number;
  lastError: string | null;
}

export interface ExtensionPaginationMeta {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface ExtensionHealthResponse {
  apiVersion: typeof EXTENSION_API_VERSION;
  status: "ok";
  bridgeEnabled: boolean;
  snapshotVersion: number;
  syncedAt: number | null;
}

export interface ExtensionPromptListResponse {
  apiVersion: typeof EXTENSION_API_VERSION;
  items: ExtensionPrompt[];
  pagination: ExtensionPaginationMeta;
  snapshotVersion: number;
  syncedAt: number | null;
}

export interface ExtensionPromptDetailResponse {
  apiVersion: typeof EXTENSION_API_VERSION;
  prompt: ExtensionPrompt;
  snapshotVersion: number;
  syncedAt: number | null;
}

export interface ExtensionCategoryResponse {
  apiVersion: typeof EXTENSION_API_VERSION;
  categories: ExtensionCategory[];
  subcategories: ExtensionSubcategory[];
  snapshotVersion: number;
  syncedAt: number | null;
}

export interface ExtensionProjectResponse {
  apiVersion: typeof EXTENSION_API_VERSION;
  projects: ExtensionProject[];
  snapshotVersion: number;
  syncedAt: number | null;
}

export type ExtensionApiErrorCode =
  | "INVALID_QUERY_PARAM"
  | "UNAUTHORIZED"
  | "FORBIDDEN_HOST_OR_ORIGIN"
  | "NOT_FOUND"
  | "PROMPT_NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "DESKTOP_LOCKED"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

export type OriginEnvironment = "dev" | "prod";

export interface ExtensionPairingStatus {
  paired: boolean;
  devOrigins: string[];
  prodOrigins: string[];
  allowedOrigins: string[];
  credentialStoreAvailable: boolean;
  originConfigError: string | null;
}

export interface PairingBootstrapResponse {
  token: string;
  status: ExtensionPairingStatus;
}

export interface ExtensionApiError {
  apiVersion: typeof EXTENSION_API_VERSION;
  error: {
    code: ExtensionApiErrorCode;
    message: string;
  };
}
