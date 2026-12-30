# Prompty Stage 1 — Local Backend, Admin Security & Licensing Foundation

## 1. Backend Technology Choice
- **Runtime:** Node.js (v22+ / v26 LTS) + TypeScript (`strict: true`).
- **HTTP server:** Node built-in `node:http` (zero extra runtime dependencies beyond `zod` already present in the workspace, zero `npm install` bloat, directly Cloud Run compatible via `PORT`).
- **Validation:** `zod` for environment and schema validation.
- **Testing:** Node built-in `node:test` + `node:assert/strict`.

## 2. Admin Authentication Decision: Firebase Auth vs Google OIDC
Production IdP selection remains deferred until separately authorized. Both integrate behind `IdentityVerifier.verifyBearerToken(token) -> VerifiedIdentity | null`:

| Factor | Firebase Auth | Google OIDC (Google Identity / Workspace) |
|---|---|---|
| **Setup & Cost** | Simple SDK, free tier for admin user counts, built-in MFA | Native Google Workspace / Cloud IAM alignment, zero Firebase dependency |
| **Token verification** | `firebase-admin` `verifyIdToken(token, true)` (checks revocation) | Verify RS256 ID token against Google JWKS (`iss`, `aud`, `exp`, `email_verified`) |
| **Authorization** | Identity ONLY — roles/allowlist still enforced server-side via `adminUsers` | Identity ONLY — roles/allowlist still enforced server-side via `adminUsers` |

## 3. RBAC Permission Matrix (`backend/src/auth/rbac.ts`)
| Permission | `super_admin` | `support` | `viewer` |
|---|---|---|---|
| `dashboard:read` | Yes | Yes | Yes |
| `customers:read` | Yes | Yes | Yes |
| `customers:write` | Yes | No (policy-deferred) | No |
| `licenses:read` | Yes | Yes | Yes |
| `licenses:issue` | Yes | No (policy-deferred) | No |
| `licenses:revoke` | Yes | No (policy-deferred) | No |
| `activations:read` | Yes | Yes | Yes |
| `activations:manage` | Yes | No (policy-deferred) | No |
| `admins:manage` | Yes | No | No |
| `audit:read` | Yes | Yes | Yes |
| `system:settings:write` | Yes | No | No |

## 4. Firestore Collections & Security Rules (`backend/firestore.rules`)
- **Stage 1 contracts:** `adminUsers`, `customers`, `licenses`, `activations`, `auditEvents`.
- **Deferred future collections:** `downloads` (Stage 4), `appEvents` (Stage 4), `subscriptions` (Stage 5), `orders` (Stage 5).
- **Indexes (future):** `licenses(customer_id, status)`, `activations(license_id, status)`, `auditEvents(timestamp DESC)`, `adminUsers(subject)`, `adminUsers(email)`.
- **Security rules:** `allow read, write: if false;` — server-side Cloud Run service account access only.

## 5. Licensing Cryptographic Contract & Cloud KMS Compatibility
- **Format:** `BASE64URL(header).BASE64URL(payload).BASE64URL(sig_p1363_64bytes)`.
- **Signing input:** UTF-8 bytes of `${headerB64}.${payloadB64}`; SHA-256 applied **once** by ECDSA P-256 (`ES256`).
- **Cloud KMS note (not live-tested in Stage 1):** Google Cloud KMS `EC_SIGN_P256_SHA256` returns ASN.1 DER signatures. Use `derSignatureToP1363()` in `backend/src/licensing/crypto.ts` before Base64URL encoding so WebCrypto (`src/services/licensing/licenseVerifier.ts`) verifies cleanly.

## 6. Local Development & Test Commands
```powershell
# TypeScript check (backend)
.\node_modules\.bin\tsc.cmd --project backend/tsconfig.json --noEmit

# Automated tests (offline, zero GCP)
node --test backend/tests/*.test.ts

# Start local backend (fail-closed auth, honest health endpoint)
node backend/src/index.ts
```
