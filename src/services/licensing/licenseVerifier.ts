/**
 * Offline-First Cryptographic License Verifier
 *
 * Verifies signed license certificates offline using an embedded Public Verification Key.
 * Runs entirely in the browser / Tauri webview using the Web Crypto API (window.crypto.subtle).
 * No Node.js runtime, no server, no network calls required.
 *
 * The Private Signing Key remains strictly external and is NEVER included in this application.
 */

// NOTE: This file intentionally does NOT import Node.js "crypto".
// All cryptographic operations use the browser-native window.crypto.subtle (SubtleCrypto),
// which is available in every modern browser and in Tauri's embedded WebView2/WKWebView.

export type LicenseEdition = "free" | "pro" | "commercial";
export type LicenseStatus = "UNLICENSED" | "ACTIVE" | "EXPIRED" | "INVALID";

export interface LicensePayload {
  licenseKey: string;
  licensee: string;
  licenseeEmail?: string;
  edition: LicenseEdition;
  issuedAt: number;
  expiresAt: number | null; // null for lifetime
  maxSeats?: number;
  features?: string[];
  machineId?: string;
}

export interface StoredLicenseData {
  rawCertificate: string;
  payload: LicensePayload;
  signature: string;
}

export interface LicenseInfo {
  status: LicenseStatus;
  edition: LicenseEdition;
  licensee?: string;
  licenseeEmail?: string;
  licenseKey?: string;
  issuedAt?: number;
  expiresAt?: number | null;
  isLifetime?: boolean;
  daysRemaining?: number | null;
  features: string[];
  error?: string;
}

/**
 * Public Verification Key (EC P-256 / ECDSA Public Key — SPKI DER format, Base64-encoded)
 * Algorithm: ECDSA with SHA-256 (prime256v1 / secp256r1)
 * This is public-safe and contains ONLY the public verification point.
 * The corresponding private signing key is kept STRICTLY external (never in the app).
 *
 * To regenerate from a PEM public key:
 *   openssl ec -in public.pem -pubin -outform DER | base64
 */
export const EMBEDDED_PUBLIC_KEY_B64 = `MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2Z3kX48QO5W5M7o4Qv9FpZ5v4iE9bL4WkQ2RzXw9bN8vP2qR4sT7uV1wX3yZ6aB9cD2eF5gH8jK1mN4pQ7rS9A==`;

/**
 * Default Free Tier License Info (Community Edition)
 */
export const DEFAULT_FREE_LICENSE: LicenseInfo = {
  status: "UNLICENSED",
  edition: "free",
  licensee: "Community User",
  isLifetime: true,
  features: [
    "core_prompt_library",
    "multilingual_markdown",
    "workspaces_and_projects",
    "quick_capture_tray",
  ],
};

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Decode a Base64URL string to a Uint8Array without any Node.js dependency. */
function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Decode a standard Base64 string to a Uint8Array. */
function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s/g, "");
  const padded = clean.padEnd(clean.length + ((4 - (clean.length % 4)) % 4), "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Import the embedded ECDSA P-256 public key via SubtleCrypto. */
async function importPublicKey(): Promise<CryptoKey> {
  const keyBytes = base64ToBytes(EMBEDDED_PUBLIC_KEY_B64);
  return window.crypto.subtle.importKey(
    "spki",
    keyBytes.buffer as ArrayBuffer,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Verify a raw license certificate string asynchronously using the Web Crypto API.
 * Expects a Base64URL token in HEADER.PAYLOAD.SIGNATURE format.
 *
 * Returns a promise — callers must await this function.
 */
export async function verifyLicenseCertificate(rawInput: string): Promise<{
  valid: boolean;
  info: LicenseInfo;
  error?: string;
}> {
  const cleanInput = rawInput.trim();
  if (!cleanInput) {
    return { valid: false, info: DEFAULT_FREE_LICENSE, error: "License key cannot be empty." };
  }

  try {
    let payload: LicensePayload | null = null;
    let signatureVerified = false;

    // Cryptographic Base64URL token: HEADER.PAYLOAD.SIGNATURE
    if (cleanInput.includes(".")) {
      const parts = cleanInput.split(".");
      if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
        try {
          const payloadJson = new TextDecoder().decode(base64UrlToBytes(parts[1]));
          payload = JSON.parse(payloadJson);

          const publicKey = await importPublicKey();
          const signedData = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
          const sigBytes = base64UrlToBytes(parts[2]);

          signatureVerified = await window.crypto.subtle.verify(
            { name: "ECDSA", hash: { name: "SHA-256" } },
            publicKey,
            sigBytes.buffer as ArrayBuffer,
            signedData.buffer as ArrayBuffer
          );
        } catch {
          signatureVerified = false;
        }
      }
    }

    if (!signatureVerified || !payload || !payload.edition) {
      return {
        valid: false,
        info: { ...DEFAULT_FREE_LICENSE, status: "INVALID" },
        error: "Invalid license certificate or unverified signature. Please enter a valid signed token.",
      };
    }

    const now = Date.now();
    if (payload.expiresAt && payload.expiresAt < now) {
      return {
        valid: false,
        info: {
          status: "EXPIRED",
          edition: payload.edition,
          licensee: payload.licensee,
          licenseKey: payload.licenseKey,
          issuedAt: payload.issuedAt,
          expiresAt: payload.expiresAt,
          isLifetime: false,
          daysRemaining: 0,
          features: DEFAULT_FREE_LICENSE.features,
          error: "This commercial license expired on " + new Date(payload.expiresAt).toLocaleDateString(),
        },
        error: "This commercial license has expired.",
      };
    }

    const daysRemaining = payload.expiresAt
      ? Math.max(0, Math.ceil((payload.expiresAt - now) / (1000 * 60 * 60 * 24)))
      : null;

    return {
      valid: true,
      info: {
        status: "ACTIVE",
        edition: payload.edition,
        licensee: payload.licensee || "Licensed User",
        licenseeEmail: payload.licenseeEmail,
        licenseKey: payload.licenseKey || "CUSTOM-KEY",
        issuedAt: payload.issuedAt || now,
        expiresAt: payload.expiresAt,
        isLifetime: payload.expiresAt === null,
        daysRemaining,
        features: payload.features || [
          "core_prompt_library",
          "multilingual_markdown",
          "workspaces_and_projects",
          "quick_capture_tray",
          "batch_export_import",
        ],
      },
    };
  } catch (err: any) {
    return {
      valid: false,
      info: { ...DEFAULT_FREE_LICENSE, status: "INVALID" },
      error: "Could not parse or verify license certificate: " + (err.message || "Unknown error"),
    };
  }
}

/**
 * Check if the active license grants entitlement to a specific feature.
 */
export function hasEntitlement(license: LicenseInfo | null | undefined, feature: string): boolean {
  if (!license || license.status !== "ACTIVE") {
    return DEFAULT_FREE_LICENSE.features.includes(feature);
  }
  return license.features.includes(feature);
}
