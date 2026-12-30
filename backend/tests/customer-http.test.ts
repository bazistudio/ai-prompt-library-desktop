import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../src/config/env.ts";
import { StructuredLogger } from "../src/logging/logger.ts";
import {
  FailClosedIdentityVerifier,
  TestIdentityVerifier,
  type IdentityVerifier,
} from "../src/auth/types.ts";
import {
  CustomerDomainError,
  InMemoryAdminUserRepository,
  InMemoryAuditEventRepository,
  type AuditEventRepository,
  type CustomerDomainErrorCode,
} from "../src/repositories/interfaces.ts";
import { InMemoryCustomerRepository } from "../src/repositories/inMemoryCustomerRepository.ts";
import { AuditPersistenceError, AuditService } from "../src/audit/auditLogger.ts";
import { CustomerService } from "../src/services/customerService.ts";
import { OverviewService } from "../src/services/overviewService.ts";
import {
  DEFAULT_MAX_JSON_BODY_BYTES,
  HttpRequestError,
  assertJsonContentType,
  readJsonBody,
} from "../src/http/bodyParser.ts";
import { createBackendServer, mapBackendError } from "../src/http/server.ts";

const nowIso = new Date().toISOString();

async function startServer(server: http.Server): Promise<{ baseUrl: string; port: number }> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}`, port: address.port };
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

/**
 * In-process HTTP harness for testing `readJsonBody()` and `mapBackendError()`
 * over real TCP/HTTP connections without adding placeholder routes to `createBackendServer`.
 */
function createBodyParserHarness(options?: {
  maxBytes?: number;
  onParsed?: (body: Record<string, unknown>) => Promise<void> | void;
  onErrorObserved?: (err: unknown) => void;
}): http.Server {
  return http.createServer(async (req, res) => {
    const requestId =
      (typeof req.headers["x-request-id"] === "string" && req.headers["x-request-id"].trim()) ||
      "req_harness";

    try {
      const parsed = await readJsonBody(req, options?.maxBytes ?? DEFAULT_MAX_JSON_BODY_BYTES);
      if (options?.onParsed) {
        await options.onParsed(parsed);
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: true, data: parsed, requestId }));
    } catch (err) {
      options?.onErrorObserved?.(err);
      const mapped = mapBackendError(err);
      if (!res.writableEnded) {
        if (mapped.closeConnection && !res.headersSent) {
          res.setHeader("Connection", "close");
        }
        res.statusCode = mapped.statusCode;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(
          JSON.stringify({
            ok: false,
            error: { code: mapped.code, message: mapped.message },
            requestId,
          })
        );
      }
    }
  });
}

function createAuthFixture() {
  const adminRepository = new InMemoryAdminUserRepository([
    {
      admin_id: "adm_super",
      subject: "sub_super",
      email: "super@example.test",
      role: "super_admin",
      status: "active",
      created_at: nowIso,
      updated_at: nowIso,
    },
    {
      admin_id: "adm_viewer",
      subject: "sub_viewer",
      email: "viewer@example.test",
      role: "viewer",
      status: "active",
      created_at: nowIso,
      updated_at: nowIso,
    },
    {
      admin_id: "adm_disabled",
      subject: "sub_disabled",
      email: "disabled@example.test",
      role: "super_admin",
      status: "disabled",
      created_at: nowIso,
      updated_at: nowIso,
    },
  ]);

  const identityVerifier = new TestIdentityVerifier("test", {
    "tok-super": {
      subject: "sub_super",
      email: "super@example.test",
      emailVerified: true,
      provider: "test_adapter",
    },
    "tok-viewer": {
      subject: "sub_viewer",
      email: "viewer@example.test",
      emailVerified: true,
      provider: "test_adapter",
    },
    "tok-disabled": {
      subject: "sub_disabled",
      email: "disabled@example.test",
      emailVerified: true,
      provider: "test_adapter",
    },
    "tok-unknown": {
      subject: "sub_unknown",
      email: "stranger@example.test",
      emailVerified: true,
      provider: "test_adapter",
    },
    "tok-unverified": {
      subject: "sub_super",
      email: "super@example.test",
      emailVerified: false,
      provider: "test_adapter",
    },
  });

  return { adminRepository, identityVerifier };
}

function createWiredBackendServer(overrides?: {
  identityVerifier?: IdentityVerifier;
  auditRepo?: AuditEventRepository;
}) {
  const { adminRepository, identityVerifier } = createAuthFixture();
  const auditRepo = overrides?.auditRepo ?? new InMemoryAuditEventRepository();
  const auditService = new AuditService(auditRepo);
  const customerRepository = new InMemoryCustomerRepository();
  const customerService = new CustomerService({
    repository: customerRepository,
    auditService,
  });
  const overviewService = new OverviewService({
    customerRepository,
  });
  const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "test" });
  const logger = new StructuredLogger(() => {});

  const server = createBackendServer({
    config,
    logger,
    identityVerifier: overrides?.identityVerifier ?? identityVerifier,
    adminRepository,
    auditService,
    customerService,
    overviewService,
  });

  return {
    server,
    customerRepository,
    customerService,
    overviewService,
    auditService,
  };
}

/**
 * Builds a valid JSON object payload `{"data":"..."}` whose exact UTF-8 byte length equals `targetBytes`.
 */
function buildExactByteJsonPayload(targetBytes: number): string {
  const prefix = '{"data":"';
  const suffix = '"}';
  const overhead = Buffer.byteLength(prefix + suffix, "utf8");
  assert.ok(targetBytes >= overhead, "targetBytes must exceed JSON wrapper overhead");
  const payload = `${prefix}${"a".repeat(targetBytes - overhead)}${suffix}`;
  assert.equal(Buffer.byteLength(payload, "utf8"), targetBytes);
  return payload;
}

// ============================================================================
// G1. Bounded JSON body parser tests (over real HTTP)
// ============================================================================

test("G1: accepts valid JSON object with application/json, utf-8 charset, and case-insensitive media type", async () => {
  const server = createBodyParserHarness();
  const { baseUrl } = await startServer(server);
  try {
    const validHeaders = [
      "application/json",
      "application/json; charset=utf-8",
      'APPLICATION/JSON; Charset="UTF-8"',
    ];

    for (const contentType of validHeaders) {
      const res = await fetch(`${baseUrl}/parse`, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: JSON.stringify({ name: "Prompty User", count: 2 }),
      });
      assert.equal(res.status, 200, `Expected 200 for Content-Type: ${contentType}`);
      const json = (await res.json()) as { ok: boolean; data: Record<string, unknown> };
      assert.equal(json.ok, true);
      assert.deepEqual(json.data, { name: "Prompty User", count: 2 });
    }
  } finally {
    await closeServer(server);
  }
});

test("G1: rejects missing, unsupported, loose-prefix, and syntactically invalid Content-Type headers with 415", async () => {
  const server = createBodyParserHarness();
  const { baseUrl } = await startServer(server);
  try {
    // Missing Content-Type
    const missingRes = await fetch(`${baseUrl}/parse`, {
      method: "POST",
      body: JSON.stringify({ a: 1 }),
    });
    assert.equal(missingRes.status, 415);
    const missingJson = (await missingRes.json()) as { error: { code: string } };
    assert.equal(missingJson.error.code, "UNSUPPORTED_MEDIA_TYPE");

    const invalidContentTypes = [
      "text/plain",
      "application/xml",
      "application/json-invalid",
      "application/json;",
      "application/json; invalid",
      "application/json; charset=",
      'application/json; charset="unterminated',
      "application/json; =utf-8",
    ];

    for (const contentType of invalidContentTypes) {
      const res = await fetch(`${baseUrl}/parse`, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: JSON.stringify({ a: 1 }),
      });
      assert.equal(res.status, 415, `Expected 415 for Content-Type: ${contentType}`);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      assert.equal(json.ok, false);
      assert.equal(json.error.code, "UNSUPPORTED_MEDIA_TYPE");
    }
  } finally {
    await closeServer(server);
  }
});

test("G1: rejects malformed JSON with 400 INVALID_JSON without echoing raw request payload", async () => {
  const server = createBodyParserHarness();
  const { baseUrl } = await startServer(server);
  try {
    const secretMarker = "SENSITIVE_RAW_MARKER_991";
    const res = await fetch(`${baseUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: `{"broken": "${secretMarker}`,
    });
    assert.equal(res.status, 400);
    const rawResp = await res.text();
    assert.equal(rawResp.includes(secretMarker), false);
    const json = JSON.parse(rawResp) as { ok: boolean; error: { code: string } };
    assert.equal(json.ok, false);
    assert.equal(json.error.code, "INVALID_JSON");
  } finally {
    await closeServer(server);
  }
});

