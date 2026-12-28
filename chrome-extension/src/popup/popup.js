import { CONNECTION_STATES, MESSAGE_TYPES } from "../shared/constants.js";
import {
  copyPromptText,
  filterPrompts,
  getFullPromptText,
  getPromptPreview,
  getSubcategoriesForCategory,
  mergePaginatedPrompts,
} from "./filter-utils.js";

const PAGE_LIMIT = 50;
const SEARCH_DEBOUNCE_MS = 200;

// DOM elements
const statusBadge = document.getElementById("status-badge");
const headerOverlayBtn = document.getElementById("header-overlay-btn");
const headerRefreshBtn = document.getElementById("header-refresh-btn");
const headerSettingsBtn = document.getElementById("header-settings-btn");
const feedbackEl = document.getElementById("feedback");
const offlineBanner = document.getElementById("offline-banner");
const offlineSyncedAt = document.getElementById("offline-synced-at");

const unpairedView = document.getElementById("unpaired-view");
const unpairedDesktopState = document.getElementById("unpaired-desktop-state");
const pairForm = document.getElementById("pair-form");
const tokenInput = document.getElementById("token-input");
const pairBtn = document.getElementById("pair-btn");

const settingsView = document.getElementById("settings-view");
const settingsBackBtn = document.getElementById("settings-back-btn");
const pairedDesktopState = document.getElementById("paired-desktop-state");
const pairedCacheState = document.getElementById("paired-cache-state");
const pairedSyncedAt = document.getElementById("paired-synced-at");
const refreshBtn = document.getElementById("refresh-btn");
const clearCacheBtn = document.getElementById("clear-cache-btn");
const disconnectBtn = document.getElementById("disconnect-btn");

const blockedView = document.getElementById("blocked-view");
const blockedTitle = document.getElementById("blocked-title");
const blockedMessage = document.getElementById("blocked-message");
const blockedRetryBtn = document.getElementById("blocked-retry-btn");
const blockedDisconnectBtn = document.getElementById("blocked-disconnect-btn");

const browserView = document.getElementById("browser-view");
const searchInput = document.getElementById("search-input");
const searchClearBtn = document.getElementById("search-clear-btn");
const categoryFilter = document.getElementById("category-filter");
const subcategoryFilter = document.getElementById("subcategory-filter");
const projectFilter = document.getElementById("project-filter");
const favoriteFilterBtn = document.getElementById("favorite-filter-btn");
const loadingState = document.getElementById("loading-state");
const emptyLibraryState = document.getElementById("empty-library-state");
const noResultsState = document.getElementById("no-results-state");
const resetFiltersBtn = document.getElementById("reset-filters-btn");
const promptListEl = document.getElementById("prompt-list");
const loadMoreBtn = document.getElementById("load-more-btn");

const detailView = document.getElementById("detail-view");
const detailBackBtn = document.getElementById("detail-back-btn");
const detailCopyBtn = document.getElementById("detail-copy-btn");
const detailTitle = document.getElementById("detail-title");
const detailMeta = document.getElementById("detail-meta");
const detailContent = document.getElementById("detail-content");
const footerSyncInfo = document.getElementById("footer-sync-info");

// Popup state (never stores pairing tokens)
let allPrompts = [];
let categories = [];
let subcategories = [];
let projects = [];
let selectedPrompt = null;
let favoriteOnly = false;
let hasMore = false;
let nextOffset = 0;
let isOfflineCached = false;
let lastSyncedAt = null;
let loadSeq = 0;
let isRefreshing = false;
let searchTimer = null;

function sendMessage(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: "Extension background service worker is unavailable." });
        return;
      }
      resolve(response || { ok: false, error: "Empty response from background." });
    });
  });
}

function setFeedback(type, text) {
  if (!text) {
    feedbackEl.className = "feedback hidden";
    feedbackEl.textContent = "";
    return;
  }
  feedbackEl.className = `feedback ${type === "error" ? "feedback-error" : "feedback-ok"}`;
  feedbackEl.textContent = text;
}

