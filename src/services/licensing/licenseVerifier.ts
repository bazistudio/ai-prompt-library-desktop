/**
 * Offline-First Cryptographic License Verifier (Stage 1 Hardened Foundation)
 *
 * Verifies compact 3-part ES256 (ECDSA P-256 + SHA-256, 64-byte IEEE-P1363 `r || s`)
 * license certificates offline via Web Crypto API (`window.crypto.subtle`).
 *
 * Security invariants:
 * - Zero private signing keys in this file, frontend bundle, or desktop installer.
 * - No fabricated placeholder public key (empty key ring fails closed until real
 *   commercial KMS / developer public keys are provisioned in a separately authorized stage).
 * - Strict header, payload, product_id, version, key_id, channel, expiration,
 *   entitlement, and device-binding validation.
 */

export type LicenseEdition = "free" | "pro" | "commercial" | "developer";
export type LicenseChannel = "commercial" | "developer";
export type LicenseStatus = "UNLICENSED" | "ACTIVE" | "EXPIRED" | "INVALID";

export const PROMPTY_PRODUCT_ID = "com.bazistudio.aipromptlibrary";
export const SUPPORTED_CERTIFICATE_VERSION = 1;
export const EXPECTED_TOKEN_TYPE = "PROMPTY-LIC";
export const EXPECTED_ALGORITHM = "ES256";
export const P256_SIGNATURE_LENGTH = 64;

const COMMERCIAL_ONLY_FEATURES = new Set<string>([
  "commercial_use_rights",
  "priority_offline_support",
]);

export interface LicenseHeader {
  alg: "ES256";
  typ: "PROMPTY-LIC";
  ver: 1;
  kid: string;
}

export interface LicenseDeviceBinding {
  mode: "bound" | "multi_device_personal";
  device_hash?: string;
}

export interface LicensePayload {
  certificate_version: 1;
  license_id: string;
  product_id: string;
  license_type: LicenseChannel;
  key_id: string;
  licensee: string;
  licensee_email?: string;
  issued_at: number;
  expires_at: number | null;
  entitlement: {
    edition: "pro" | "commercial" | "developer";
    features: string[];
  };
  device_binding: LicenseDeviceBinding;
}

export interface PublicKeyEntry {
  keyId: string;
  channel: LicenseChannel;
  spkiDerB64: string;
  revoked?: boolean;
}

export interface LicenseInfo {
  status: LicenseStatus;
  edition: LicenseEdition;
  licenseType?: LicenseChannel;
  licensee?: string;
  licenseeEmail?: string;
  licenseKey?: string;
  keyId?: string;
  issuedAt?: number;
  expiresAt?: number | null;
  isLifetime?: boolean;
  daysRemaining?: number | null;
  features: string[];
  error?: string;
}

/**
 * Embedded Public Verification Key Ring (SPKI DER Base64, keyed by `kid`).
 * Intentionally empty in Stage 1 — real commercial (Cloud KMS) and developer public keys
 * will be populated only when key generation is explicitly authorized.
 * Fail-closed: any certificate referencing an unknown or revoked `kid` is rejected.
 */
export const EMBEDDED_PUBLIC_KEYS: Readonly<Record<string, PublicKeyEntry>> = {};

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
// Strict encoding helpers
// ---------------------------------------------------------------------------