test("G1: rejects null, arrays, primitives, and empty/whitespace bodies with 400 INVALID_BODY", async () => {
  const server = createBodyParserHarness();
  const { baseUrl } = await startServer(server);
  try {
    const nonObjectBodies = ["null", "[1, 2, 3]", '"plain-string"', "42", "true", "", "   \n\t  "];

    for (const body of nonObjectBodies) {
      const res = await fetch(`${baseUrl}/parse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      assert.equal(res.status, 400, `Expected 400 for body: ${JSON.stringify(body)}`);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      assert.equal(json.ok, false);
      assert.equal(json.error.code, "INVALID_BODY");
    }
  } finally {
    await closeServer(server);
  }
});

test("G1: enforces exact 16,384 raw-byte boundary (accepts 16,384; rejects 16,385 including multi-byte UTF-8)", async () => {
  const server = createBodyParserHarness();
  const { baseUrl } = await startServer(server);
  try {
    // Exactly 16,384 raw bytes
    const exactPayload = buildExactByteJsonPayload(DEFAULT_MAX_JSON_BODY_BYTES);
    const okRes = await fetch(`${baseUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: exactPayload,
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as { ok: boolean; data: { data: string } };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.data.data.length, DEFAULT_MAX_JSON_BODY_BYTES - 11);

    // 16,385 raw bytes (1 byte over limit)
    const overPayload = buildExactByteJsonPayload(DEFAULT_MAX_JSON_BODY_BYTES + 1);
    const overRes = await fetch(`${baseUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: overPayload,
    });
    assert.equal(overRes.status, 413);
    const overJson = (await overRes.json()) as { ok: boolean; error: { code: string } };
    assert.equal(overJson.ok, false);
    assert.equal(overJson.error.code, "PAYLOAD_TOO_LARGE");

    // Multi-byte UTF-8 payload: JS string length < 16,384, but UTF-8 raw byte length > 16,384
    const multiByteChar = "€"; // 3 bytes in UTF-8, 1 UTF-16 code unit
    const utf8Payload = JSON.stringify({ data: multiByteChar.repeat(6000) });
    assert.ok(utf8Payload.length < DEFAULT_MAX_JSON_BODY_BYTES);
    assert.ok(Buffer.byteLength(utf8Payload, "utf8") > DEFAULT_MAX_JSON_BODY_BYTES);

    const utf8Res = await fetch(`${baseUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: utf8Payload,
    });
    assert.equal(utf8Res.status, 413);
    const utf8Json = (await utf8Res.json()) as { ok: boolean; error: { code: string } };
    assert.equal(utf8Json.ok, false);
    assert.equal(utf8Json.error.code, "PAYLOAD_TOO_LARGE");
  } finally {
    await closeServer(server);
  }
});

test("G1: rejects chunked oversized request without Content-Length with client-visible 413 PAYLOAD_TOO_LARGE", async () => {
  const server = createBodyParserHarness();
  const { port } = await startServer(server);
  try {
    const response = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/parse",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Transfer-Encoding": "chunked",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        }
      );

      req.on("error", reject);

      // Stream 4 x 5,000-byte chunks (20,000 bytes > 16,384) without Content-Length
      req.write('{"chunk":"');
      req.write("x".repeat(5000));
      req.write("y".repeat(5000));
      req.write("z".repeat(5000));
      req.write("w".repeat(5000));
      req.end('"}');
    });

    assert.equal(response.statusCode, 413);
    const json = JSON.parse(response.body) as {
      ok: boolean;
      error: { code: string };
      requestId: string;
    };
    assert.equal(json.ok, false);
    assert.equal(json.error.code, "PAYLOAD_TOO_LARGE");
    assert.ok(json.requestId);
  } finally {
    await closeServer(server);
  }
});

