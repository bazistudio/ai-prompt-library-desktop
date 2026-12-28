# AI Prompt Library — Browser Extension Bridge API Contract (`v1.0`)

> **Implementation Status (Phase 1C-2):** The local Rust HTTP bridge, security middleware (Host/Origin validation, CSPRNG 256-bit pairing tokens, Windows Credential Manager storage, constant-time Bearer auth, rate limiting, `423 Locked` enforcement), and authenticated read-only `/api/v1/*` endpoints are implemented in `src-tauri/src/extension_bridge/`. Desktop React snapshot sync (Phase 1D) and the Chrome Extension (Phase 2) are upcoming.

---

## 1. API Identity & Versioning

- **API Version:** `1.0`
- **Base Path:** `/api/v1`
- **Default Bind Address:** `http://127.0.0.1:47821` (strictly loopback; port configurable within unprivileged localhost range)
- **Content-Type:** `application/json; charset=utf-8` for all request/response bodies
- **HTTP Methods Allowed in v1:** `GET` and `OPTIONS` (preflight) only. All write methods (`POST`, `PUT`, `PATCH`, `DELETE`) MUST return `405 Method Not Allowed`.
- **Source of Truth:** The AI Prompt Library Desktop application remains the sole source of truth. The Rust bridge serves an **in-memory, read-only snapshot** synchronized from the desktop app and is never a separate database.

### Backward-Compatibility Policy
- Additive fields in JSON responses are backward-compatible within `v1.x`.
- Removing, renaming, or changing the type of existing fields, or changing authentication semantics, requires a new major path prefix (`/api/v2`).
- Every successful JSON payload includes `apiVersion: "1.0"` so extensions (Chrome, and future Edge/Firefox builds) can verify compatibility.

### Standard Error Response Contract
All `4xx` and `5xx` responses return:

```json
{
  "apiVersion": "1.0",
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Missing or invalid bearer token."
  }
}
```

---

## 2. Endpoints (Strictly Read-Only)

### 2.1 `GET /api/v1/health`
- **Authentication:** None (localhost-only, subject to Host and Origin validation).
- **Purpose:** Allows the extension background service worker to detect whether the desktop app is running and whether the bridge is enabled.
- **Data Minimization:** MUST NOT expose desktop lock state (`locked`), prompt counts, titles, content, filesystem paths, usernames, or pairing tokens to unauthenticated clients.
- **200 OK Response:**
```json
{
  "apiVersion": "1.0",
  "status": "ok",
  "bridgeEnabled": true,
  "snapshotVersion": 12,
  "syncedAt": 1765690000000
}
```

### 2.2 `GET /api/v1/prompts`
- **Authentication:** Required (`Authorization: Bearer <token>`).
- **Lock-State Enforcement:** Returns `423 Locked` when `isLocked === true`.
- **Query Parameters (strict validation — duplicate or unknown parameters return `400 Bad Request`):**
  - `search` (`string`, optional, max 200 chars): Case-insensitive substring match against `title`, `description`, `current_content`, and `tags`.
  - `categoryId` (`string`, optional, max 128 chars): Filter by exact `category_id` (or `category` fallback if `category_id` is absent).
  - `projectId` (`string`, optional, max 128 chars): Filter by exact `project_id`.
  - `favorite` (`"true" | "false"`, optional): Strict boolean filter on `is_favorite`.
  - `limit` (`integer`, optional): Page size. Default: `50`. Allowed range: `1..=200`. Values `< 1`, `> 200`, or non-integer return `400 Bad Request`.
  - `offset` (`integer`, optional): Zero-based offset. Default: `0`. Negative or non-integer values return `400 Bad Request`.
- **Stable Sorting:** Sorted deterministically by `updated_at DESC`, then `id ASC`.
- **Empty-Result Behavior:** Returns `200 OK` with `items: []`, `total: 0`, `hasMore: false`.
- **200 OK Response:**
```json
{
  "apiVersion": "1.0",
  "items": [],
  "pagination": {
    "total": 0,
    "limit": 50,
    "offset": 0,
    "hasMore": false
  },
  "snapshotVersion": 12,
  "syncedAt": 1765690000000
}
```