const STRICT_BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64UrlStrict(b64url: string): Uint8Array | null {
  if (!b64url || !STRICT_BASE64URL_RE.test(b64url) || b64url.length % 4 === 1) {
    return null;
  }
  try {
    const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), "=");
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (bytesToBase64Url(bytes) !== b64url) {
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

function decodeStandardBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s/g, "");
  const padded = clean.padEnd(clean.length + ((4 - (clean.length % 4)) % 4), "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importPublicKey(spkiDerB64: string): Promise<CryptoKey> {
  const keyBytes = decodeStandardBase64(spkiDerB64);
  return globalThis.crypto.subtle.importKey(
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

export async function verifyLicenseCertificate(
  rawInput: string,
  keyRing: Readonly<Record<string, PublicKeyEntry>> = EMBEDDED_PUBLIC_KEYS,
  nowMs: number = Date.now()
): Promise<{
  valid: boolean;
  info: LicenseInfo;
  error?: string;
}> {
  const cleanInput = rawInput.trim();
  if (!cleanInput) {
    return { valid: false, info: DEFAULT_FREE_LICENSE, error: "License key cannot be empty." };
  }

  const invalid = (error: string) => ({
    valid: false,
    info: { ...DEFAULT_FREE_LICENSE, status: "INVALID" as const, error },
    error,
  });

  try {
    const parts = cleanInput.split(".");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      return invalid("Malformed license certificate token.");
    }

    const [headerB64, payloadB64, sigB64] = parts;
    const headerBytes = decodeBase64UrlStrict(headerB64);
    const payloadBytes = decodeBase64UrlStrict(payloadB64);
    const sigBytes = decodeBase64UrlStrict(sigB64);

    if (!headerBytes || !payloadBytes || !sigBytes) {
      return invalid("License certificate contains invalid Base64URL encoding.");
    }

    if (sigBytes.length !== P256_SIGNATURE_LENGTH) {
      return invalid("Invalid ECDSA P-256 signature length.");
    }

    let parsedHeader: unknown;
    let parsedPayload: unknown;
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      parsedHeader = JSON.parse(decoder.decode(headerBytes));
      parsedPayload = JSON.parse(decoder.decode(payloadBytes));
    } catch {
      return invalid("License certificate header or payload is not valid JSON.");
    }

    if (!parsedHeader || typeof parsedHeader !== "object" || Array.isArray(parsedHeader)) {
      return invalid("Invalid license header.");
    }
    const h = parsedHeader as Record<string, unknown>;
    if (h.alg !== EXPECTED_ALGORITHM) {
      return invalid("Unsupported license signature algorithm.");
    }
    if (h.typ !== EXPECTED_TOKEN_TYPE || typeof h.kid !== "string" || !h.kid.trim()) {
      return invalid("Invalid license header metadata.");
    }
    if (h.ver !== SUPPORTED_CERTIFICATE_VERSION) {
      return invalid("Unsupported license certificate version.");
    }

    if (!parsedPayload || typeof parsedPayload !== "object" || Array.isArray(parsedPayload)) {
      return invalid("Invalid license payload.");
    }
    const p = parsedPayload as Record<string, unknown>;

    if (p.certificate_version !== SUPPORTED_CERTIFICATE_VERSION) {
      return invalid("Unsupported certificate_version in payload.");
    }
    if (p.product_id !== PROMPTY_PRODUCT_ID) {
      return invalid("License certificate does not belong to Prompty.");
    }
    if (typeof p.key_id !== "string" || p.key_id !== h.kid) {
      return invalid("Header kid and payload key_id do not match.");
    }

    const keyEntry = keyRing[h.kid];
    if (!keyEntry) {
      return invalid("Unknown license signing key.");
    }
    if (keyEntry.revoked) {
      return invalid("License signing key has been revoked.");
    }
    if (p.license_type !== "commercial" && p.license_type !== "developer") {
      return invalid("Invalid license channel.");
    }
    if (p.license_type !== keyEntry.channel) {
      return invalid("License channel does not match signing key channel.");
    }

    // Verify ES256 signature (SHA-256 applied once over headerB64.payloadB64)
    const publicKey = await importPublicKey(keyEntry.spkiDerB64);
    const signedData = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const signatureVerified = await globalThis.crypto.subtle.verify(
      { name: "ECDSA", hash: { name: "SHA-256" } },
      publicKey,
      sigBytes.buffer as ArrayBuffer,
      signedData.buffer as ArrayBuffer
    );

    if (!signatureVerified) {
      return invalid("Invalid license signature.");
    }

    // Validate entitlement
    const ent = p.entitlement as Record<string, unknown> | undefined;
    if (
      !ent ||
      typeof ent !== "object" ||
      (ent.edition !== "pro" && ent.edition !== "commercial" && ent.edition !== "developer") ||
      !Array.isArray(ent.features) ||
      ent.features.length === 0 ||
      !ent.features.every((f) => typeof f === "string" && f.trim().length > 0)
    ) {
      return invalid("Invalid license entitlement.");
    }

    if (p.license_type === "developer") {
      if (ent.edition === "commercial") {
        return invalid("Developer license cannot grant commercial edition.");
      }
      for (const feat of ent.features as string[]) {
        if (COMMERCIAL_ONLY_FEATURES.has(feat)) {
          return invalid("Developer license cannot grant commercial-only entitlements.");
        }
      }
    }

    // Validate device_binding
    const binding = p.device_binding as Record<string, unknown> | undefined;
    if (!binding || typeof binding !== "object") {
      return invalid("Missing device_binding in license certificate.");
    }
    if (p.license_type === "developer" && binding.mode !== "multi_device_personal") {
      return invalid("Invalid device_binding mode for developer license.");
    }
    if (
      p.license_type === "commercial" &&
      (binding.mode !== "bound" ||
        typeof binding.device_hash !== "string" ||
        binding.device_hash.trim().length < 16)
    ) {
      return invalid("Invalid device_binding for commercial license.");
    }

    // Validate expiration
    const payload = parsedPayload as LicensePayload;
    if (payload.expires_at !== null) {
      if (typeof payload.expires_at !== "number" || !Number.isFinite(payload.expires_at)) {
        return invalid("Invalid license expiration timestamp.");
      }
      if (payload.expires_at <= nowMs) {
        return {
          valid: false,
          info: {
            status: "EXPIRED",
            edition: payload.entitlement.edition,
            licenseType: payload.license_type,
            licensee: payload.licensee,
            licenseKey: payload.license_id,
            keyId: payload.key_id,
            issuedAt: payload.issued_at,
            expiresAt: payload.expires_at,
            isLifetime: false,
            daysRemaining: 0,
            features: DEFAULT_FREE_LICENSE.features,
            error: "This license certificate has expired.",
          },
          error: "This license certificate has expired.",
        };
      }
    }

    const daysRemaining =
      payload.expires_at !== null
        ? Math.max(0, Math.ceil((payload.expires_at - nowMs) / (1000 * 60 * 60 * 24)))
        : null;

    return {
      valid: true,
      info: {
        status: "ACTIVE",
        edition: payload.entitlement.edition,
        licenseType: payload.license_type,
        licensee: payload.licensee || "Licensed User",
        licenseeEmail: payload.licensee_email,
        licenseKey: payload.license_id,
        keyId: payload.key_id,
        issuedAt: payload.issued_at,
        expiresAt: payload.expires_at,
        isLifetime: payload.expires_at === null,
        daysRemaining,
        features: payload.entitlement.features,
      },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown verification error";
    return invalid(`Could not parse or verify license certificate: ${message}`);
  }
}

export function hasEntitlement(license: LicenseInfo | null | undefined, feature: string): boolean {
  if (!license || license.status !== "ACTIVE") {
    return DEFAULT_FREE_LICENSE.features.includes(feature);
  }
  return license.features.includes(feature);
}