test("G1: handles aborted/incomplete request cleanly with no unhandled promise rejection", async () => {
  const observedErrors: unknown[] = [];
  const unhandledRejections: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandledRejections.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);

  const server = createBodyParserHarness({
    onErrorObserved: (err) => observedErrors.push(err),
  });
  const { port } = await startServer(server);

  try {
    await new Promise<void>((resolve) => {
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: "/parse",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": "4096",
        },
      });
      req.on("error", () => {
        // Expected on client side when destroying the socket mid-request
        resolve();
      });
      req.write('{"partial": "incomplete');
      setTimeout(() => {
        req.destroy();
      }, 20);
    });

    // Give server event loop a brief tick to observe close/aborted
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(unhandledRejections.length, 0);
    assert.ok(observedErrors.length >= 1, "Expected server to observe aborted stream error");
    const firstErr = observedErrors[0];
    assert.ok(firstErr instanceof HttpRequestError);
    assert.equal(firstErr.statusCode, 400);
    assert.equal(firstErr.code, "REQUEST_ABORTED");
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
    await closeServer(server);
  }
});

// ============================================================================
// G2. Authentication ordering and fail-closed verification
// ============================================================================

test("G2: enforces auth/RBAC before protected execution and never invokes customer/overview services on rejection", async () => {
  const { server, customerService, overviewService } = createWiredBackendServer();
  let customerCalls = 0;
  let overviewCalls = 0;

  const origList = customerService.listCustomers.bind(customerService);
  customerService.listCustomers = async (...args) => {
    customerCalls += 1;
    return origList(...args);
  };
  const origOverview = overviewService.getOverview.bind(overviewService);
  overviewService.getOverview = async () => {
    overviewCalls += 1;
    return origOverview();
  };

  const { baseUrl } = await startServer(server);
  try {
    const cases: Array<{
      label: string;
      path: string;
      method: string;
      auth?: string;
      body?: string;
      expectedStatus: number;
      expectedCode: string;
    }> = [
      {
        label: "missing bearer token",
        path: "/v1/admin/me",
        method: "GET",
        expectedStatus: 401,
        expectedCode: "MISSING_CREDENTIALS",
      },
      {
        label: "invalid bearer token",
        path: "/v1/admin/me",
        method: "GET",
        auth: "Bearer invalid-token",
        expectedStatus: 401,
        expectedCode: "INVALID_TOKEN",
      },
      {
        label: "unknown admin",
        path: "/v1/admin/me",
        method: "GET",
        auth: "Bearer tok-unknown",
        expectedStatus: 403,
        expectedCode: "UNKNOWN_ADMIN",
      },
      {
        label: "disabled admin",
        path: "/v1/admin/me",
        method: "GET",
        auth: "Bearer tok-disabled",
        expectedStatus: 403,
        expectedCode: "DISABLED_ADMIN",
      },
      {
        label: "unverified email",
        path: "/v1/admin/me",
        method: "GET",
        auth: "Bearer tok-unverified",
        expectedStatus: 401,
        expectedCode: "UNVERIFIED_EMAIL",
      },
      {
        label: "missing permission with malformed body (auth must fail before body handling)",
        path: "/v1/admin/system/verify-privileged",
        method: "POST",
        auth: "Bearer tok-viewer",
        body: "{not-valid-json",
        expectedStatus: 403,
        expectedCode: "INSUFFICIENT_PERMISSION",
      },
      {
        label: "unauthenticated POST with oversized body (auth must fail with 401, not 413/415)",
        path: "/v1/admin/system/verify-privileged",
        method: "POST",
        body: "x".repeat(20_000),
        expectedStatus: 401,
        expectedCode: "MISSING_CREDENTIALS",
      },
    ];

    for (const tc of cases) {
      const headers: Record<string, string> = {};
      if (tc.auth) headers.Authorization = tc.auth;
      const res = await fetch(`${baseUrl}${tc.path}`, {
        method: tc.method,
        headers,
        ...(tc.body !== undefined ? { body: tc.body } : {}),
      });
      assert.equal(res.status, tc.expectedStatus, `Case failed: ${tc.label}`);
      const json = (await res.json()) as {
        ok: boolean;
        error: { code: string };
        requestId: string;
      };
      assert.equal(json.ok, false);
      assert.equal(json.error.code, tc.expectedCode, `Code mismatch for: ${tc.label}`);
      assert.ok(json.requestId);
    }

    assert.equal(customerCalls, 0);
    assert.equal(overviewCalls, 0);
  } finally {
    await closeServer(server);
  }
});