function setBadge(state) {
  const map = {
    [CONNECTION_STATES.CONNECTED]: ["Connected", "badge-ok"],
    [CONNECTION_STATES.OFFLINE_CACHED]: ["Offline (Cached)", "badge-warn"],
    [CONNECTION_STATES.OFFLINE_UNAVAILABLE]: ["Desktop Offline", "badge-error"],
    [CONNECTION_STATES.DESKTOP_LOCKED]: ["Desktop Locked", "badge-warn"],
    [CONNECTION_STATES.SNAPSHOT_UNAVAILABLE]: ["Syncing...", "badge-warn"],
    [CONNECTION_STATES.AUTH_REJECTED]: ["Token Rejected", "badge-error"],
    [CONNECTION_STATES.ORIGIN_REJECTED]: ["Origin Blocked", "badge-error"],
    [CONNECTION_STATES.RATE_LIMITED]: ["Rate Limited", "badge-warn"],
    [CONNECTION_STATES.UPDATE_REQUIRED]: ["Update Required", "badge-error"],
    [CONNECTION_STATES.UNPAIRED]: ["Not Paired", "badge-muted"],
  };
  const [label, cls] = map[state] || ["Unknown", "badge-muted"];
  statusBadge.textContent = label;
  statusBadge.className = `badge ${cls}`;
}

function hideAllViews() {
  unpairedView.classList.add("hidden");
  settingsView.classList.add("hidden");
  blockedView.classList.add("hidden");
  browserView.classList.add("hidden");
  detailView.classList.add("hidden");
}

function populateSubcategorySelect() {
  const activeCategoryId = categoryFilter.value;
  const scoped = getSubcategoriesForCategory(subcategories, activeCategoryId);
  if (activeCategoryId && scoped.length === 0) {
    subcategoryFilter.textContent = "";
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No Subcategories";
    subcategoryFilter.appendChild(opt);
    subcategoryFilter.value = "";
    subcategoryFilter.disabled = true;
    return;
  }
  subcategoryFilter.disabled = false;
  populateSelect(subcategoryFilter, scoped, "All Subcategories");
}

function formatTime(ts) {
  return typeof ts === "number" ? new Date(ts).toLocaleTimeString() : "—";
}

function populateSelect(selectEl, items, defaultLabel) {
  const prev = selectEl.value;
  selectEl.textContent = "";
  const def = document.createElement("option");
  def.value = "";
  def.textContent = defaultLabel;
  selectEl.appendChild(def);
  for (const item of items) {
    const opt = document.createElement("option");
    opt.value = item.id;
    opt.textContent = item.name || item.id;
    selectEl.appendChild(opt);
  }
  selectEl.value = items.some((i) => i.id === prev) ? prev : "";
}

async function handleCopy(prompt, triggerBtn) {
  const fullText = getFullPromptText(prompt);
  const res = await copyPromptText(fullText);
  if (res.ok) {
    setFeedback("ok", "Copied prompt to clipboard.");
    if (triggerBtn) {
      const prev = triggerBtn.textContent;
      triggerBtn.textContent = "Copied!";
      setTimeout(() => {
        triggerBtn.textContent = prev;
      }, 1500);
    }
  } else {
    setFeedback("error", res.error || "Failed to copy prompt.");
  }
}

function openDetail(prompt) {
  selectedPrompt = prompt;
  hideAllViews();
  detailView.classList.remove("hidden");
  detailTitle.textContent = prompt.title || "Untitled Prompt";
  detailMeta.textContent = "";
  if (prompt.category) {
    const p = document.createElement("span");
    p.className = "pill";
    p.textContent = prompt.category;
    detailMeta.appendChild(p);
  }
  if (prompt.subcategory_name) {
    const p = document.createElement("span");
    p.className = "pill";
    p.textContent = prompt.subcategory_name;
    detailMeta.appendChild(p);
  }
  if (prompt.project_name) {
    const p = document.createElement("span");
    p.className = "pill";
    p.textContent = prompt.project_name;
    detailMeta.appendChild(p);
  }
  if (prompt.is_favorite) {
    const p = document.createElement("span");
    p.className = "pill";
    p.textContent = "★ Favorite";
    detailMeta.appendChild(p);
  }
  detailContent.textContent = getFullPromptText(prompt);
}

