import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  PROMPTY_PRODUCT_ID,
  derSignatureToP1363,
  encodeBase64Url,
  signLicenseCertificate,
  verifyLicenseCertificateNode,
  type LicenseCertificatePayload,
  type LicenseHeader,
  type PublicKeyEntry,
} from "../src/licensing/crypto.ts";
import { verifyLicenseCertificate } from "../../src/services/licensing/licenseVerifier.ts";

// Disposable in-memory P-256 test keypairs (never persisted, never used in production)
function generateTestKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    spkiDerB64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

const devKey = generateTestKeyPair();
const commKey = generateTestKeyPair();
const revokedKey = generateTestKeyPair();

const keyRing = new Map<string, PublicKeyEntry>([
  ["dev-test-v1", { keyId: "dev-test-v1", channel: "developer", spkiDerB64: devKey.spkiDerB64 }],
  ["comm-test-v1", { keyId: "comm-test-v1", channel: "commercial", spkiDerB64: commKey.spkiDerB64 }],
  [
    "comm-revoked-v0",
    {
      keyId: "comm-revoked-v0",
      channel: "commercial",
      spkiDerB64: revokedKey.spkiDerB64,
      revoked: true,
    },
  ],
]);

const desktopKeyRing: Record<string, PublicKeyEntry> = Object.fromEntries(keyRing.entries());

const now = 1_767_000_000_000;

function makeDevPayload(overrides: Partial<LicenseCertificatePayload> = {}): LicenseCertificatePayload {
  return {
    certificate_version: 1,
    license_id: "dev_lic_001",
    product_id: PROMPTY_PRODUCT_ID,
    license_type: "developer",
    key_id: "dev-test-v1",
    licensee: "Prompty Developer",
    issued_at: now - 1000,
    expires_at: null,
    entitlement: {
      edition: "developer",
      features: ["core_prompt_library", "batch_export_import"],
    },
    device_binding: {
      mode: "multi_device_personal",
    },
    ...overrides,
  };
}

function makeCommPayload(overrides: Partial<LicenseCertificatePayload> = {}): LicenseCertificatePayload {
  return {
    certificate_version: 1,
    license_id: "comm_lic_001",
    product_id: PROMPTY_PRODUCT_ID,
    license_type: "commercial",
    key_id: "comm-test-v1",
    licensee: "Test Customer",
    licensee_email: "customer@example.test",
    issued_at: now - 1000,
    expires_at: now + 86_400_000,
    entitlement: {
      edition: "commercial",
      features: ["core_prompt_library", "batch_export_import", "commercial_use_rights"],
    },
    device_binding: {
      mode: "bound",
      device_hash: "a".repeat(64),
    },
    ...overrides,
  };
}

test("1. valid developer certificate verifies in Node and WebCrypto desktop verifier", async () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "dev-test-v1" },
    payload: makeDevPayload(),
    privateKeyPem: devKey.privateKeyPem,
  });

  const nodeRes = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(nodeRes.valid, true);

  const webRes = await verifyLicenseCertificate(token, desktopKeyRing, now);
  assert.equal(webRes.valid, true);
  assert.equal(webRes.info.status, "ACTIVE");
  assert.equal(webRes.info.licenseType, "developer");
});

test("2. valid commercial test certificate verifies in Node and WebCrypto desktop verifier", async () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" },
    payload: makeCommPayload(),
    privateKeyPem: commKey.privateKeyPem,
  });

  const nodeRes = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(nodeRes.valid, true);

  const webRes = await verifyLicenseCertificate(token, desktopKeyRing, now);
  assert.equal(webRes.valid, true);
  assert.equal(webRes.info.status, "ACTIVE");
  assert.equal(webRes.info.edition, "commercial");
});

test("3. invalid signature rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" },
    payload: makeCommPayload(),
    privateKeyPem: devKey.privateKeyPem, // wrong private key
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "INVALID_SIGNATURE");
});