test("G2: fail-closed unconfigured identity verifier rejects protected routes", async () => {
  const { server } = createWiredBackendServer({
    identityVerifier: new FailClosedIdentityVerifier(),
  });
  const { baseUrl } = await startServer(server);
  try {
    const res = await fetch(`${baseUrl}/v1/admin/me`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(res.status, 401);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    assert.equal(json.ok, false);
    assert.equal(json.error.code, "INVALID_TOKEN");
  } finally {
    await closeServer(server);
  }
});

// ============================================================================
// G3. Error mapping tests (HttpRequestError, CustomerDomainError, AuditPersistenceError)
// ============================================================================

test("G3: mapBackendError maps HttpRequestError, CustomerDomainError, AuditPersistenceError, and unknown errors safely", () => {
  const httpErr = mapBackendError(
    new HttpRequestError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds limit.")
  );
  assert.equal(httpErr.statusCode, 413);
  assert.equal(httpErr.code, "PAYLOAD_TOO_LARGE");
  assert.equal(httpErr.closeConnection, true);

  const domainCases: Array<[CustomerDomainErrorCode, number]> = [
    ["VALIDATION_ERROR", 400],
    ["EMAIL_IMMUTABLE", 400],
    ["IMMUTABLE_FIELD_MUTATION", 400],
    ["INVALID_CURSOR", 400],
    ["UNAUTHORIZED_ACTOR", 401],
    ["INSUFFICIENT_PERMISSION", 403],
    ["CUSTOMER_NOT_FOUND", 404],
    ["DUPLICATE_EMAIL", 409],
    ["DUPLICATE_CUSTOMER_ID", 409],
  ];

  for (const [code, statusCode] of domainCases) {
    const mapped = mapBackendError(new CustomerDomainError(code, "Safe domain message", statusCode));
    assert.equal(mapped.statusCode, statusCode);
    assert.equal(mapped.code, code);
    assert.equal(mapped.message, "Safe domain message");
    assert.equal(mapped.closeConnection, false);
  }

  const auditMapped = mapBackendError(
    new AuditPersistenceError(
      "firestore-internal-shard-42 timeout at /var/db",
      new Error("connection refused")
    )
  );
  assert.equal(auditMapped.statusCode, 500);
  assert.equal(auditMapped.code, "AUDIT_PERSISTENCE_FAILED");
  assert.equal(auditMapped.message.includes("firestore-internal-shard-42"), false);

  const internalMapped = mapBackendError(new Error("TypeError: secret internal stack detail"));
  assert.equal(internalMapped.statusCode, 500);
  assert.equal(internalMapped.code, "INTERNAL_ERROR");
  assert.equal(internalMapped.message.includes("secret internal"), false);
});

test("G3: HTTP server maps CustomerDomainError via safe envelope without leaking stack traces", async () => {
  const server = createBodyParserHarness({
    onParsed: () => {
      throw new CustomerDomainError(
        "DUPLICATE_EMAIL",
        "A customer with this email already exists.",
        409
      );
    },
  });
  const { baseUrl } = await startServer(server);
  try {
    const res = await fetch(`${baseUrl}/parse`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Request-Id": "req-domain-409",
      },
      body: JSON.stringify({ email: "dup@example.test" }),
    });
    assert.equal(res.status, 409);
    const raw = await res.text();
    assert.equal(raw.includes("at "), false);
    const json = JSON.parse(raw) as {
      ok: boolean;
      error: { code: string; message: string };
      requestId: string;
    };
    assert.equal(json.ok, false);
    assert.equal(json.error.code, "DUPLICATE_EMAIL");
    assert.equal(json.requestId, "req-domain-409");
  } finally {
    await closeServer(server);
  }
});