function renderPromptList() {
  const visible = filterPrompts(allPrompts, {
    search: searchInput.value,
    categoryId: categoryFilter.value,
    subcategoryId: subcategoryFilter.value,
    projectId: projectFilter.value,
    favoriteOnly,
    categories,
  });

  promptListEl.textContent = "";
  loadingState.classList.add("hidden");
  emptyLibraryState.classList.add("hidden");
  noResultsState.classList.add("hidden");

  if (allPrompts.length === 0) {
    emptyLibraryState.classList.remove("hidden");
    loadMoreBtn.classList.add("hidden");
    return;
  }

  if (visible.length === 0) {
    noResultsState.classList.remove("hidden");
    loadMoreBtn.classList.toggle("hidden", !hasMore || isOfflineCached);
    return;
  }

  for (const prompt of visible) {
    const li = document.createElement("li");
    li.className = "prompt-card";

    const top = document.createElement("div");
    top.className = "prompt-card-top";

    const title = document.createElement("div");
    title.className = "prompt-title";
    title.textContent = (prompt.is_favorite ? "★ " : "") + (prompt.title || "Untitled Prompt");

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "copy-mini-btn";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void handleCopy(prompt, copyBtn);
    });

    top.appendChild(title);
    top.appendChild(copyBtn);

    const preview = document.createElement("div");
    preview.className = "prompt-preview";
    preview.textContent = getPromptPreview(prompt);

    const meta = document.createElement("div");
    meta.className = "prompt-meta";
    if (prompt.category) {
      const cat = document.createElement("span");
      cat.className = "pill";
      cat.textContent = prompt.category;
      meta.appendChild(cat);
    }
    if (prompt.subcategory_name) {
      const sub = document.createElement("span");
      sub.className = "pill";
      sub.textContent = prompt.subcategory_name;
      meta.appendChild(sub);
    }
    if (prompt.project_name) {
      const proj = document.createElement("span");
      proj.className = "pill";
      proj.textContent = prompt.project_name;
      meta.appendChild(proj);
    }
    if (typeof prompt.updated_at === "number" && prompt.updated_at > 0) {
      const date = document.createElement("span");
      date.textContent = new Date(prompt.updated_at).toLocaleDateString();
      meta.appendChild(date);
    }

    li.appendChild(top);
    li.appendChild(preview);
    li.appendChild(meta);
    li.addEventListener("click", () => openDetail(prompt));
    promptListEl.appendChild(li);
  }

  loadMoreBtn.classList.toggle("hidden", !hasMore || isOfflineCached);
}

