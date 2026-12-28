(() => {
  "use strict";

  const OVERLAY_ROOT_ID = "prompty-glass-overlay-root-v1";
  const SUPPORTED_INPUT_TYPES = new Set(["", "text", "search"]);

  function normalizeForVerification(str) {
    return String(str ?? "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .trim();
  }

  /**
   * Proves a new copy of `insertedText` was appended after `beforeText` without
   * overwriting `beforeText`, even when `beforeText` already contains identical copies.
   * Tolerates editor line-break normalization (\r\n -> \n, \n\n -> \n) on the boundary.
   */
  function verifyAppendedText(beforeText, afterText, insertedText) {
    const beforeNorm = normalizeForVerification(beforeText);
    const afterNorm = normalizeForVerification(afterText);
    const insertedNorm = normalizeForVerification(insertedText);
    if (insertedNorm.length === 0) return false;

    if (beforeNorm.length === 0) {
      return afterNorm === insertedNorm;
    }
    if (!afterNorm.startsWith(beforeNorm)) {
      return false;
    }
    const appendedSuffix = afterNorm.slice(beforeNorm.length).trim();
    return appendedSuffix === insertedNorm;
  }

  function isVisibleEditable(el) {
    if (!el || typeof el !== "object") return false;
    if (el.isConnected === false) return false;
    if (el.id === OVERLAY_ROOT_ID) return false;
    if (typeof el.closest === "function" && el.closest(`#${OVERLAY_ROOT_ID}`)) return false;
    if (el.disabled || el.readOnly) return false;
    if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return false;
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        const style = window.getComputedStyle(el);
        if (style && (style.display === "none" || style.visibility === "hidden")) return false;
      } catch {
        // Ignore computedStyle errors in synthetic DOMs
      }
    }
    return true;
  }

  function isSupportedTextControl(el) {
    if (!el || typeof el !== "object") return false;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const t = String(el.type || "").toLowerCase();
      return SUPPORTED_INPUT_TYPES.has(t);
    }
    return false;
  }

  function getNativeValueSetter(el) {
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" && typeof HTMLTextAreaElement !== "undefined") {
      return Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set || null;
    }
    if (tag === "INPUT" && typeof HTMLInputElement !== "undefined") {
      return Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set || null;
    }
    return null;
  }

  function createInputEvent(insertChunk) {
    if (typeof InputEvent === "function") {
      try {
        return new InputEvent("input", {
          bubbles: true,
          cancelable: false,
          inputType: "insertText",
          data: insertChunk,
        });
      } catch {
        // Fallback to standard Event below
      }
    }
    return new Event("input", { bubbles: true });
  }

  /**
   * P2-2: Uses native prototype value setter for React-controlled textarea/input elements,
   * appends preserving existing content, places caret at end, and verifies exact appended suffix.
   */
  function insertIntoTextControl(el, text) {
    if (!isVisibleEditable(el) || !isSupportedTextControl(el)) {
      return { ok: false, reason: "Target input is unsupported or unavailable. Use Copy instead." };
    }

    const existing = typeof el.value === "string" ? el.value : "";
    const insertChunk = existing.length > 0 ? `\n\n${text}` : text;
    const nextValue = existing + insertChunk;

    el.focus?.();
    const nativeSetter = getNativeValueSetter(el);
    if (nativeSetter) {
      nativeSetter.call(el, nextValue);
    } else {
      el.value = nextValue;
    }

    if (typeof el.setSelectionRange === "function") {
      try {
        el.setSelectionRange(nextValue.length, nextValue.length);
      } catch {
        // Ignore selection errors on input types that disallow selectionRange
      }
    }

    el.dispatchEvent?.(createInputEvent(insertChunk));
    el.dispatchEvent?.(new Event("change", { bubbles: true }));

    if (el.isConnected === false) {
      return { ok: false, reason: "Editor was detached during insertion. Use Copy instead." };
    }
    const current = typeof el.value === "string" ? el.value : "";
    return verifyAppendedText(existing, current, text)
      ? { ok: true }
      : { ok: false, reason: "Editor did not accept the inserted text. Use Copy instead." };
  }

  /**
   * P2-1: Standards-based contenteditable insertion for ProseMirror editors.
   * Preserves existing paragraphs by collapsing selection to the end and using execCommand("insertText").
   * Fails closed without destructive textContent replacement and proves new appended suffix.
   */
  function insertIntoContentEditable(el, text, doc) {
    if (!isVisibleEditable(el)) {
      return { ok: false, reason: "Rich editor is detached or unavailable. Use Copy instead." };
    }
    if (!doc || typeof doc.execCommand !== "function") {
      return {
        ok: false,
        reason: "Safe rich-editor insertion is unavailable in this context. Use Copy instead.",
      };
    }

    const beforeText = String(el.textContent || "");
    const insertChunk = beforeText.trim().length > 0 ? `\n\n${text}` : text;

    el.focus?.();

    const view = doc.defaultView || (typeof window !== "undefined" ? window : null);
    const selection = view && typeof view.getSelection === "function" ? view.getSelection() : null;
    if (selection && typeof doc.createRange === "function") {
      try {
        const range = doc.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      } catch {
        return {
          ok: false,
          reason: "Could not safely position caret in rich editor. Use Copy instead.",
        };
      }
    }

    let commandOk = false;
    try {
      commandOk = Boolean(doc.execCommand("insertText", false, insertChunk));
    } catch {
      commandOk = false;
    }

    if (!commandOk) {
      return {
        ok: false,
        reason: "Rich editor declined safe text insertion. Use Copy instead.",
      };
    }
    if (el.isConnected === false) {
      return {
        ok: false,
        reason: "Rich editor was detached during insertion. Use Copy instead.",
      };
    }

    const afterText = String(el.textContent || "");
    return verifyAppendedText(beforeText, afterText, text)
      ? { ok: true }
      : { ok: false, reason: "Rich editor did not reflect the newly inserted text. Use Copy instead." };
  }

  function findChatGptEditor(doc) {
    const el = doc.querySelector("#prompt-textarea");
    return isVisibleEditable(el) ? el : null;
  }

  function findClaudeEditor(doc) {
    const el = doc.querySelector('div.ProseMirror[contenteditable="true"]');
    return isVisibleEditable(el) ? el : null;
  }

  function findGenericEditor(doc) {
    const active = doc.activeElement;
    if (active && isVisibleEditable(active) && isSupportedTextControl(active)) {
      return active;
    }
    const candidates = doc.querySelectorAll('textarea, input[type="text"], input[type="search"], input:not([type])');
    for (const el of candidates) {
      if (isVisibleEditable(el) && isSupportedTextControl(el)) return el;
    }
    return null;
  }

  function detectEditor(doc = document, hostname = typeof location !== "undefined" ? location.hostname : "") {
    const host = String(hostname || "").toLowerCase();

    if (host === "chatgpt.com" || host === "chat.openai.com") {
      const el = findChatGptEditor(doc);
      if (el) return { adapter: "chatgpt", element: el };
    }
    if (host === "claude.ai") {
      const el = findClaudeEditor(doc);
      if (el) return { adapter: "claude", element: el };
    }
    if (host === "gemini.google.com") {
      return { adapter: "gemini", element: null, copyOnly: true };
    }

    const generic = findGenericEditor(doc);
    if (generic) return { adapter: "generic", element: generic };
    return null;
  }

  function insertPromptText(text, opts = {}) {
    if (typeof text !== "string" || text.length === 0) {
      return { ok: false, reason: "Prompt content is empty." };
    }
    const doc = opts.doc ?? document;
    const hostname = opts.hostname ?? (typeof location !== "undefined" ? location.hostname : "");
    const target = detectEditor(doc, hostname);
    if (!target) {
      return {
        ok: false,
        reason: "No supported text editor detected on this page. Use Copy instead.",
      };
    }

    // Temporary Gemini Copy-only safety policy until Quill/editor synchronization is live-verified
    if (target.adapter === "gemini" || target.copyOnly) {
      return {
        ok: false,
        adapter: "gemini",
        reason: "Gemini direct insertion is not yet verified. Please use Copy instead.",
      };
    }

    const el = target.element;
    const isContentEditable =
      el.isContentEditable === true ||
      (typeof el.getAttribute === "function" && el.getAttribute("contenteditable") === "true");

    const res = isContentEditable
      ? insertIntoContentEditable(el, text, doc)
      : insertIntoTextControl(el, text);

    return res.ok
      ? { ok: true, adapter: target.adapter }
      : { ok: false, adapter: target.adapter, reason: res.reason };
  }

  globalThis.__promptyEditorAdapters = Object.freeze({
    OVERLAY_ROOT_ID,
    verifyAppendedText,
    detectEditor,
    insertPromptText,
  });
})();
