import crypto from "node:crypto";

export const PROMPTY_PRODUCT_ID = "com.bazistudio.aipromptlibrary";
export const SUPPORTED_CERTIFICATE_VERSION = 1;
export const EXPECTED_TOKEN_TYPE = "PROMPTY-LIC";
export const EXPECTED_ALGORITHM = "ES256";
export const P256_SIGNATURE_LENGTH = 64; // IEEE-P1363 raw (r || s), 32 bytes each
// NIST P-256 (secp256r1 / prime256v1) subgroup order n
export const P256_ORDER =
  0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export type LicenseChannel = "commercial" | "developer";

export const COMMERCIAL_ONLY_FEATURES = new Set<string>([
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

export interface LicenseEntitlement {
  edition: "pro" | "commercial" | "developer";
  features: string[];
}

export interface LicenseCertificatePayload {
  certificate_version: 1;
  license_id: string;
  product_id: string;
  license_type: LicenseChannel;
  key_id: string;
  licensee: string;
  licensee_email?: string;
  issued_at: number;
  expires_at: number | null;
  entitlement: LicenseEntitlement;
  device_binding: LicenseDeviceBinding;
}

export interface PublicKeyEntry {
  keyId: string;
  channel: LicenseChannel;
  spkiDerB64: string;
  revoked?: boolean;
}

export type LicenseVerificationErrorCode =
  | "EMPTY_TOKEN"
  | "MALFORMED_TOKEN"
  | "INVALID_BASE64URL"
  | "INVALID_JSON"
  | "UNSUPPORTED_ALGORITHM"
  | "INVALID_HEADER"
  | "UNSUPPORTED_VERSION"
  | "WRONG_PRODUCT"
  | "UNKNOWN_KEY_ID"
  | "MISMATCHED_KEY_ID"
  | "REVOKED_KEY"
  | "CHANNEL_MISMATCH"
  | "INVALID_SIGNATURE_LENGTH"
  | "INVALID_SIGNATURE"
  | "EXPIRED_CERTIFICATE"
  | "INVALID_ENTITLEMENT"
  | "DEVELOPER_COMMERCIAL_ENTITLEMENT_FORBIDDEN"
  | "INVALID_DEVICE_BINDING";

export type VerifyCertificateResult =
  | {
      valid: true;
      header: LicenseHeader;
      payload: LicenseCertificatePayload;
    }
  | {
      valid: false;
      code: LicenseVerificationErrorCode;
      error: string;
    };

const STRICT_BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function decodeBase64UrlStrict(input: string): Uint8Array | null {
  if (!input || !STRICT_BASE64URL_RE.test(input)) {
    return null;
  }
  if (input.length % 4 === 1) {
    return null;
  }
  const bytes = Buffer.from(input, "base64url");
  // Re-encode check guarantees canonical unpadded Base64URL with no stray bits
  if (bytes.toString("base64url") !== input) {
    return null;
  }
  return new Uint8Array(bytes);
}

/**
 * Strictly parses and converts an ASN.1 DER-encoded ECDSA P-256 signature
 * (as returned by Google Cloud KMS `EC_SIGN_P256_SHA256`) into the canonical
 * 64-byte IEEE-P1363 format (`r || s`).
 *
 * Enforces:
 * - Canonical DER SEQUENCE and length encoding consuming the entire input
 * - Exactly two non-empty, canonical positive ASN.1 INTEGERs (`r`, `s`)
 * - Rejection of negative integers, redundant leading zeros, oversized integers,
 *   trailing bytes, and extra ASN.1 elements
 * - Exact P-256 scalar range: 1 <= r < n and 1 <= s < n
 */
export function derSignatureToP1363(der: Uint8Array): Uint8Array {
  let offset = 0;
  if (der.length < 8 || der[offset++] !== 0x30) {
    throw new Error("Invalid DER ECDSA signature: missing SEQUENCE tag.");
  }

  let seqLen = der[offset++]!;
  if ((seqLen & 0x80) !== 0) {
    const lenBytes = seqLen & 0x7f;
    if (lenBytes === 0 || lenBytes > 2 || offset + lenBytes > der.length) {
      throw new Error("Invalid DER ECDSA signature: malformed SEQUENCE length.");
    }
    if (der[offset] === 0x00) {
      throw new Error("Invalid DER ECDSA signature: non-canonical leading zero in length.");
    }
    seqLen = 0;
    for (let i = 0; i < lenBytes; i++) {
      seqLen = (seqLen << 8) | der[offset++]!;
    }
    if (seqLen < 0x80) {
      throw new Error("Invalid DER ECDSA signature: non-minimal long-form SEQUENCE length.");
    }
  }

  if (offset + seqLen !== der.length) {
    throw new Error("Invalid DER ECDSA signature: length mismatch.");
  }

  const readScalar = (label: "r" | "s"): Uint8Array => {
    if (offset >= der.length || der[offset++] !== 0x02) {
      throw new Error(`Invalid DER ECDSA signature: missing INTEGER tag for ${label}.`);
    }
    if (offset >= der.length) {
      throw new Error(`Invalid DER ECDSA signature: truncated INTEGER length for ${label}.`);
    }
    const intLen = der[offset++]!;
    // P-256 INTEGER is at most 33 bytes (32 bytes + 1 sign-protection 0x00), so short-form only
    if ((intLen & 0x80) !== 0 || intLen === 0 || offset + intLen > der.length) {
      throw new Error(`Invalid DER ECDSA signature: invalid INTEGER length for ${label}.`);
    }

    const slice = der.subarray(offset, offset + intLen);
    offset += intLen;

    // Reject negative ASN.1 INTEGER (most-significant bit set without 0x00 sign byte)
    if ((slice[0]! & 0x80) !== 0) {
      throw new Error(`Invalid DER ECDSA signature: negative INTEGER for ${label}.`);
    }

    // Validate canonical DER leading zero rules
    let stripped = slice;
    if (slice[0] === 0x00) {
      if (slice.length === 1) {
        throw new Error(`Invalid DER ECDSA signature: zero scalar for ${label}.`);
      }
      if ((slice[1]! & 0x80) === 0) {
        throw new Error(
          `Invalid DER ECDSA signature: redundant leading zero padding for ${label}.`
        );
      }
      stripped = slice.subarray(1);
    }

    if (stripped.length > 32) {
      throw new Error(`Invalid DER ECDSA signature: INTEGER exceeds 32 bytes for ${label}.`);
    }

    let scalar = 0n;
    for (let i = 0; i < stripped.length; i++) {
      scalar = (scalar << 8n) | BigInt(stripped[i]!);
    }
    if (scalar < 1n || scalar >= P256_ORDER) {
      throw new Error(
        `Invalid DER ECDSA signature: scalar ${label} out of P-256 range [1, n-1].`
      );
    }

    const padded = new Uint8Array(32);
    padded.set(stripped, 32 - stripped.length);
    return padded;
  };

  const r = readScalar("r");
  const s = readScalar("s");
  if (offset !== der.length) {
    throw new Error("Invalid DER ECDSA signature: trailing bytes or extra elements.");
  }

  const out = new Uint8Array(P256_SIGNATURE_LENGTH);
  out.set(r, 0);
  out.set(s, 32);
  return out;
}

/**
 * Signs a Prompty v1 license certificate using a P-256 private key (for local tests or
 * offline developer signing outside the desktop bundle).
 *
 * Signing input: UTF-8 bytes of `${base64url(headerJson)}.${base64url(payloadJson)}`
 * Hash: SHA-256 applied ONCE by ECDSA-SHA256 (`dsaEncoding: "ieee-p1363"`).
 */
export function signLicenseCertificate(params: {
  header: LicenseHeader;
  payload: LicenseCertificatePayload;
  privateKeyPem: string;
}): string {
  const headerB64 = encodeBase64Url(Buffer.from(JSON.stringify(params.header), "utf8"));
  const payloadB64 = encodeBase64Url(Buffer.from(JSON.stringify(params.payload), "utf8"));
  const signingInput = `${headerB64}.${payloadB64}`;

  const signature = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: params.privateKeyPem,
    dsaEncoding: "ieee-p1363",
  });

  if (signature.length !== P256_SIGNATURE_LENGTH) {
    throw new Error(`Unexpected P-256 signature length: ${signature.length}`);
  }

  return `${signingInput}.${encodeBase64Url(signature)}`;
}