test("4. modified header rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" },
    payload: makeCommPayload(),
    privateKeyPem: commKey.privateKeyPem,
  });
  const [, payloadB64, sigB64] = token.split(".");
  const tamperedHeader = encodeBase64Url(
    Buffer.from(JSON.stringify({ alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1", extra: 1 }))
  );
  const res = verifyLicenseCertificateNode(`${tamperedHeader}.${payloadB64}.${sigB64}`, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "INVALID_SIGNATURE");
});

test("5. modified payload rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" },
    payload: makeCommPayload(),
    privateKeyPem: commKey.privateKeyPem,
  });
  const [headerB64, , sigB64] = token.split(".");
  const tamperedPayload = encodeBase64Url(
    Buffer.from(JSON.stringify(makeCommPayload({ licensee: "Tampered" })))
  );
  const res = verifyLicenseCertificateNode(`${headerB64}.${tamperedPayload}.${sigB64}`, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "INVALID_SIGNATURE");
});

test("6. wrong product rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" },
    payload: makeCommPayload({ product_id: "com.other.product" }),
    privateKeyPem: commKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "WRONG_PRODUCT");
});

test("7. unsupported certificate version rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 2 as unknown as 1, kid: "comm-test-v1" },
    payload: makeCommPayload(),
    privateKeyPem: commKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "UNSUPPORTED_VERSION");
});

test("8. unknown key ID rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "unknown-key" },
    payload: makeCommPayload({ key_id: "unknown-key" }),
    privateKeyPem: commKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "UNKNOWN_KEY_ID");
});

test("9. mismatched header kid and payload key_id rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" },
    payload: makeCommPayload({ key_id: "dev-test-v1" }),
    privateKeyPem: commKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "MISMATCHED_KEY_ID");
});

test("10. wrong license channel rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "dev-test-v1" },
    payload: makeCommPayload({ key_id: "dev-test-v1", license_type: "commercial" }),
    privateKeyPem: devKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "CHANNEL_MISMATCH");
});

test("11. revoked key rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-revoked-v0" },
    payload: makeCommPayload({ key_id: "comm-revoked-v0" }),
    privateKeyPem: revokedKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "REVOKED_KEY");
});

test("12. expired certificate rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" },
    payload: makeCommPayload({ expires_at: now - 1 }),
    privateKeyPem: commKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "EXPIRED_CERTIFICATE");
});

test("13. invalid entitlement rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" },
    payload: makeCommPayload({ entitlement: { edition: "commercial", features: [] } }),
    privateKeyPem: commKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "INVALID_ENTITLEMENT");
});

test("14. developer certificate attempting commercial entitlement rejected", () => {
  const token = signLicenseCertificate({
    header: { alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "dev-test-v1" },
    payload: makeDevPayload({
      entitlement: {
        edition: "developer",
        features: ["core_prompt_library", "commercial_use_rights"],
      },
    }),
    privateKeyPem: devKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "DEVELOPER_COMMERCIAL_ENTITLEMENT_FORBIDDEN");
});

test("15. unsupported algorithm rejected", () => {
  const header = { alg: "HS256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" } as unknown as LicenseHeader;
  const token = signLicenseCertificate({
    header,
    payload: makeCommPayload(),
    privateKeyPem: commKey.privateKeyPem,
  });
  const res = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "UNSUPPORTED_ALGORITHM");
});

test("16. malformed token rejected", () => {
  const res = verifyLicenseCertificateNode("only-two.parts", keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "MALFORMED_TOKEN");
});

test("17. invalid Base64URL rejected", () => {
  const res = verifyLicenseCertificateNode("abc+def.ghi/jkl.mno=pqr", keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "INVALID_BASE64URL");
});