async function loadLibraryData(append = false) {
  if (!append && isRefreshing) return;
  const seq = ++loadSeq;
  if (!append) {
    isRefreshing = true;
    nextOffset = 0;
    loadingState.classList.remove("hidden");
    promptListEl.textContent = "";
    headerRefreshBtn.textContent = "Refreshing...";
  }
  headerRefreshBtn.disabled = true;
  loadMoreBtn.disabled = true;

  const [promptsRes, catsRes, projsRes] = await Promise.all([
    sendMessage({
      type: MESSAGE_TYPES.GET_PROMPTS,
      params: { limit: PAGE_LIMIT, offset: append ? nextOffset : 0 },
    }),
    append ? Promise.resolve(null) : sendMessage({ type: MESSAGE_TYPES.GET_CATEGORIES }),
    append ? Promise.resolve(null) : sendMessage({ type: MESSAGE_TYPES.GET_PROJECTS }),
  ]);

  if (seq !== loadSeq) return; // Stale request guard
  if (!append) {
    isRefreshing = false;
    headerRefreshBtn.textContent = "↻ Refresh";
  }
  headerRefreshBtn.disabled = false;
  loadMoreBtn.disabled = false;

  if (!promptsRes.ok) {
    loadingState.classList.add("hidden");
    setBadge(promptsRes.state || CONNECTION_STATES.OFFLINE_UNAVAILABLE);
    hideAllViews();
    blockedView.classList.remove("hidden");
    blockedTitle.textContent =
      promptsRes.state === CONNECTION_STATES.DESKTOP_LOCKED
        ? "Prompty Desktop is Locked"
        : promptsRes.state === CONNECTION_STATES.AUTH_REJECTED
        ? "Pairing Token Rejected"
        : "Desktop Unavailable";
    blockedMessage.textContent = promptsRes.error || "Unable to load prompts.";
    offlineBanner.classList.add("hidden");
    return;
  }

  isOfflineCached = Boolean(promptsRes.cached);
  const incoming = promptsRes.data?.items ?? [];
  allPrompts = append ? mergePaginatedPrompts(allPrompts, incoming) : mergePaginatedPrompts([], incoming);
  hasMore = Boolean(promptsRes.data?.pagination?.hasMore);
  nextOffset = allPrompts.length;
  lastSyncedAt = promptsRes.data?.syncedAt ?? lastSyncedAt;

  const partialErrors = [];
  if (catsRes) {
    if (catsRes.ok) {
      categories = Array.isArray(catsRes.data?.categories) ? catsRes.data.categories : [];
      subcategories = Array.isArray(catsRes.data?.subcategories) ? catsRes.data.subcategories : [];
      populateSelect(categoryFilter, categories, "All Categories");
      populateSubcategorySelect();
    } else {
      partialErrors.push("categories");
    }
  }
  if (projsRes) {
    if (projsRes.ok) {
      projects = Array.isArray(projsRes.data?.projects) ? projsRes.data.projects : [];
      populateSelect(projectFilter, projects, "All Projects");
    } else {
      partialErrors.push("projects");
    }
  }

  if (partialErrors.length > 0) {
    setFeedback("error", `Partial sync: failed to refresh ${partialErrors.join(" and ")}.`);
  } else if (!append) {
    setFeedback(null, "");
  }

  setBadge(isOfflineCached ? CONNECTION_STATES.OFFLINE_CACHED : CONNECTION_STATES.CONNECTED);
  offlineBanner.classList.toggle("hidden", !isOfflineCached);
  offlineSyncedAt.textContent = formatTime(lastSyncedAt);
  footerSyncInfo.textContent = lastSyncedAt ? `Synced ${formatTime(lastSyncedAt)}` : "Prompty by Bazi Studio";

  hideAllViews();
  browserView.classList.remove("hidden");
  renderPromptList();
}

async function initializePopup(type = MESSAGE_TYPES.GET_CONNECTION_STATUS) {
  setFeedback(null, "");
  const res = await sendMessage({ type });
  if (!res.ok) {
    setFeedback("error", res.error || "Failed to check connection status.");
    return;
  }

  setBadge(res.state);
  lastSyncedAt = res.syncedAt ?? null;
  pairedDesktopState.textContent = res.desktopReachable ? "Reachable" : "Offline";
  pairedCacheState.textContent = res.hasCache ? "Available (Local)" : "Empty";
  pairedSyncedAt.textContent = formatTime(lastSyncedAt);

  if (!res.paired) {
    headerOverlayBtn.classList.add("hidden");
    headerRefreshBtn.classList.add("hidden");
    headerSettingsBtn.classList.add("hidden");
    offlineBanner.classList.add("hidden");
    hideAllViews();
    unpairedView.classList.remove("hidden");
    unpairedDesktopState.textContent = res.desktopReachable ? "Running (127.0.0.1)" : "Not Running";
    return;
  }

  headerOverlayBtn.classList.remove("hidden");
  headerRefreshBtn.classList.remove("hidden");
  headerSettingsBtn.classList.remove("hidden");

  if (
    res.state === CONNECTION_STATES.CONNECTED ||
    res.state === CONNECTION_STATES.OFFLINE_CACHED
  ) {
    hideAllViews();
    browserView.classList.remove("hidden");
    await loadLibraryData(false);
    return;
  }

  hideAllViews();
  blockedView.classList.remove("hidden");
  blockedTitle.textContent =
    res.state === CONNECTION_STATES.DESKTOP_LOCKED
      ? "Prompty Desktop is Locked"
      : res.state === CONNECTION_STATES.AUTH_REJECTED
      ? "Pairing Required"
      : res.state === CONNECTION_STATES.ORIGIN_REJECTED
      ? "Extension Origin Blocked"
      : "Desktop Unavailable";
  blockedMessage.textContent = res.message || "Unable to connect to Prompty Desktop.";
}