### 2.3 `GET /api/v1/prompts/:id`
- **Authentication:** Required (`Authorization: Bearer <token>`).
- **Lock-State Enforcement:** Returns `423 Locked` when `isLocked === true`.
- **Purpose:** Returns a single prompt by `id`, including full `current_content` and `versions[]`.
- **Validation:** Malformed IDs (empty, `> 128` chars, `..`, path separators, control chars) or unexpected query parameters return `400 Bad Request`.
- **Missing-Record Behavior:** Returns `404 Not Found` with error code `PROMPT_NOT_FOUND`.
- **200 OK Response:**
```json
{
  "apiVersion": "1.0",
  "prompt": {},
  "snapshotVersion": 12,
  "syncedAt": 1765690000000
}
```

### 2.4 `GET /api/v1/categories`
- **Authentication:** Required (`Authorization: Bearer <token>`).
- **Lock-State Enforcement:** Returns `423 Locked` when `locked === true`.
- **200 OK Response:**
```json
{
  "apiVersion": "1.0",
  "categories": [],
  "subcategories": [],
  "snapshotVersion": 12,
  "syncedAt": 1765690000000
}
```

### 2.5 `GET /api/v1/projects`
- **Authentication:** Required (`Authorization: Bearer <token>`).
- **Lock-State Enforcement:** Returns `423 Locked` when `locked === true`.
- **200 OK Response:**
```json
{
  "apiVersion": "1.0",
  "projects": [],
  "snapshotVersion": 12,
  "syncedAt": 1765690000000
}
```

---

## 3. Security Invariants (Required in Phases 1B–1C — Not Yet Implemented)

1. **Strict Localhost Binding:** Server MUST bind exclusively to `127.0.0.1` (never `0.0.0.0` or LAN interfaces).
2. **Bearer-Token Authentication:** All data endpoints MUST require `Authorization: Bearer <token>`. CORS MUST NEVER be treated as an authentication mechanism.
3. **Secure Token Generation:** Pairing tokens MUST be generated in Rust using a CSPRNG with at least 256 bits of entropy (e.g., 64-char hex or base64url).
4. **Token Rotation & Revocation:** Desktop Settings MUST allow one-click token rotation and revocation; rotated/revoked tokens MUST be invalidated immediately in memory.
5. **Constant-Time Credential Comparison:** Bearer tokens MUST be compared using constant-time equality to prevent timing side-channels.
6. **Host-Header Validation (DNS Rebinding Protection):** Reject any request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` with `403 Forbidden`.
7. **Origin Validation:** Reject requests carrying a web-page `Origin` (e.g., `https://evil.example`). Permit only trusted extension origins (`chrome-extension://`, and future `moz-extension://`) for CORS headers.
8. **No Webpage Access to Credentials:** Pairing tokens MUST reside exclusively in the extension's trusted Background Service Worker (`chrome.storage.local`). Content scripts and webpage JS MUST NEVER receive or access the Bearer token.
9. **Desktop Lock-State Enforcement:** When the desktop Lock Screen is active, data endpoints MUST return `423 Locked` and withhold prompt content.
10. **No Write Endpoints in v1:** No create, update, or delete routes are exposed in `/api/v1`.
11. **No Prompt Content in Unauthenticated Responses:** Neither `/api/v1/health` nor any error response may leak prompt titles, bodies, tags, or metadata.
12. **Snapshot Sanitization:** The synchronized snapshot MUST NOT include pairing tokens, password/PIN hashes, license secrets, desktop filesystem paths, or unnecessary personal information.

---

## 4. Offline & Synchronization Behavior