test("G3: real backend server maps AuditPersistenceError to 500 AUDIT_PERSISTENCE_FAILED without leaking storage internals", async () => {
  const failingAuditRepo: AuditEventRepository = {
    async append() {
      throw new Error("INTERNAL_AUDIT_BUCKET_SECRET_999 connection refused");
    },
    async listRecent() {
      return [];
    },
  };

  const { server } = createWiredBackendServer({ auditRepo: failingAuditRepo });
  const { baseUrl } = await startServer(server);
  try {
    const res = await fetch(`${baseUrl}/v1/admin/system/verify-privileged`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-super",
        "X-Request-Id": "req-audit-fail-500",
      },
    });
    assert.equal(res.status, 500);
    const raw = await res.text();
    assert.equal(raw.includes("INTERNAL_AUDIT_BUCKET_SECRET_999"), false);
    assert.equal(raw.includes("stack"), false);
    const json = JSON.parse(raw) as {
      ok: boolean;
      error: { code: string; message: string };
      requestId: string;
    };
    assert.equal(json.ok, false);
    assert.equal(json.error.code, "AUDIT_PERSISTENCE_FAILED");
    assert.equal(json.requestId, "req-audit-fail-500");
  } finally {
    await closeServer(server);
  }
});

// ============================================================================
// G4. Regression behavior for existing routes
// ============================================================================