test("18. invalid signature length rejected", () => {
  const headerB64 = encodeBase64Url(
    Buffer.from(JSON.stringify({ alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" }))
  );
  const payloadB64 = encodeBase64Url(Buffer.from(JSON.stringify(makeCommPayload())));
  const shortSigB64 = encodeBase64Url(new Uint8Array(32));
  const res = verifyLicenseCertificateNode(`${headerB64}.${payloadB64}.${shortSigB64}`, keyRing, now);
  assert.equal(res.valid, false);
  if (!res.valid) assert.equal(res.code, "INVALID_SIGNATURE_LENGTH");
});

test("19. DER-to-P1363 converter produces verifiable 64-byte signature for Cloud KMS compatibility", async () => {
  const headerB64 = encodeBase64Url(
    Buffer.from(JSON.stringify({ alg: "ES256", typ: "PROMPTY-LIC", ver: 1, kid: "comm-test-v1" }))
  );
  const payloadB64 = encodeBase64Url(Buffer.from(JSON.stringify(makeCommPayload())));
  const signingInput = `${headerB64}.${payloadB64}`;

  // Simulate Cloud KMS ASN.1 DER ECDSA P-256 signature
  const derSig = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: commKey.privateKeyPem,
    dsaEncoding: "der",
  });
  const p1363Sig = derSignatureToP1363(new Uint8Array(derSig));
  assert.equal(p1363Sig.length, 64);

  const token = `${signingInput}.${encodeBase64Url(p1363Sig)}`;
  const nodeRes = verifyLicenseCertificateNode(token, keyRing, now);
  assert.equal(nodeRes.valid, true);

  const webRes = await verifyLicenseCertificate(token, desktopKeyRing, now);
  assert.equal(webRes.valid, true);
});

// ---------------------------------------------------------------------------
// Stage 1A P2: Strict DER-to-P1363 Validation Regression Tests
// ---------------------------------------------------------------------------

function makeDerSequence(elements: Uint8Array[]): Uint8Array {
  const bodyLen = elements.reduce((acc, el) => acc + el.length, 0);
  const out = new Uint8Array(2 + bodyLen);
  out[0] = 0x30;
  out[1] = bodyLen;
  let offset = 2;
  for (const el of elements) {
    out.set(el, offset);
    offset += el.length;
  }
  return out;
}

function makeDerInt(bytes: number[]): Uint8Array {
  return new Uint8Array([0x02, bytes.length, ...bytes]);
}

const VALID_ONE = makeDerInt([0x01]);
// P-256 order n = FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
const P256_ORDER_BYTES = [
  0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00,
  0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84,
  0xf3, 0xb9, 0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
];
const P256_ORDER_MINUS_ONE_BYTES = [
  ...P256_ORDER_BYTES.slice(0, 31),
  0x50,
];
const P256_ORDER_PLUS_ONE_BYTES = [
  ...P256_ORDER_BYTES.slice(0, 31),
  0x52,
];

test("P2.1 valid DER with necessary sign-protection 0x00 padding converts correctly", () => {
  const der = makeDerSequence([
    makeDerInt([0x00, ...P256_ORDER_MINUS_ONE_BYTES]),
    makeDerInt([0x00, 0x80, 0x01]),
  ]);
  const p1363 = derSignatureToP1363(der);
  assert.equal(p1363.length, 64);
  assert.deepEqual(Array.from(p1363.subarray(0, 32)), P256_ORDER_MINUS_ONE_BYTES);
  assert.equal(p1363[62], 0x80);
  assert.equal(p1363[63], 0x01);
});

test("P2.2 rejects empty INTEGER", () => {
  const der = makeDerSequence([new Uint8Array([0x02, 0x00]), makeDerInt([0x01, 0x02])]);
  assert.throws(() => derSignatureToP1363(der), /invalid INTEGER length/);
});

test("P2.3 rejects missing second INTEGER", () => {
  const der = makeDerSequence([VALID_ONE]);
  assert.throws(() => derSignatureToP1363(der), /missing SEQUENCE|missing INTEGER/);
});

test("P2.4 rejects negative r and negative s", () => {
  const negR = makeDerSequence([makeDerInt([0x80, 0x01]), VALID_ONE]);
  const negS = makeDerSequence([VALID_ONE, makeDerInt([0xff])]);
  assert.throws(() => derSignatureToP1363(negR), /negative INTEGER for r/);
  assert.throws(() => derSignatureToP1363(negS), /negative INTEGER for s/);
});

test("P2.5 rejects zero r and zero s", () => {
  const zeroR = makeDerSequence([makeDerInt([0x00]), VALID_ONE]);
  const zeroS = makeDerSequence([VALID_ONE, makeDerInt([0x00])]);
  assert.throws(() => derSignatureToP1363(zeroR), /zero scalar for r/);
  assert.throws(() => derSignatureToP1363(zeroS), /zero scalar for s/);
});

test("P2.6 rejects r >= n and s >= n (P-256 subgroup order)", () => {
  const rEqN = makeDerSequence([makeDerInt([0x00, ...P256_ORDER_BYTES]), VALID_ONE]);
  const rGtN = makeDerSequence([makeDerInt([0x00, ...P256_ORDER_PLUS_ONE_BYTES]), VALID_ONE]);
  const sEqN = makeDerSequence([VALID_ONE, makeDerInt([0x00, ...P256_ORDER_BYTES])]);
  const sGtN = makeDerSequence([VALID_ONE, makeDerInt([0x00, ...P256_ORDER_PLUS_ONE_BYTES])]);
  assert.throws(() => derSignatureToP1363(rEqN), /out of P-256 range/);
  assert.throws(() => derSignatureToP1363(rGtN), /out of P-256 range/);
  assert.throws(() => derSignatureToP1363(sEqN), /out of P-256 range/);
  assert.throws(() => derSignatureToP1363(sGtN), /out of P-256 range/);
});

test("P2.7 rejects unnecessary leading zero padding", () => {
  const padR = makeDerSequence([makeDerInt([0x00, 0x7f]), VALID_ONE]);
  const padS = makeDerSequence([VALID_ONE, makeDerInt([0x00, 0x00, 0x80])]);
  assert.throws(() => derSignatureToP1363(padR), /redundant leading zero padding/);
  assert.throws(() => derSignatureToP1363(padS), /redundant leading zero padding/);
});

test("P2.8 rejects oversized INTEGER (> 32 bytes)", () => {
  const big33 = new Array<number>(33).fill(0x01);
  const der = makeDerSequence([makeDerInt(big33), VALID_ONE]);
  assert.throws(() => derSignatureToP1363(der), /exceeds 32 bytes/);
});

test("P2.9 rejects incorrect ASN.1 tags, invalid lengths, truncation, trailing bytes, and extra elements", () => {
  // Wrong SEQUENCE tag
  assert.throws(
    () => derSignatureToP1363(new Uint8Array([0x31, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01])),
    /missing SEQUENCE tag/
  );
  // Wrong INTEGER tag
  assert.throws(
    () => derSignatureToP1363(new Uint8Array([0x30, 0x06, 0x04, 0x01, 0x01, 0x02, 0x01, 0x01])),
    /missing INTEGER tag/
  );
  // Non-minimal long-form SEQUENCE length (0x81 0x06 for length 6)
  assert.throws(
    () => derSignatureToP1363(new Uint8Array([0x30, 0x81, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01])),
    /non-minimal long-form/
  );
  // Truncated DER
  assert.throws(
    () => derSignatureToP1363(new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01])),
    /length mismatch|missing SEQUENCE/
  );
  // Trailing byte
  assert.throws(
    () => derSignatureToP1363(new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01, 0x00])),
    /length mismatch/
  );
  // Additional third INTEGER inside SEQUENCE
  const extraInt = makeDerSequence([VALID_ONE, VALID_ONE, VALID_ONE]);
  assert.throws(() => derSignatureToP1363(extraInt), /trailing bytes or extra elements/);
});