- **Snapshot Versioning:** Every desktop-to-Rust push increments a monotonic `snapshotVersion` and updates `syncedAt` (Unix ms).
- **Last-Known-Good Cache:** The extension background service worker caches the last successfully fetched prompts, categories, and projects in `chrome.storage.local` alongside `snapshotVersion` and `syncedAt`.
- **Cache Invalidation:** When the desktop app is reachable and `snapshotVersion` increases, the background worker refreshes the cache. If the desktop app reports `423 Locked`, the extension MUST NOT serve cached prompts while locked (or must clearly respect the lock state).
- **Desktop Disconnection:** When `127.0.0.1:47821` is unreachable, the extension gracefully falls back to the last-known-good local cache and displays an explicit **Offline (Cached)** indicator.
- **Stale Snapshot Indicators:** The UI displays the last synced timestamp (`syncedAt`) when offline or when a refresh fails.
- **Explicit Cache Clearing:** Users can clear the local extension cache at any time (and disconnect/unpair) from the extension settings panel.

---

## 5. Error Codes

| HTTP Status | Error Code | Condition |
| :--- | :--- | :--- |
| `400 Bad Request` | `INVALID_QUERY_PARAM` | Malformed `limit`, `offset`, or `favorite` query parameter. |
| `401 Unauthorized` | `UNAUTHORIZED` | Missing, malformed, or invalid `Authorization: Bearer` token. |
| `403 Forbidden` | `FORBIDDEN_HOST_OR_ORIGIN` | Invalid `Host` header (DNS rebinding) or disallowed `Origin`. |
| `404 Not Found` | `NOT_FOUND` / `PROMPT_NOT_FOUND` | Unknown route or prompt ID does not exist in snapshot. |
| `405 Method Not Allowed` | `METHOD_NOT_ALLOWED` | Non-`GET`/`OPTIONS` HTTP method attempted on a read-only route. |
| `423 Locked` | `DESKTOP_LOCKED` | Desktop application Lock Screen is active. |
| `429 Too Many Requests` | `RATE_LIMITED` | Too many failed auth attempts or excessive polling (if rate limiting is enabled). |
| `500 Internal Server Error` | `INTERNAL_ERROR` | Unexpected bridge serialization or lock error (no stack traces leaked). |


---

## Stage 3B-2 — Authenticated Capture Write Endpoint

### `POST /api/v1/prompts`

Persists an explicitly user-captured text selection into Prompty Desktop via `createPrompt()` with synchronous Tauri persistence acknowledgment (never returns HTTP 201 before persistence succeeds).

- **Required Headers:**
  - `Host: 127.0.0.1:47821`
  - `Origin: chrome-extension://<registered-extension-id>`
  - `Authorization: Bearer <token>`
  - `Content-Type: application/json`
- **Maximum Request Body:** `65,536` bytes (64 KiB) — larger bodies return `413 PAYLOAD_TOO_LARGE`.
- **CORS:** Exact registered `Origin` only (`Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Authorization, Content-Type`).
- **Request Body (`camelCase`, unknown fields rejected):**
  - `clientRequestId` (required, 1–128 chars, within-session idempotency key)
  - `title` (required, 1–200 chars)
  - `content` (required, 1–32,768 chars)
  - `description` (optional, max 500 chars)
  - `categoryId` (optional, validated authoritatively by Desktop)
  - `subcategoryId` (optional, validated against parent `categoryId` by Desktop)
  - `projectId` (optional, validated authoritatively by Desktop)
  - `tags` (optional array, max 10 tags, 1–50 chars each)
- **Responses:**
  - `201 Created`: `{ "apiVersion": "1.0", "status": "saved", "promptId": "...", "duplicate": false }`
  - `200 OK`: `{ "apiVersion": "1.0", "status": "saved", "promptId": "...", "duplicate": true }` (within-session idempotent replay)
  - `400 INVALID_PAYLOAD`, `401 UNAUTHORIZED`, `403 FORBIDDEN_HOST_OR_ORIGIN`, `409 CAPTURE_IN_FLIGHT` / `IDEMPOTENCY_KEY_MISMATCH`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `423 DESKTOP_LOCKED`, `429 RATE_LIMITED`, `503 DESKTOP_UNAVAILABLE`, `504 GATEWAY_TIMEOUT`.