test("G4: existing Stage 1 routes continue operating identically with wired customer/overview services", async () => {
  const { server } = createWiredBackendServer();
  const { baseUrl } = await startServer(server);
  try {
    const healthRes = await fetch(`${baseUrl}/v1/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      data: {
        service: string;
        dependencies: { firestore: string; kms: string };
      };
      requestId: string;
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.data.service, "prompty-admin-backend");
    assert.equal(healthJson.data.dependencies.firestore, "not_configured");
    assert.equal(healthJson.data.dependencies.kms, "not_configured");
    assert.ok(healthJson.requestId);

    const meRes = await fetch(`${baseUrl}/v1/admin/me`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { ok: boolean; data: { admin: { adminId: string } } };
    assert.equal(meJson.ok, true);
    assert.equal(meJson.data.admin.adminId, "adm_super");

    const privRes = await fetch(`${baseUrl}/v1/admin/system/verify-privileged`, {
      method: "POST",
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(privRes.status, 200);
    const privJson = (await privRes.json()) as {
      ok: boolean;
      data: { verified: boolean; auditEventId: string };
    };
    assert.equal(privJson.ok, true);
    assert.equal(privJson.data.verified, true);
    assert.ok(privJson.data.auditEventId);

    const auditRes = await fetch(`${baseUrl}/v1/admin/audit-logs?limit=10`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as { ok: boolean; data: { events: unknown[] } };
    assert.equal(auditJson.ok, true);
    assert.equal(auditJson.data.events.length, 1);
  } finally {
    await closeServer(server);
  }
});

// ============================================================================
// G5. Route absence verification (Stage 2C-2B/2C routes must not exist yet)
// ============================================================================

test("G5: Stage 2C-2B and 2C-2C customer/overview routes are not implemented in Stage 2C-2A", async () => {
  const { server } = createWiredBackendServer();
  const { baseUrl } = await startServer(server);
  try {
    const prohibitedRoutes: Array<{ method: string; path: string }> = [
      { method: "GET", path: "/v1/admin/overview" },
      { method: "GET", path: "/v1/admin/customers" },
      { method: "GET", path: "/v1/admin/customers/cus_test123" },
      { method: "POST", path: "/v1/admin/customers" },
      { method: "PATCH", path: "/v1/admin/customers/cus_test123" },
    ];

    for (const route of prohibitedRoutes) {
      const res = await fetch(`${baseUrl}${route.path}`, {
        method: route.method,
        headers: {
          Authorization: "Bearer tok-super",
          ...(route.method === "POST" || route.method === "PATCH"
            ? { "Content-Type": "application/json" }
            : {}),
        },
        ...(route.method === "POST" || route.method === "PATCH"
          ? { body: JSON.stringify({}) }
          : {}),
      });
      assert.equal(res.status, 404, `Expected 404 for ${route.method} ${route.path}`);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      assert.equal(json.ok, false);
      assert.equal(json.error.code, "NOT_FOUND");
    }
  } finally {
    await closeServer(server);
  }
});

// ============================================================================
// Stage 2C-2A-2: RFC 9110 Quote-Aware Content-Type & UTF-8 Charset Regression Tests
// ============================================================================

test("2C-2A-2A: accepts valid RFC 9110 quoted parameters containing semicolons and escapes", () => {
  const validHeaders = [
    'application/json; profile="https://example.test/a;b"',
    'application/json; profile="alpha;beta"',
    'application/json; charset="UTF-8"; profile="https://example.test/a;b"',
    'application/json; p1="a;b"; p2="c;d"',
    'application/json; note="escaped \\"quote\\" and \\\\ backslash; with spaces"',
    'application/json; empty=""',
    "application/json; version=1; charset=UTF-8",
    "APPLICATION/JSON; charset=utf-8",
    "application/json",
  ];

  for (const header of validHeaders) {
    assert.doesNotThrow(
      () => assertJsonContentType(header),
      `Expected valid Content-Type to be accepted: ${header}`
    );
  }
});

test("2C-2A-2B: rejects malformed parameter syntax, invalid escapes, duplicates, and non-UTF-8 charsets with 415", () => {
  const invalidHeaders = [
    // Trailing / empty separators
    "application/json;",
    "application/json;;charset=utf-8",
    "application/json; charset=utf-8;",
    // Missing name or value
    "application/json; invalid",
    "application/json; charset=",
    "application/json; =utf-8",
    // Invalid parameter-name characters or trailing garbage
    "application/json; bad name=value",
    'application/json; profile="a;b"garbage',
    // Unterminated quote & invalid escape sequences
    'application/json; profile="unterminated',
    'application/json; profile="invalid\\qescape"',
    'application/json; profile="trailing\\',
    // Case-insensitive duplicate parameter names
    "application/json; charset=utf-8; CHARSET=utf-8",
    "application/json; profile=one; profile=two",
    "application/json; Profile=one; profile=two",
    // Unsupported explicit charsets
    "application/json; charset=iso-8859-1",
    'application/json; charset="iso-8859-1"',
    "application/json; charset=utf-16",
    'application/json; charset=""',
  ];

  for (const header of invalidHeaders) {
    assert.throws(
      () => assertJsonContentType(header),
      (err: unknown) => {
        assert.ok(err instanceof HttpRequestError, `Expected HttpRequestError for: ${header}`);
        assert.equal(err.statusCode, 415, `Expected 415 for: ${header}`);
        assert.equal(err.code, "UNSUPPORTED_MEDIA_TYPE", `Expected UNSUPPORTED_MEDIA_TYPE for: ${header}`);
        // Must never echo raw header input back to the client
        assert.equal(err.message.includes(header), false);
        return true;
      },
      `Expected 415 rejection for: ${header}`
    );
  }
});

test("2C-2A-2C: HTTP integration accepts quoted semicolon Content-Type and rejects unsupported charset / malformed quotes", async () => {
  const parserServer = createBodyParserHarness();
  const { baseUrl: parserUrl } = await startServer(parserServer);
  const { server: backendServer } = createWiredBackendServer();
  const { baseUrl: backendUrl } = await startServer(backendServer);

  try {
    // 1. Valid JSON request with quoted semicolon parameter reaches the parser cleanly
    const okRes = await fetch(`${parserUrl}/parse`, {
      method: "POST",
      headers: {
        "Content-Type": 'application/json; charset="UTF-8"; profile="https://example.test/a;b"',
      },
      body: JSON.stringify({ profileOk: true }),
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as { ok: boolean; data: { profileOk: boolean } };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.data.profileOk, true);

    // 2. Unsupported explicit charset returns 415 UNSUPPORTED_MEDIA_TYPE
    const badCharsetRes = await fetch(`${parserUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=iso-8859-1" },
      body: JSON.stringify({ ok: false }),
    });
    assert.equal(badCharsetRes.status, 415);
    const badCharsetJson = (await badCharsetRes.json()) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    assert.equal(badCharsetJson.ok, false);
    assert.equal(badCharsetJson.error.code, "UNSUPPORTED_MEDIA_TYPE");
    assert.equal(badCharsetJson.error.message, "Only UTF-8 JSON request bodies are supported.");

    // 3. Malformed quoted parameter returns 415 UNSUPPORTED_MEDIA_TYPE
    const badQuoteRes = await fetch(`${parserUrl}/parse`, {
      method: "POST",
      headers: { "Content-Type": 'application/json; profile="invalid\\qescape"' },
      body: JSON.stringify({ ok: false }),
    });
    assert.equal(badQuoteRes.status, 415);
    const badQuoteJson = (await badQuoteRes.json()) as { ok: boolean; error: { code: string } };
    assert.equal(badQuoteJson.ok, false);
    assert.equal(badQuoteJson.error.code, "UNSUPPORTED_MEDIA_TYPE");

    // 4. Authenticated protected route with quoted semicolon header does not fail with 415
    const authRes = await fetch(`${backendUrl}/v1/admin/system/verify-privileged`, {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-super",
        "Content-Type": 'application/json; profile="https://example.test/a;b"',
      },
      body: JSON.stringify({}),
    });
    assert.equal(authRes.status, 200);

    // 5. Unauthenticated request with bad charset still fails auth first (401, not 415)
    const unauthRes = await fetch(`${backendUrl}/v1/admin/system/verify-privileged`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=iso-8859-1",
      },
      body: JSON.stringify({}),
    });
    assert.equal(unauthRes.status, 401);
  } finally {
    await closeServer(parserServer);
    await closeServer(backendServer);
  }
});