// Event Listeners
pairForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const candidate = tokenInput.value.trim();
  tokenInput.value = "";
  if (!candidate) return;

  pairBtn.disabled = true;
  setFeedback(null, "");
  const res = await sendMessage({ type: MESSAGE_TYPES.PAIR_EXTENSION, token: candidate });
  pairBtn.disabled = false;

  if (!res.ok) {
    setBadge(res.state || CONNECTION_STATES.UNPAIRED);
    setFeedback("error", res.error || "Pairing failed.");
    return;
  }
  setFeedback("ok", "Paired successfully with Prompty Desktop.");
  await initializePopup();
});

searchInput.addEventListener("input", () => {
  searchClearBtn.classList.toggle("hidden", !searchInput.value);
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => renderPromptList(), SEARCH_DEBOUNCE_MS);
});

searchClearBtn.addEventListener("click", () => {
  searchInput.value = "";
  searchClearBtn.classList.add("hidden");
  renderPromptList();
});

categoryFilter.addEventListener("change", () => {
  populateSubcategorySelect();
  renderPromptList();
});
subcategoryFilter.addEventListener("change", () => renderPromptList());
projectFilter.addEventListener("change", () => renderPromptList());

favoriteFilterBtn.addEventListener("click", () => {
  favoriteOnly = !favoriteOnly;
  favoriteFilterBtn.classList.toggle("active", favoriteOnly);
  favoriteFilterBtn.setAttribute("aria-pressed", String(favoriteOnly));
  renderPromptList();
});

resetFiltersBtn.addEventListener("click", () => {
  searchInput.value = "";
  searchClearBtn.classList.add("hidden");
  categoryFilter.value = "";
  populateSubcategorySelect();
  subcategoryFilter.value = "";
  projectFilter.value = "";
  favoriteOnly = false;
  favoriteFilterBtn.classList.remove("active");
  favoriteFilterBtn.setAttribute("aria-pressed", "false");
  renderPromptList();
});

loadMoreBtn.addEventListener("click", () => void loadLibraryData(true));
headerRefreshBtn.addEventListener("click", () => void loadLibraryData(false));
headerOverlayBtn.addEventListener("click", async () => {
  headerOverlayBtn.disabled = true;
  const res = await sendMessage({ type: MESSAGE_TYPES.OPEN_FLOATING_OVERLAY });
  headerOverlayBtn.disabled = false;
  if (!res.ok) {
    setFeedback("error", res.error || "Unable to open floating overlay on this page.");
    return;
  }
  window.close();
});
headerSettingsBtn.addEventListener("click", () => {
  hideAllViews();
  settingsView.classList.remove("hidden");
});
settingsBackBtn.addEventListener("click", () => {
  hideAllViews();
  browserView.classList.remove("hidden");
});
detailBackBtn.addEventListener("click", () => {
  selectedPrompt = null;
  hideAllViews();
  browserView.classList.remove("hidden");
});
detailCopyBtn.addEventListener("click", () => {
  if (selectedPrompt) void handleCopy(selectedPrompt, detailCopyBtn);
});

refreshBtn.addEventListener("click", () => void initializePopup(MESSAGE_TYPES.REFRESH_CONNECTION));
blockedRetryBtn.addEventListener("click", () => void initializePopup(MESSAGE_TYPES.REFRESH_CONNECTION));

clearCacheBtn.addEventListener("click", async () => {
  clearCacheBtn.disabled = true;
  await sendMessage({ type: MESSAGE_TYPES.CLEAR_CACHE });
  clearCacheBtn.disabled = false;
  pairedCacheState.textContent = "Empty";
  setFeedback("ok", "Local cache cleared.");
});

async function handleDisconnect() {
  allPrompts = [];
  categories = [];
  projects = [];
  selectedPrompt = null;
  await sendMessage({ type: MESSAGE_TYPES.DISCONNECT_EXTENSION });
  setFeedback("ok", "Disconnected from Prompty Desktop.");
  await initializePopup();
}

disconnectBtn.addEventListener("click", () => void handleDisconnect());
blockedDisconnectBtn.addEventListener("click", () => void handleDisconnect());

void initializePopup();
