/**
 * Pure, deterministic prompt filtering, pagination deduplication, and copy helpers.
 * Zero DOM dependencies — directly unit-testable in Node.js.
 */

/**
 * Deterministic comparator matching desktop API v1.0 contract: updated_at DESC, id ASC.
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
export function comparePrompts(a, b) {
  const diff = Number(b?.updated_at ?? 0) - Number(a?.updated_at ?? 0);
  if (diff !== 0) return diff;
  return String(a?.id ?? "").localeCompare(String(b?.id ?? ""));
}

/**
 * Returns subcategories belonging to the selected category (or all subcategories when none selected).
 *
 * @param {Array<any>} subcategories
 * @param {string} [categoryId]
 * @returns {Array<any>}
 */
export function getSubcategoriesForCategory(subcategories, categoryId = "") {
  if (!Array.isArray(subcategories)) return [];
  const cid = typeof categoryId === "string" ? categoryId.trim() : "";
  if (!cid) return subcategories;
  return subcategories.filter((s) => s && s.category_id === cid);
}

/**
 * Filters a prompt array by search, categoryId, subcategoryId, projectId, and favoriteOnly.
 * Supports modern prompts (explicit `category_id`) and legacy prompts (display `category` name only).
 * Composes all active filters predictably and returns a deterministically sorted array.
 *
 * @param {Array<any>} prompts
 * @param {{ search?: string, categoryId?: string, subcategoryId?: string, projectId?: string, favoriteOnly?: boolean, categories?: Array<any> }} [filters]
 * @returns {Array<any>}
 */
export function filterPrompts(prompts, filters = {}) {
  if (!Array.isArray(prompts)) return [];
  const needle = typeof filters.search === "string" ? filters.search.trim().toLowerCase() : "";
  const categoryId = typeof filters.categoryId === "string" ? filters.categoryId.trim() : "";
  const subcategoryId = typeof filters.subcategoryId === "string" ? filters.subcategoryId.trim() : "";
  const projectId = typeof filters.projectId === "string" ? filters.projectId.trim() : "";
  const favoriteOnly = Boolean(filters.favoriteOnly);

  let selectedCategoryNameLower = "";
  if (categoryId && Array.isArray(filters.categories)) {
    const matchedCat = filters.categories.find((c) => c && c.id === categoryId);
    if (matchedCat && typeof matchedCat.name === "string") {
      selectedCategoryNameLower = matchedCat.name.trim().toLowerCase();
    }
  }

  const filtered = prompts.filter((p) => {
    if (!p || typeof p !== "object") return false;
    if (favoriteOnly && !p.is_favorite) return false;
    if (categoryId) {
      const hasExplicitId = typeof p.category_id === "string" && p.category_id.trim().length > 0;
      if (hasExplicitId) {
        if (p.category_id !== categoryId) return false;
      } else {
        const promptCatLower = typeof p.category === "string" ? p.category.trim().toLowerCase() : "";
        const matchById = promptCatLower === categoryId.toLowerCase();
        const matchByName =
          selectedCategoryNameLower.length > 0 && promptCatLower === selectedCategoryNameLower;
        if (!matchById && !matchByName) return false;
      }
    }
    if (subcategoryId && p.subcategory_id !== subcategoryId) return false;
    if (projectId && p.project_id !== projectId) return false;
    if (needle) {
      const title = String(p.title ?? "").toLowerCase();
      const desc = String(p.description ?? "").toLowerCase();
      const content = String(p.current_content ?? "").toLowerCase();
      const tags = Array.isArray(p.tags) ? p.tags.map((t) => String(t).toLowerCase()) : [];
      const hit =
        title.includes(needle) ||
        desc.includes(needle) ||
        content.includes(needle) ||
        tags.some((t) => t.includes(needle));
      if (!hit) return false;
    }
    return true;
  });

  return filtered.sort(comparePrompts);
}

/**
 * Merges a new page of prompts into an existing list without duplicate IDs,
 * preserving deterministic API ordering (updated_at DESC, id ASC).
 *
 * @param {Array<any>} existing
 * @param {Array<any>} incoming
 * @returns {Array<any>}
 */
export function mergePaginatedPrompts(existing, incoming) {
  const byId = new Map();
  for (const item of Array.isArray(existing) ? existing : []) {
    if (item && typeof item.id === "string") byId.set(item.id, item);
  }
  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (item && typeof item.id === "string") byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort(comparePrompts);
}

/**
 * Extracts the exact, untruncated saved prompt text for one-click copy.
 * Preserves Unicode, Markdown, code blocks, and line breaks verbatim.
 *
 * @param {any} prompt
 * @returns {string}
 */
export function getFullPromptText(prompt) {
  if (!prompt || typeof prompt !== "object") return "";
  if (typeof prompt.current_content === "string") return prompt.current_content;
  if (Array.isArray(prompt.versions) && prompt.versions.length > 0) {
    const latest = prompt.versions[prompt.versions.length - 1];
    if (latest && typeof latest.content === "string") return latest.content;
  }
  return "";
}

/**
 * Builds a short single-line preview for list cards without altering full prompt text.
 * @param {any} prompt
 * @param {number} [maxLen]
 * @returns {string}
 */
export function getPromptPreview(prompt, maxLen = 110) {
  const full = getFullPromptText(prompt).replace(/\s+/g, " ").trim();
  if (!full) return "No prompt content.";
  return full.length > maxLen ? `${full.slice(0, maxLen - 1)}…` : full;
}

/**
 * Copies exact text using the provided clipboard implementation (default: navigator.clipboard).
 * Never claims success until the clipboard write resolves.
 *
 * @param {string} text
 * @param {{ writeText: (t: string) => Promise<void> }} [clipboardImpl]
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function copyPromptText(text, clipboardImpl = navigator?.clipboard) {
  if (!clipboardImpl || typeof clipboardImpl.writeText !== "function") {
    return { ok: false, error: "Clipboard API is unavailable." };
  }
  try {
    await clipboardImpl.writeText(text);
    return { ok: true };
  } catch {
    return { ok: false, error: "Failed to copy prompt to clipboard." };
  }
}
