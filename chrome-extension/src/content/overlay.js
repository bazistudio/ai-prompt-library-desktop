(() => {
  "use strict";

  const ROOT_ID = "prompty-glass-overlay-root-v1";
  const PAGE_LIMIT = 50;
  const SEARCH_DEBOUNCE_MS = 200;

  // Duplicate-injection prevention: if already mounted, re-open panel instead of duplicating.
  const existingRoot = document.getElementById(ROOT_ID);
  if (existingRoot) {
    existingRoot.dispatchEvent(new CustomEvent("prompty-internal-open"));
    return;
  }

  const host = document.createElement("div");
  host.id = ROOT_ID;
  host.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:2147483646;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;";
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    .hidden { display: none !important; }

    .launcher {
      position: fixed;
      right: 20px;
      bottom: 24px;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 9px 14px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.7);
      background: rgba(255, 255, 255, 0.74);
      backdrop-filter: blur(18px) saturate(160%);
      -webkit-backdrop-filter: blur(18px) saturate(160%);
      box-shadow: 0 8px 28px rgba(15, 23, 42, 0.16);
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      user-select: none;
      transition: transform 0.15s ease, box-shadow 0.15s ease;
    }
    .launcher:hover {
      transform: translateY(-1px);
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.22);
    }
    .brand-dot {
      width: 10px;
      height: 10px;
      border-radius: 3px;
      background: linear-gradient(135deg, #0d9488, #14b8a6);
      flex-shrink: 0;
    }

    .panel {
      position: fixed;
      top: 20px;
      right: 20px;
      width: 390px;
      max-width: calc(100vw - 32px);
      max-height: calc(100vh - 40px);
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.68);
      background: rgba(255, 255, 255, 0.72);
      backdrop-filter: blur(20px) saturate(170%);
      -webkit-backdrop-filter: blur(20px) saturate(170%);
      box-shadow: 0 16px 48px rgba(15, 23, 42, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.8);
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      overflow: hidden;
    }

    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 12px 14px;
      border-bottom: 1px solid rgba(15, 23, 42, 0.08);
      background: rgba(255, 255, 255, 0.45);
      cursor: grab;
      user-select: none;
    }
    .header:active { cursor: grabbing; }
    .brand { display: flex; align-items: center; gap: 8px; }
    .brand-title { font-size: 14px; font-weight: 700; color: #0f172a; }
    .header-actions { display: flex; align-items: center; gap: 5px; }

    .badge {
      font-size: 10.5px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid rgba(15, 23, 42, 0.1);
      background: rgba(255, 255, 255, 0.7);
      color: #334155;
    }
    .badge-ok { background: rgba(20, 184, 166, 0.16); color: #0f766e; border-color: rgba(13, 148, 136, 0.35); }
    .badge-warn { background: rgba(245, 158, 11, 0.18); color: #b45309; border-color: rgba(217, 119, 6, 0.35); }
    .badge-err { background: rgba(239, 68, 68, 0.16); color: #b91c1c; border-color: rgba(220, 38, 38, 0.35); }

    .btn-glass {
      height: 26px;
      padding: 0 8px;
      border-radius: 7px;
      border: 1px solid rgba(15, 23, 42, 0.14);
      background: rgba(255, 255, 255, 0.65);
      color: #0f172a;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
    }
    .btn-glass:hover:not(:disabled) { background: rgba(255, 255, 255, 0.92); }
    .btn-glass:disabled { opacity: 0.55; cursor: wait; }
    .btn-teal {
      border-color: rgba(13, 148, 136, 0.45);
      background: rgba(13, 148, 136, 0.14);
      color: #0f766e;
    }
    .btn-teal:hover:not(:disabled) { background: rgba(13, 148, 136, 0.25); }
    .btn-primary {
      border-color: #0d9488;
      background: #0d9488;
      color: #ffffff;
    }
    .btn-primary:hover:not(:disabled) { background: #0f766e; }

    .body {
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 9px;
      overflow-y: auto;
      flex: 1;
    }

    .feedback {
      font-size: 11.5px;
      padding: 7px 10px;
      border-radius: 8px;
      font-weight: 500;
    }
    .feedback-ok { background: rgba(20, 184, 166, 0.16); color: #0f766e; border: 1px solid rgba(13, 148, 136, 0.3); }
    .feedback-err { background: rgba(239, 68, 68, 0.14); color: #b91c1c; border: 1px solid rgba(220, 38, 38, 0.3); }
    .feedback-warn { background: rgba(245, 158, 11, 0.16); color: #92400e; border: 1px solid rgba(217, 119, 6, 0.3); }

    .search-input, .filter-select {
      width: 100%;
      height: 32px;
      padding: 0 10px;
      border-radius: 8px;
      border: 1px solid rgba(15, 23, 42, 0.14);
      background: rgba(255, 255, 255, 0.72);
      color: #0f172a;
      font-size: 12px;
      outline: none;
    }
    .search-input:focus, .filter-select:focus {
      border-color: #0d9488;
      background: rgba(255, 255, 255, 0.92);
    }

    .filter-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .filter-row-proj {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 6px;
    }

    .chip-active {
      background: rgba(13, 148, 136, 0.22);
      border-color: #0d9488;
      color: #0f766e;
    }

    .prompt-list {
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .prompt-card {
      padding: 10px 11px;
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.75);
      background: rgba(255, 255, 255, 0.66);
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .prompt-card:hover { background: rgba(255, 255, 255, 0.88); border-color: rgba(13, 148, 136, 0.4); }
    .card-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 6px; }
    .card-title { font-size: 12.5px; font-weight: 700; color: #0f172a; word-break: break-word; }
    .card-actions { display: flex; gap: 4px; flex-shrink: 0; }
    .card-preview { font-size: 11.5px; color: #334155; line-height: 1.4; }
    .card-meta { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    .pill {
      font-size: 10px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(13, 148, 136, 0.12);
      color: #0f766e;
    }

    .detail-box { display: flex; flex-direction: column; gap: 8px; }
    .detail-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
    .detail-content {
      white-space: pre-wrap;
      word-break: break-word;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
      line-height: 1.5;
      padding: 10px;
      border-radius: 8px;
      border: 1px solid rgba(15, 23, 42, 0.1);
      background: rgba(255, 255, 255, 0.78);
      color: #0f172a;
      max-height: 260px;
      overflow-y: auto;
    }

    .empty-state {
      text-align: center;
      padding: 20px 12px;
      font-size: 12px;
      color: #475569;
      background: rgba(255, 255, 255, 0.55);
      border-radius: 10px;
    }

    .footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 14px;
      border-top: 1px solid rgba(15, 23, 42, 0.08);
      background: rgba(255, 255, 255, 0.45);
      font-size: 10.5px;
      color: #475569;
    }

    @media (prefers-reduced-motion: reduce) {
      .launcher { transition: none; }
    }
  `;
  shadow.appendChild(style);

  // Build Floating Launcher
  const launcher = document.createElement("button");
  launcher.type = "button";
  launcher.className = "launcher hidden";
  launcher.setAttribute("aria-label", "Open Prompty");
  const launcherDot = document.createElement("span");
  launcherDot.className = "brand-dot";
  const launcherText = document.createElement("span");
  launcherText.textContent = "Prompty";
  launcher.appendChild(launcherDot);
  launcher.appendChild(launcherText);
  shadow.appendChild(launcher);

  // Build Floating Glass Panel
  const panel = document.createElement("section");
  panel.className = "panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Prompty Floating Prompt Library");

  // Header
  const header = document.createElement("header");
  header.className = "header";
  const brand = document.createElement("div");
  brand.className = "brand";
  const hDot = document.createElement("span");
  hDot.className = "brand-dot";
  const hTitle = document.createElement("span");
  hTitle.className = "brand-title";
  hTitle.textContent = "Prompty";
  brand.appendChild(hDot);
  brand.appendChild(hTitle);

  const headerActions = document.createElement("div");
  headerActions.className = "header-actions";
  const statusBadge = document.createElement("span");
  statusBadge.className = "badge";
  statusBadge.textContent = "Checking...";
  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn-glass btn-teal";
  refreshBtn.textContent = "↻ Refresh";
  const minBtn = document.createElement("button");
  minBtn.type = "button";
  minBtn.className = "btn-glass";
  minBtn.title = "Minimize to floating launcher";
  minBtn.textContent = "—";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn-glass";
  closeBtn.title = "Close Prompty overlay";
  closeBtn.textContent = "×";
  headerActions.append(statusBadge, refreshBtn, minBtn, closeBtn);
  header.append(brand, headerActions);

  // Body
  const body = document.createElement("div");
  body.className = "body";

  const feedbackEl = document.createElement("div");
  feedbackEl.className = "feedback hidden";

  // Browser View
  const browserView = document.createElement("div");
  browserView.style.cssText = "display:flex;flex-direction:column;gap:8px;";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "search-input";
  searchInput.placeholder = "Search prompts by title, content, tags...";

  const filterRow1 = document.createElement("div");
  filterRow1.className = "filter-row";
  const categorySelect = document.createElement("select");
  categorySelect.className = "filter-select";
  categorySelect.setAttribute("aria-label", "Filter by category");
  const subcategorySelect = document.createElement("select");
  subcategorySelect.className = "filter-select";
  subcategorySelect.setAttribute("aria-label", "Filter by subcategory");
  filterRow1.append(categorySelect, subcategorySelect);

  const filterRow2 = document.createElement("div");
  filterRow2.className = "filter-row-proj";
  const projectSelect = document.createElement("select");
  projectSelect.className = "filter-select";
  projectSelect.setAttribute("aria-label", "Filter by project");
  const favBtn = document.createElement("button");
  favBtn.type = "button";
  favBtn.className = "btn-glass";
  favBtn.style.height = "32px";
  favBtn.textContent = "★ Favs";
  filterRow2.append(projectSelect, favBtn);

  const emptyState = document.createElement("div");
  emptyState.className = "empty-state hidden";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "btn-glass btn-teal hidden";
  resetBtn.textContent = "Reset Filters";

  const promptList = document.createElement("ul");
  promptList.className = "prompt-list";

  browserView.append(searchInput, filterRow1, filterRow2, emptyState, resetBtn, promptList);

  // Detail View
  const detailView = document.createElement("div");
  detailView.className = "detail-box hidden";
  const detailHead = document.createElement("div");
  detailHead.className = "detail-head";
  const detailBackBtn = document.createElement("button");
  detailBackBtn.type = "button";
  detailBackBtn.className = "btn-glass";
  detailBackBtn.textContent = "← Back";
  const detailBtnGroup = document.createElement("div");
  detailBtnGroup.className = "card-actions";
  const detailCopyBtn = document.createElement("button");
  detailCopyBtn.type = "button";
  detailCopyBtn.className = "btn-glass";
  detailCopyBtn.textContent = "Copy";
  const detailInsertBtn = document.createElement("button");
  detailInsertBtn.type = "button";
  detailInsertBtn.className = "btn-glass btn-primary";
  detailInsertBtn.textContent = "Insert";
  detailBtnGroup.append(detailCopyBtn, detailInsertBtn);
  detailHead.append(detailBackBtn, detailBtnGroup);

  const detailTitle = document.createElement("div");
  detailTitle.className = "card-title";
  const detailMeta = document.createElement("div");
  detailMeta.className = "card-meta";
  const detailContent = document.createElement("pre");
  detailContent.className = "detail-content";
  detailView.append(detailHead, detailTitle, detailMeta, detailContent);

  body.append(feedbackEl, browserView, detailView);

  // Footer
  const footer = document.createElement("footer");
  footer.className = "footer";
  const footerSync = document.createElement("span");
  footerSync.textContent = "Prompty by Bazi Studio";
  const footerVer = document.createElement("span");
  footerVer.textContent = "v0.1.0";
  footer.append(footerSync, footerVer);

  panel.append(header, body, footer);
  shadow.appendChild(panel);

  // State (never stores tokens)
  let allPrompts = [];
  let categories = [];
  let subcategories = [];
  let projects = [];
  let favoriteOnly = false;
  let selectedPrompt = null;
  let isRefreshing = false;
  let loadSeq = 0;
  let searchTimer = null;

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: "Prompty background service worker is unavailable." });
            return;
          }
          resolve(response || { ok: false, error: "Empty response from background." });
        });
      } catch {
        resolve({ ok: false, error: "Extension context was reloaded. Please reopen Prompty." });
      }
    });
  }

  function showFeedback(kind, msg) {
    if (!msg) {
      feedbackEl.className = "feedback hidden";
      feedbackEl.textContent = "";
      return;
    }
    const cls = kind === "err" ? "feedback-err" : kind === "warn" ? "feedback-warn" : "feedback-ok";
    feedbackEl.className = `feedback ${cls}`;
    feedbackEl.textContent = msg;
  }

  function setStatus(state) {
    const map = {
      CONNECTED: ["Connected", "badge-ok"],
      OFFLINE_CACHED: ["Offline (Cached)", "badge-warn"],
      DESKTOP_LOCKED: ["Desktop Locked", "badge-warn"],
      AUTH_REJECTED: ["Not Paired", "badge-err"],
      ORIGIN_REJECTED: ["Origin Blocked", "badge-err"],
      RATE_LIMITED: ["Rate Limited", "badge-warn"],
      OFFLINE_UNAVAILABLE: ["Offline", "badge-err"],
      UNPAIRED: ["Not Paired", "badge-err"],
    };
    const [label, cls] = map[state] || ["Status", ""];
    statusBadge.textContent = label;
    statusBadge.className = `badge ${cls}`;
  }

  function getFullText(p) {
    if (typeof p?.current_content === "string") return p.current_content;
    if (Array.isArray(p?.versions) && p.versions.length > 0) {
      return String(p.versions[p.versions.length - 1]?.content ?? "");
    }
    return "";
  }

  function getPreview(p) {
    const raw = getFullText(p).replace(/\s+/g, " ").trim();
    return raw.length > 110 ? raw.slice(0, 110) + "…" : raw || "(Empty prompt)";
  }

  function populateSelect(el, items, defaultLabel) {
    const prev = el.value;
    el.textContent = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = defaultLabel;
    el.appendChild(def);
    for (const item of items) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.name || item.id;
      el.appendChild(opt);
    }
    el.value = items.some((i) => i.id === prev) ? prev : "";
  }

  function populateSubcategories() {
    const cid = categorySelect.value;
    const scoped = cid ? subcategories.filter((s) => s.category_id === cid) : subcategories;
    if (cid && scoped.length === 0) {
      subcategorySelect.textContent = "";
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No Subcategories";
      subcategorySelect.appendChild(opt);
      subcategorySelect.disabled = true;
      return;
    }
    subcategorySelect.disabled = false;
    populateSelect(subcategorySelect, scoped, "All Subcategories");
  }

  function getFilteredPrompts() {
    const needle = searchInput.value.trim().toLowerCase();
    const cid = categorySelect.value;
    const sid = subcategorySelect.value;
    const pid = projectSelect.value;
    const matchedCat = cid ? categories.find((c) => c.id === cid) : null;
    const catNameLower = matchedCat?.name ? matchedCat.name.trim().toLowerCase() : "";

    return allPrompts
      .filter((p) => {
        if (favoriteOnly && !p.is_favorite) return false;
        if (cid) {
          const hasId = typeof p.category_id === "string" && p.category_id.trim().length > 0;
          if (hasId) {
            if (p.category_id !== cid) return false;
          } else {
            const pCat = typeof p.category === "string" ? p.category.trim().toLowerCase() : "";
            if (pCat !== cid.toLowerCase() && (!catNameLower || pCat !== catNameLower)) return false;
          }
        }
        if (sid && p.subcategory_id !== sid) return false;
        if (pid && p.project_id !== pid) return false;
        if (needle) {
          const hay = `${p.title || ""} ${p.description || ""} ${getFullText(p)} ${(p.tags || []).join(" ")}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const diff = Number(b.updated_at ?? 0) - Number(a.updated_at ?? 0);
        return diff !== 0 ? diff : String(a.id ?? "").localeCompare(String(b.id ?? ""));
      });
  }

  async function doCopy(prompt, btn) {
    const text = getFullText(prompt);
    try {
      await navigator.clipboard.writeText(text);
      showFeedback("ok", "Copied prompt to clipboard.");
      if (btn) {
        const prev = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => {
          btn.textContent = prev;
        }, 1400);
      }
    } catch {
      showFeedback("err", "Clipboard access denied by browser.");
    }
  }

  function doInsert(prompt) {
    const adapters = globalThis.__promptyEditorAdapters;
    if (!adapters || typeof adapters.insertPromptText !== "function") {
      showFeedback("err", "Editor insertion adapter unavailable. Use Copy instead.");
      return;
    }
    const res = adapters.insertPromptText(getFullText(prompt));
    if (res.ok) {
      showFeedback("ok", `Inserted into ${res.adapter} editor (not submitted).`);
    } else {
      showFeedback("warn", res.reason || "No supported editor found. Use Copy instead.");
    }
  }

  function openDetail(prompt) {
    selectedPrompt = prompt;
    browserView.classList.add("hidden");
    detailView.classList.remove("hidden");
    detailTitle.textContent = prompt.title || "Untitled Prompt";
    detailMeta.textContent = "";
    if (prompt.category) {
      const s = document.createElement("span");
      s.className = "pill";
      s.textContent = prompt.category;
      detailMeta.appendChild(s);
    }
    if (prompt.subcategory_name) {
      const s = document.createElement("span");
      s.className = "pill";
      s.textContent = prompt.subcategory_name;
      detailMeta.appendChild(s);
    }
    if (prompt.project_name) {
      const s = document.createElement("span");
      s.className = "pill";
      s.textContent = prompt.project_name;
      detailMeta.appendChild(s);
    }
    detailContent.textContent = getFullText(prompt);
  }

  function renderList() {
    const items = getFilteredPrompts();
    promptList.textContent = "";
    emptyState.classList.add("hidden");
    resetBtn.classList.add("hidden");

    if (allPrompts.length === 0) {
      emptyState.textContent = "No prompts available. Create a prompt in Prompty Desktop and click Refresh.";
      emptyState.classList.remove("hidden");
      return;
    }
    if (items.length === 0) {
      emptyState.textContent = "No prompts match your current search or filters.";
      emptyState.classList.remove("hidden");
      resetBtn.classList.remove("hidden");
      return;
    }

    for (const p of items) {
      const li = document.createElement("li");
      li.className = "prompt-card";

      const top = document.createElement("div");
      top.className = "card-top";
      const title = document.createElement("div");
      title.className = "card-title";
      title.textContent = (p.is_favorite ? "★ " : "") + (p.title || "Untitled Prompt");

      const actions = document.createElement("div");
      actions.className = "card-actions";
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-glass";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void doCopy(p, copyBtn);
      });
      const insBtn = document.createElement("button");
      insBtn.type = "button";
      insBtn.className = "btn-glass btn-primary";
      insBtn.textContent = "Insert";
      insBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        doInsert(p);
      });
      actions.append(copyBtn, insBtn);
      top.append(title, actions);

      const preview = document.createElement("div");
      preview.className = "card-preview";
      preview.textContent = getPreview(p);

      const meta = document.createElement("div");
      meta.className = "card-meta";
      if (p.category) {
        const c = document.createElement("span");
        c.className = "pill";
        c.textContent = p.category;
        meta.appendChild(c);
      }
      if (p.subcategory_name) {
        const sc = document.createElement("span");
        sc.className = "pill";
        sc.textContent = p.subcategory_name;
        meta.appendChild(sc);
      }
      if (p.project_name) {
        const pr = document.createElement("span");
        pr.className = "pill";
        pr.textContent = p.project_name;
        meta.appendChild(pr);
      }

      li.append(top, preview, meta);
      li.addEventListener("click", () => openDetail(p));
      promptList.appendChild(li);
    }
  }

  async function refreshLibrary() {
    if (isRefreshing) return;
    isRefreshing = true;
    const seq = ++loadSeq;
    refreshBtn.disabled = true;
    refreshBtn.textContent = "Refreshing...";
    showFeedback(null, "");

    const [pRes, cRes, prRes] = await Promise.all([
      sendRuntimeMessage({ type: "GET_PROMPTS", params: { limit: PAGE_LIMIT, offset: 0 } }),
      sendRuntimeMessage({ type: "GET_CATEGORIES" }),
      sendRuntimeMessage({ type: "GET_PROJECTS" }),
    ]);

    if (seq !== loadSeq) return;
    isRefreshing = false;
    refreshBtn.disabled = false;
    refreshBtn.textContent = "↻ Refresh";

    if (!pRes.ok) {
      setStatus(pRes.state || "OFFLINE_UNAVAILABLE");
      allPrompts = [];
      renderList();
      showFeedback("err", pRes.error || "Unable to reach Prompty Desktop.");
      return;
    }

    allPrompts = Array.isArray(pRes.data?.items) ? pRes.data.items : [];
    const partialErrors = [];
    if (cRes.ok) {
      categories = Array.isArray(cRes.data?.categories) ? cRes.data.categories : [];
      subcategories = Array.isArray(cRes.data?.subcategories) ? cRes.data.subcategories : [];
      populateSelect(categorySelect, categories, "All Categories");
      populateSubcategories();
    } else {
      partialErrors.push("categories");
    }
    if (prRes.ok) {
      projects = Array.isArray(prRes.data?.projects) ? prRes.data.projects : [];
      populateSelect(projectSelect, projects, "All Projects");
    } else {
      partialErrors.push("projects");
    }

    setStatus(pRes.cached ? "OFFLINE_CACHED" : "CONNECTED");
    const syncedAt = pRes.data?.syncedAt;
    footerSync.textContent =
      typeof syncedAt === "number"
        ? `${pRes.cached ? "Cached" : "Synced"} ${new Date(syncedAt).toLocaleTimeString()}`
        : "Prompty by Bazi Studio";

    if (partialErrors.length > 0) {
      showFeedback("err", `Partial sync: failed to refresh ${partialErrors.join(" and ")}.`);
    } else if (pRes.cached) {
      showFeedback("warn", "Desktop offline — showing cached prompts.");
    }

    renderList();
  }

  // Drag panel by header
  let dragOffset = null;
  function onMouseMove(e) {
    if (!dragOffset) return;
    const x = Math.max(8, Math.min(window.innerWidth - 120, e.clientX - dragOffset.dx));
    const y = Math.max(8, Math.min(window.innerHeight - 80, e.clientY - dragOffset.dy));
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
    panel.style.right = "auto";
  }
  function onMouseUp() {
    dragOffset = null;
  }
  header.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    const rect = panel.getBoundingClientRect();
    dragOffset = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
  });
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);

  function cleanupAndDestroy() {
    clearTimeout(searchTimer);
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    host.remove();
  }

  // Event bindings
  host.addEventListener("prompty-internal-open", () => {
    launcher.classList.add("hidden");
    panel.classList.remove("hidden");
  });
  launcher.addEventListener("click", () => {
    launcher.classList.add("hidden");
    panel.classList.remove("hidden");
  });
  minBtn.addEventListener("click", () => {
    panel.classList.add("hidden");
    launcher.classList.remove("hidden");
  });
  closeBtn.addEventListener("click", cleanupAndDestroy);
  refreshBtn.addEventListener("click", () => void refreshLibrary());
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderList, SEARCH_DEBOUNCE_MS);
  });
  categorySelect.addEventListener("change", () => {
    populateSubcategories();
    renderList();
  });
  subcategorySelect.addEventListener("change", renderList);
  projectSelect.addEventListener("change", renderList);
  favBtn.addEventListener("click", () => {
    favoriteOnly = !favoriteOnly;
    favBtn.classList.toggle("chip-active", favoriteOnly);
    renderList();
  });
  resetBtn.addEventListener("click", () => {
    searchInput.value = "";
    categorySelect.value = "";
    populateSubcategories();
    subcategorySelect.value = "";
    projectSelect.value = "";
    favoriteOnly = false;
    favBtn.classList.remove("chip-active");
    renderList();
  });
  detailBackBtn.addEventListener("click", () => {
    selectedPrompt = null;
    detailView.classList.add("hidden");
    browserView.classList.remove("hidden");
  });
  detailCopyBtn.addEventListener("click", () => {
    if (selectedPrompt) void doCopy(selectedPrompt, detailCopyBtn);
  });
  detailInsertBtn.addEventListener("click", () => {
    if (selectedPrompt) doInsert(selectedPrompt);
  });

  // Initial load
  void refreshLibrary();
})();
