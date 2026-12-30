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
// G5. Route absence verification (Stage 2C-2C write routes must not exist yet)
// ============================================================================

test("G5: Stage 2C-2C customer write routes are not implemented in Stage 2C-2B", async () => {
  const { server } = createWiredBackendServer();
  const { baseUrl } = await startServer(server);
  try {
    const prohibitedRoutes: Array<{ method: string; path: string }> = [
      { method: "POST", path: "/v1/admin/customers" },
      { method: "PATCH", path: "/v1/admin/customers/cus_test123" },
    ];

    for (const route of prohibitedRoutes) {
      const res = await fetch(`${baseUrl}${route.path}`, {
        method: route.method,
        headers: {
          Authorization: "Bearer tok-super",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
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

// ============================================================================
// Stage 2C-2B: Read-Only Overview & Customer HTTP Route Tests
// ============================================================================

async function seedCustomers(repo: InMemoryCustomerRepository, count: number): Promise<void> {
  const baseMs = Date.now() - 2 * 24 * 60 * 60 * 1000;
  for (let i = 0; i < count; i += 1) {
    const id = `cus_seed_${String(i).padStart(4, "0")}`;
    const ts = new Date(baseMs + i * 1000).toISOString();
    await repo.create({
      customer_id: id,
      email: `user${i}@example.test`,
      email_normalized: `user${i}@example.test`,
      name: i === 0 ? "Alice Founder" : `Customer ${i}`,
      organization_name: i % 2 === 0 ? `Org ${i}` : undefined,
      country_code: i % 2 === 0 ? "US" : "GB",
      status: i % 3 === 0 ? "suspended" : "active",
      provenance: "manual_admin",
      created_at: ts,
      updated_at: ts,
    });
  }
}

test("2C-2B-A: GET /v1/admin/overview returns 200 with data.overview, real customer counts, and honest unavailable domains", async () => {
  const { server, customerRepository, overviewService } = createWiredBackendServer();
  await seedCustomers(customerRepository, 4); // i=0,3 suspended (2); i=1,2 active (2)

  let overviewCalls = 0;
  const origGetOverview = overviewService.getOverview.bind(overviewService);
  overviewService.getOverview = async () => {
    overviewCalls += 1;
    return origGetOverview();
  };

  const { baseUrl } = await startServer(server);
  try {
    // 1. Unauthenticated / unauthorized requests fail BEFORE invoking overviewService
    const unauth = await fetch(`${baseUrl}/v1/admin/overview`);
    assert.equal(unauth.status, 401);
    const unknownAdmin = await fetch(`${baseUrl}/v1/admin/overview`, {
      headers: { Authorization: "Bearer tok-unknown" },
    });
    assert.equal(unknownAdmin.status, 403);
    const disabledAdmin = await fetch(`${baseUrl}/v1/admin/overview`, {
      headers: { Authorization: "Bearer tok-disabled" },
    });
    assert.equal(disabledAdmin.status, 403);
    const unverifiedAdmin = await fetch(`${baseUrl}/v1/admin/overview`, {
      headers: { Authorization: "Bearer tok-unverified" },
    });
    assert.equal(unverifiedAdmin.status, 401);
    assert.equal(overviewCalls, 0);

    // 2. super_admin and viewer both receive 200 with { ok: true, data: { overview }, requestId }
    for (const token of ["tok-super", "tok-viewer"]) {
      const res = await fetch(`${baseUrl}/v1/admin/overview`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Request-Id": `req-ov-${token}`,
        },
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as {
        ok: boolean;
        requestId: string;
        data: {
          overview: {
            generatedAt: string;
            customers: {
              available: boolean;
              total: number;
              active: number;
              suspended: number;
              newLast7Days: number;
              newLast30Days: number;
            };
            licenses: { available: boolean; reason: string };
            activations: { available: boolean; reason: string };
            telemetry: { available: boolean; reason: string };
          };
        };
      };
      assert.equal(json.ok, true);
      assert.equal(json.requestId, `req-ov-${token}`);
      assert.ok(json.data.overview);
      assert.equal(json.data.overview.customers.available, true);
      assert.equal(json.data.overview.customers.total, 4);
      assert.equal(json.data.overview.customers.active, 2);
      assert.equal(json.data.overview.customers.suspended, 2);
      assert.equal(json.data.overview.customers.newLast7Days, 4);
      assert.equal(json.data.overview.customers.newLast30Days, 4);
      assert.deepEqual(json.data.overview.licenses, { available: false, reason: "not_implemented" });
      assert.deepEqual(json.data.overview.activations, {
        available: false,
        reason: "not_implemented",
      });
      assert.deepEqual(json.data.overview.telemetry, {
        available: false,
        reason: "not_implemented",
      });
    }
    assert.equal(overviewCalls, 2);

    // 3. Service exception returns safe 500 without leaking internal error details
    overviewService.getOverview = async () => {
      throw new Error("INTERNAL_OVERVIEW_DB_SECRET_42");
    };
    const errRes = await fetch(`${baseUrl}/v1/admin/overview`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(errRes.status, 500);
    const errText = await errRes.text();
    assert.equal(errText.includes("INTERNAL_OVERVIEW_DB_SECRET_42"), false);
    assert.equal(errText.includes("at "), false);
    const errJson = JSON.parse(errText) as { ok: boolean; error: { code: string }; requestId: string };
    assert.equal(errJson.ok, false);
    assert.equal(errJson.error.code, "INTERNAL_ERROR");
    assert.ok(errJson.requestId);
  } finally {
    await closeServer(server);
  }
});

test("2C-2B-A2: missing optional overviewService and customerService return safe 503 SERVICE_UNAVAILABLE", async () => {
  const { adminRepository, identityVerifier } = createAuthFixture();
  const server = createBackendServer({
    config: loadConfig({ NODE_ENV: "test", AUTH_MODE: "test" }),
    logger: new StructuredLogger(() => {}),
    identityVerifier,
    adminRepository,
    auditService: new AuditService(new InMemoryAuditEventRepository()),
  });

  const { baseUrl } = await startServer(server);
  try {
    for (const path of [
      "/v1/admin/overview",
      "/v1/admin/customers",
      "/v1/admin/customers/cus_valid123",
    ]) {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: "Bearer tok-super" },
      });
      assert.equal(res.status, 503, `Expected 503 for ${path}`);
      const json = (await res.json()) as {
        ok: boolean;
        error: { code: string };
        requestId: string;
      };
      assert.equal(json.ok, false);
      assert.equal(json.error.code, "SERVICE_UNAVAILABLE");
      assert.ok(json.requestId);
    }
  } finally {
    await closeServer(server);
  }
});

test("2C-2B-B: GET /v1/admin/customers enforces auth, strict query parsing, pagination, filtering, and error safety", async () => {
  const { server, customerRepository, customerService } = createWiredBackendServer();
  await seedCustomers(customerRepository, 30);

  let listCalls = 0;
  const origList = customerService.listCustomers.bind(customerService);
  customerService.listCustomers = async (...args) => {
    listCalls += 1;
    return origList(...args);
  };

  const { baseUrl } = await startServer(server);
  try {
    // 1. Auth failures happen BEFORE query validation or service call
    const unauth = await fetch(`${baseUrl}/v1/admin/customers?limit=bad&unknown=1`);
    assert.equal(unauth.status, 401);
    const disabled = await fetch(`${baseUrl}/v1/admin/customers`, {
      headers: { Authorization: "Bearer tok-disabled" },
    });
    assert.equal(disabled.status, 403);
    assert.equal(listCalls, 0);

    // 2. Default pagination (limit 25, total omitted)
    const defRes = await fetch(`${baseUrl}/v1/admin/customers`, {
      headers: { Authorization: "Bearer tok-viewer" },
    });
    assert.equal(defRes.status, 200);
    const defJson = (await defRes.json()) as {
      ok: boolean;
      data: { items: Array<{ customer_id: string }>; nextCursor: string | null; total?: number };
      requestId: string;
    };
    assert.equal(defJson.ok, true);
    assert.equal(defJson.data.items.length, 25);
    assert.ok(defJson.data.nextCursor);
    assert.equal("total" in defJson.data, false);
    assert.ok(defJson.requestId);

    // 3. Explicit limit=1, limit=100, includeTotal=true / includeTotal=false
    const limit1Res = await fetch(`${baseUrl}/v1/admin/customers?limit=1&includeTotal=true`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(limit1Res.status, 200);
    const limit1Json = (await limit1Res.json()) as {
      data: { items: Array<{ customer_id: string }>; nextCursor: string | null; total?: number };
    };
    assert.equal(limit1Json.data.items.length, 1);
    assert.equal(limit1Json.data.total, 30);
    assert.ok(limit1Json.data.nextCursor);

    // Cursor pagination fetches next deterministic page
    const page2Res = await fetch(
      `${baseUrl}/v1/admin/customers?limit=1&cursor=${encodeURIComponent(limit1Json.data.nextCursor!)}`,
      { headers: { Authorization: "Bearer tok-super" } }
    );
    assert.equal(page2Res.status, 200);
    const page2Json = (await page2Res.json()) as {
      data: { items: Array<{ customer_id: string }> };
    };
    assert.equal(page2Json.data.items.length, 1);
    assert.notEqual(page2Json.data.items[0]!.customer_id, limit1Json.data.items[0]!.customer_id);

    // Cursor / filter mismatch returns 400 INVALID_CURSOR
    const mismatchRes = await fetch(
      `${baseUrl}/v1/admin/customers?status=active&cursor=${encodeURIComponent(limit1Json.data.nextCursor!)}`,
      { headers: { Authorization: "Bearer tok-super" } }
    );
    assert.equal(mismatchRes.status, 400);
    const mismatchJson = (await mismatchRes.json()) as { error: { code: string } };
    assert.equal(mismatchJson.error.code, "INVALID_CURSOR");

    const limit100Res = await fetch(`${baseUrl}/v1/admin/customers?limit=100&includeTotal=false`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(limit100Res.status, 200);
    const limit100Json = (await limit100Res.json()) as {
      data: { items: unknown[]; nextCursor: string | null; total?: number };
    };
    assert.equal(limit100Json.data.items.length, 30);
    assert.equal(limit100Json.data.nextCursor, null);
    assert.equal("total" in limit100Json.data, false);

    // 4. Valid status filter, search q, and empty result
    const activeRes = await fetch(`${baseUrl}/v1/admin/customers?status=active&limit=100`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(activeRes.status, 200);
    const activeJson = (await activeRes.json()) as {
      data: { items: Array<{ status: string }> };
    };
    assert.equal(activeJson.data.items.length, 20);
    assert.ok(activeJson.data.items.every((c) => c.status === "active"));

    const searchRes = await fetch(`${baseUrl}/v1/admin/customers?q=Alice`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(searchRes.status, 200);
    const searchJson = (await searchRes.json()) as {
      data: { items: Array<{ customer_id: string }> };
    };
    assert.equal(searchJson.data.items.length, 1);
    assert.equal(searchJson.data.items[0]!.customer_id, "cus_seed_0000");

    const emptyRes = await fetch(`${baseUrl}/v1/admin/customers?q=nonexistent_xyz_999`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(emptyRes.status, 200);
    const emptyJson = (await emptyRes.json()) as {
      data: { items: unknown[]; nextCursor: string | null };
    };
    assert.deepEqual(emptyJson.data.items, []);
    assert.equal(emptyJson.data.nextCursor, null);

    // 5. Invalid query parameters (limit, includeTotal, status, duplicates, unknown keys)
    const invalidQueries = [
      "?limit=0",
      "?limit=-1",
      "?limit=101",
      "?limit=1.5",
      "?limit=abc",
      "?limit=25abc",
      "?limit=",
      "?includeTotal=1",
      "?includeTotal=yes",
      "?includeTotal=TRUE",
      "?includeTotal=",
      "?status=deleted",
      "?limit=10&limit=20",
      "?status=active&status=suspended",
      "?includeTotal=true&includeTotal=false",
      "?limit=25&unexpected=value",
      "?unknown=1&unknown=2",
    ];

    for (const qs of invalidQueries) {
      const res = await fetch(`${baseUrl}/v1/admin/customers${qs}`, {
        headers: { Authorization: "Bearer tok-super" },
      });
      assert.equal(res.status, 400, `Expected 400 for query: ${qs}`);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      assert.equal(json.ok, false);
      assert.equal(json.error.code, "VALIDATION_ERROR", `Expected VALIDATION_ERROR for: ${qs}`);
    }

    // 6. Service exception returns safe 500
    customerService.listCustomers = async () => {
      throw new Error("SECRET_LIST_STORAGE_FAILURE_88");
    };
    const errRes = await fetch(`${baseUrl}/v1/admin/customers`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(errRes.status, 500);
    const errText = await errRes.text();
    assert.equal(errText.includes("SECRET_LIST_STORAGE_FAILURE_88"), false);
    const errJson = JSON.parse(errText) as { error: { code: string } };
    assert.equal(errJson.error.code, "INTERNAL_ERROR");
  } finally {
    await closeServer(server);
  }
});

test("2C-2B-C: GET /v1/admin/customers/:customerId enforces auth, safe decoding, DTO shape, and 400/404/500 semantics", async () => {
  const { server, customerRepository, customerService } = createWiredBackendServer();
  await seedCustomers(customerRepository, 1);

  let detailCalls = 0;
  const origGetById = customerService.getCustomerById.bind(customerService);
  customerService.getCustomerById = async (...args) => {
    detailCalls += 1;
    return origGetById(...args);
  };

  const { baseUrl } = await startServer(server);
  try {
    // 1. Auth failures happen BEFORE decoding/validation/service invocation
    const unauthMalformed = await fetch(`${baseUrl}/v1/admin/customers/cus_%ZZ`);
    assert.equal(unauthMalformed.status, 401);
    const disabledReq = await fetch(`${baseUrl}/v1/admin/customers/cus_seed_0000`, {
      headers: { Authorization: "Bearer tok-disabled" },
    });
    assert.equal(disabledReq.status, 403);
    assert.equal(detailCalls, 0);

    // 2. Existing customer returns 200 with data.customer containing only permitted fields
    const okRes = await fetch(`${baseUrl}/v1/admin/customers/cus_seed_0000`, {
      headers: { Authorization: "Bearer tok-viewer", "X-Request-Id": "req-detail-1" },
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      requestId: string;
      data: { customer: Record<string, unknown> };
    };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.requestId, "req-detail-1");
    assert.equal(okJson.data.customer.customer_id, "cus_seed_0000");
    assert.equal(okJson.data.customer.email, "user0@example.test");
    const allowedKeys = new Set([
      "customer_id",
      "email",
      "email_normalized",
      "name",
      "organization_name",
      "country_code",
      "status",
      "provenance",
      "created_at",
      "updated_at",
    ]);
    for (const k of Object.keys(okJson.data.customer)) {
      assert.ok(allowedKeys.has(k), `Unexpected customer DTO field: ${k}`);
    }

    // 3. Percent-encoded valid customer ID decodes safely and returns 200
    const encodedRes = await fetch(`${baseUrl}/v1/admin/customers/cus%5Fseed%5F0000`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(encodedRes.status, 200);
    const encodedJson = (await encodedRes.json()) as {
      data: { customer: { customer_id: string } };
    };
    assert.equal(encodedJson.data.customer.customer_id, "cus_seed_0000");

    // 4. Valid unknown ID returns 404 CUSTOMER_NOT_FOUND
    const notFoundRes = await fetch(`${baseUrl}/v1/admin/customers/cus_unknown_999999`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(notFoundRes.status, 404);
    const notFoundJson = (await notFoundRes.json()) as { error: { code: string } };
    assert.equal(notFoundJson.error.code, "CUSTOMER_NOT_FOUND");

    // 5. Invalid ID format returns 400 VALIDATION_ERROR
    const badIdRes = await fetch(`${baseUrl}/v1/admin/customers/bad-id`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(badIdRes.status, 400);
    const badIdJson = (await badIdRes.json()) as { error: { code: string } };
    assert.equal(badIdJson.error.code, "VALIDATION_ERROR");

    // 6. Malformed percent encoding returns 400 VALIDATION_ERROR without leaking raw path
    const badPctRes = await fetch(`${baseUrl}/v1/admin/customers/cus_%E0%A4%A`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(badPctRes.status, 400);
    const badPctText = await badPctRes.text();
    assert.equal(badPctText.includes("%E0%A4%A"), false);
    const badPctJson = JSON.parse(badPctText) as { error: { code: string } };
    assert.equal(badPctJson.error.code, "VALIDATION_ERROR");

    // 7. Empty trailing slash and nested path return 404 NOT_FOUND
    for (const badPath of [
      "/v1/admin/customers/",
      "/v1/admin/customers/cus_seed_0000/extra",
    ]) {
      const res = await fetch(`${baseUrl}${badPath}`, {
        headers: { Authorization: "Bearer tok-super" },
      });
      assert.equal(res.status, 404, `Expected 404 for ${badPath}`);
      const json = (await res.json()) as { error: { code: string } };
      assert.equal(json.error.code, "NOT_FOUND");
    }

    // 8. Service exception returns safe 500
    customerService.getCustomerById = async () => {
      throw new Error("SECRET_DETAIL_CRASH_77");
    };
    const errRes = await fetch(`${baseUrl}/v1/admin/customers/cus_seed_0000`, {
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(errRes.status, 500);
    const errText = await errRes.text();
    assert.equal(errText.includes("SECRET_DETAIL_CRASH_77"), false);
    const errJson = JSON.parse(errText) as { error: { code: string } };
    assert.equal(errJson.error.code, "INTERNAL_ERROR");
  } finally {
    await closeServer(server);
  }
});
