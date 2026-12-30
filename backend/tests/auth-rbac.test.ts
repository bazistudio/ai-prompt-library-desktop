import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config/env.ts";
import { StructuredLogger } from "../src/logging/logger.ts";
import {
  FailClosedIdentityVerifier,
  TestIdentityVerifier,
} from "../src/auth/types.ts";
import { authorizeAdminRequest } from "../src/auth/rbac.ts";
import {
  InMemoryAdminUserRepository,
  InMemoryAuditEventRepository,
} from "../src/repositories/interfaces.ts";
import { AuditService } from "../src/audit/auditLogger.ts";
import { createBackendServer } from "../src/http/server.ts";

const nowIso = new Date().toISOString();

function createTestRepos() {
  const adminRepo = new InMemoryAdminUserRepository([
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
    {
      admin_id: "adm_badrole",
      subject: "sub_badrole",
      email: "badrole@example.test",
      role: "rogue_role",
      status: "active",
      created_at: nowIso,
      updated_at: nowIso,
    },
  ]);

  const verifier = new TestIdentityVerifier("test", {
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
    "tok-unknown-admin": {
      subject: "sub_unknown",
      email: "stranger@example.test",
      emailVerified: true,
      provider: "test_adapter",
    },
    "tok-unverified-email": {
      subject: "sub_super",
      email: "super@example.test",
      emailVerified: false,
      provider: "test_adapter",
    },
    "tok-badrole": {
      subject: "sub_badrole",
      email: "badrole@example.test",
      emailVerified: true,
      provider: "test_adapter",
    },
  });

  return { adminRepo, verifier };
}

test("rejects missing credentials", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const res = await authorizeAdminRequest({
    authorizationHeader: undefined,
    identityVerifier: verifier,
    adminRepository: adminRepo,
    requiredPermission: "dashboard:read",
  });
  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.statusCode, 401);
    assert.equal(res.code, "MISSING_CREDENTIALS");
  }
});

test("rejects invalid credentials", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const res = await authorizeAdminRequest({
    authorizationHeader: "Bearer invalid-token",
    identityVerifier: verifier,
    adminRepository: adminRepo,
    requiredPermission: "dashboard:read",
  });
  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.statusCode, 401);
    assert.equal(res.code, "INVALID_TOKEN");
  }
});

test("rejects unverified identity email", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const res = await authorizeAdminRequest({
    authorizationHeader: "Bearer tok-unverified-email",
    identityVerifier: verifier,
    adminRepository: adminRepo,
    requiredPermission: "dashboard:read",
  });
  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.statusCode, 401);
    assert.equal(res.code, "UNVERIFIED_EMAIL");
  }
});

test("rejects disabled administrator", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const res = await authorizeAdminRequest({
    authorizationHeader: "Bearer tok-disabled",
    identityVerifier: verifier,
    adminRepository: adminRepo,
    requiredPermission: "dashboard:read",
  });
  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.statusCode, 403);
    assert.equal(res.code, "DISABLED_ADMIN");
  }
});

test("rejects unknown administrator", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const res = await authorizeAdminRequest({
    authorizationHeader: "Bearer tok-unknown-admin",
    identityVerifier: verifier,
    adminRepository: adminRepo,
    requiredPermission: "dashboard:read",
  });
  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.statusCode, 403);
    assert.equal(res.code, "UNKNOWN_ADMIN");
  }
});

test("rejects unknown role", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const res = await authorizeAdminRequest({
    authorizationHeader: "Bearer tok-badrole",
    identityVerifier: verifier,
    adminRepository: adminRepo,
    requiredPermission: "dashboard:read",
  });
  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.statusCode, 403);
    assert.equal(res.code, "UNKNOWN_ROLE");
  }
});

test("rejects insufficient permissions", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const res = await authorizeAdminRequest({
    authorizationHeader: "Bearer tok-viewer",
    identityVerifier: verifier,
    adminRepository: adminRepo,
    requiredPermission: "system:settings:write",
  });
  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.statusCode, 403);
    assert.equal(res.code, "INSUFFICIENT_PERMISSION");
  }
});

test("accepts valid administrator with required permission", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const res = await authorizeAdminRequest({
    authorizationHeader: "Bearer tok-super",
    identityVerifier: verifier,
    adminRepository: adminRepo,
    requiredPermission: "system:settings:write",
  });
  assert.equal(res.allowed, true);
  if (res.allowed) {
    assert.equal(res.principal.adminId, "adm_super");
    assert.equal(res.principal.role, "super_admin");
  }
});

test("production configuration rejects test-only authentication", () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: "production", AUTH_MODE: "test" }),
    /Test-only authentication mode is strictly forbidden in production/
  );
  assert.throws(
    () => new TestIdentityVerifier("production"),
    /cannot be instantiated in production/
  );
});

test("HTTP server reports honest health and enforces RBAC", async () => {
  const { adminRepo, verifier } = createTestRepos();
  const auditRepo = new InMemoryAuditEventRepository();
  const server = createBackendServer({
    config: loadConfig({ NODE_ENV: "test", AUTH_MODE: "test" }),
    logger: new StructuredLogger(() => {}),
    identityVerifier: verifier,
    adminRepository: adminRepo,
    auditService: new AuditService(auditRepo),
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/v1/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = (await healthRes.json()) as {
      ok: boolean;
      data: { dependencies: { firestore: string; kms: string } };
    };
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.data.dependencies.firestore, "not_configured");
    assert.equal(healthBody.data.dependencies.kms, "not_configured");

    const deniedRes = await fetch(`${baseUrl}/v1/admin/system/verify-privileged`, {
      method: "POST",
      headers: { Authorization: "Bearer tok-viewer" },
    });
    assert.equal(deniedRes.status, 403);

    const allowedRes = await fetch(`${baseUrl}/v1/admin/system/verify-privileged`, {
      method: "POST",
      headers: { Authorization: "Bearer tok-super" },
    });
    assert.equal(allowedRes.status, 200);

    const logs = await auditRepo.listRecent(10);
    assert.equal(logs.length, 2);
    assert.equal(logs[0]?.outcome, "allowed");
    assert.equal(logs[1]?.outcome, "denied");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("fail-closed verifier rejects all tokens when IdP is disabled", async () => {
  const verifier = new FailClosedIdentityVerifier();
  const res = await verifier.verifyBearerToken("any-token");
  assert.equal(res, null);
});