/**
 * Verifies a Prompty v1 compact signed license certificate offline against an explicit
 * public key ring. Fail-closed on every malformed, tampered, downgraded, expired, or
 * cross-channel certificate.
 */
export function verifyLicenseCertificateNode(
  rawToken: string,
  keyRing: ReadonlyMap<string, PublicKeyEntry>,
  nowMs: number = Date.now()
): VerifyCertificateResult {
  const trimmed = rawToken.trim();
  if (!trimmed) {
    return { valid: false, code: "EMPTY_TOKEN", error: "License token cannot be empty." };
  }

  const parts = trimmed.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return {
      valid: false,
      code: "MALFORMED_TOKEN",
      error: "License token must contain exactly three dot-separated segments.",
    };
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const headerBytes = decodeBase64UrlStrict(headerB64);
  const payloadBytes = decodeBase64UrlStrict(payloadB64);
  const sigBytes = decodeBase64UrlStrict(sigB64);

  if (!headerBytes || !payloadBytes || !sigBytes) {
    return {
      valid: false,
      code: "INVALID_BASE64URL",
      error: "License token contains invalid Base64URL encoding.",
    };
  }

  if (sigBytes.length !== P256_SIGNATURE_LENGTH) {
    return {
      valid: false,
      code: "INVALID_SIGNATURE_LENGTH",
      error: `ECDSA P-256 signature must be exactly ${P256_SIGNATURE_LENGTH} bytes.`,
    };
  }

  let parsedHeader: unknown;
  let parsedPayload: unknown;
  try {
    parsedHeader = JSON.parse(Buffer.from(headerBytes).toString("utf8"));
    parsedPayload = JSON.parse(Buffer.from(payloadBytes).toString("utf8"));
  } catch {
    return {
      valid: false,
      code: "INVALID_JSON",
      error: "License header or payload is not valid JSON.",
    };
  }

  if (!parsedHeader || typeof parsedHeader !== "object" || Array.isArray(parsedHeader)) {
    return { valid: false, code: "INVALID_HEADER", error: "License header must be an object." };
  }
  const h = parsedHeader as Record<string, unknown>;

  if (h.alg !== EXPECTED_ALGORITHM) {
    return {
      valid: false,
      code: "UNSUPPORTED_ALGORITHM",
      error: `Unsupported algorithm '${String(h.alg)}'. Expected '${EXPECTED_ALGORITHM}'.`,
    };
  }
  if (h.typ !== EXPECTED_TOKEN_TYPE || typeof h.kid !== "string" || !h.kid.trim()) {
    return { valid: false, code: "INVALID_HEADER", error: "Invalid license header fields." };
  }
  if (h.ver !== SUPPORTED_CERTIFICATE_VERSION) {
    return {
      valid: false,
      code: "UNSUPPORTED_VERSION",
      error: `Unsupported certificate header version '${String(h.ver)}'.`,
    };
  }

  if (!parsedPayload || typeof parsedPayload !== "object" || Array.isArray(parsedPayload)) {
    return { valid: false, code: "MALFORMED_TOKEN", error: "License payload must be an object." };
  }
  const p = parsedPayload as Record<string, unknown>;

  if (p.certificate_version !== SUPPORTED_CERTIFICATE_VERSION) {
    return {
      valid: false,
      code: "UNSUPPORTED_VERSION",
      error: `Unsupported certificate_version '${String(p.certificate_version)}'.`,
    };
  }
  if (p.product_id !== PROMPTY_PRODUCT_ID) {
    return {
      valid: false,
      code: "WRONG_PRODUCT",
      error: `Certificate product_id '${String(p.product_id)}' does not match Prompty.`,
    };
  }
  if (typeof p.key_id !== "string" || p.key_id !== h.kid) {
    return {
      valid: false,
      code: "MISMATCHED_KEY_ID",
      error: "Header kid and payload key_id do not match.",
    };
  }

  const keyEntry = keyRing.get(h.kid);
  if (!keyEntry) {
    return {
      valid: false,
      code: "UNKNOWN_KEY_ID",
      error: `Unknown signing key_id '${h.kid}'.`,
    };
  }
  if (keyEntry.revoked) {
    return {
      valid: false,
      code: "REVOKED_KEY",
      error: `Signing key '${h.kid}' has been revoked.`,
    };
  }
  if (p.license_type !== "commercial" && p.license_type !== "developer") {
    return {
      valid: false,
      code: "CHANNEL_MISMATCH",
      error: "Invalid license_type channel.",
    };
  }
  if (p.license_type !== keyEntry.channel) {
    return {
      valid: false,
      code: "CHANNEL_MISMATCH",
      error: `Certificate channel '${p.license_type}' does not match key channel '${keyEntry.channel}'.`,
    };
  }

  // Cryptographic signature verification (SHA-256 applied once over headerB64.payloadB64)
  try {
    const pubKey = crypto.createPublicKey({
      key: Buffer.from(keyEntry.spkiDerB64, "base64"),
      format: "der",
      type: "spki",
    });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const ok = crypto.verify(
      "sha256",
      signingInput,
      { key: pubKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(sigBytes)
    );
    if (!ok) {
      return {
        valid: false,
        code: "INVALID_SIGNATURE",
        error: "Cryptographic signature verification failed.",
      };
    }
  } catch {
    return {
      valid: false,
      code: "INVALID_SIGNATURE",
      error: "Cryptographic signature verification failed.",
    };
  }

  // Expiration validation
  if (p.expires_at !== null) {
    if (typeof p.expires_at !== "number" || !Number.isFinite(p.expires_at)) {
      return { valid: false, code: "MALFORMED_TOKEN", error: "Invalid expires_at value." };
    }
    if (p.expires_at <= nowMs) {
      return {
        valid: false,
        code: "EXPIRED_CERTIFICATE",
        error: "License certificate has expired.",
      };
    }
  }

  // Entitlement validation
  const ent = p.entitlement as Record<string, unknown> | undefined;
  if (
    !ent ||
    typeof ent !== "object" ||
    (ent.edition !== "pro" && ent.edition !== "commercial" && ent.edition !== "developer") ||
    !Array.isArray(ent.features) ||
    ent.features.length === 0 ||
    !ent.features.every((f) => typeof f === "string" && f.trim().length > 0)
  ) {
    return {
      valid: false,
      code: "INVALID_ENTITLEMENT",
      error: "Certificate entitlement structure is invalid.",
    };
  }

  // Strict developer/commercial channel separation
  if (p.license_type === "developer") {
    if (ent.edition === "commercial") {
      return {
        valid: false,
        code: "DEVELOPER_COMMERCIAL_ENTITLEMENT_FORBIDDEN",
        error: "Developer license channel cannot grant commercial edition.",
      };
    }
    for (const feat of ent.features as string[]) {
      if (COMMERCIAL_ONLY_FEATURES.has(feat)) {
        return {
          valid: false,
          code: "DEVELOPER_COMMERCIAL_ENTITLEMENT_FORBIDDEN",
          error: `Developer license channel cannot grant commercial-only feature '${feat}'.`,
        };
      }
    }
  }

  // Device binding structure validation
  const binding = p.device_binding as Record<string, unknown> | undefined;
  if (!binding || typeof binding !== "object") {
    return {
      valid: false,
      code: "INVALID_DEVICE_BINDING",
      error: "Certificate device_binding is missing.",
    };
  }
  if (p.license_type === "developer" && binding.mode !== "multi_device_personal") {
    return {
      valid: false,
      code: "INVALID_DEVICE_BINDING",
      error: "Developer certificate must use multi_device_personal device_binding mode.",
    };
  }
  if (
    p.license_type === "commercial" &&
    (binding.mode !== "bound" ||
      typeof binding.device_hash !== "string" ||
      binding.device_hash.trim().length < 16)
  ) {
    return {
      valid: false,
      code: "INVALID_DEVICE_BINDING",
      error: "Commercial certificate must use bound mode with a valid device_hash.",
    };
  }

  return {
    valid: true,
    header: parsedHeader as LicenseHeader,
    payload: parsedPayload as LicenseCertificatePayload,
  };
}
