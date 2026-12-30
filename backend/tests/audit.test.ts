import test from "node:test";
import assert from "node:assert/strict";
import {
  AuditPersistenceError,
  AuditService,
  sanitizeAuditMetadata,
} from "../src/audit/auditLogger.ts";
import {
  InMemoryAuditEventRepository,
  type AuditEventRecord,
  type AuditEventRepository,
} from "../src/repositories/interfaces.ts";
import { redactSensitiveData } from "../src/logging/logger.ts";

test("records valid administrative action", async () => {
  const repo = new InMemoryAuditEventRepository();
  const service = new AuditService(repo);

  const evt = await service.record({
    actorAdminId: "adm_1",
    actorRole: "super_admin",
    action: "admin.license.issue",
    resourceType: "license",
    resourceId: "lic_123",
    requestId: "req_1",
    outcome: "allowed",
    metadata: { permission: "licenses:issue", note: "test issuance" },
  });

  assert.ok(evt.event_id.startsWith("aud_"));
  assert.equal(evt.actor_admin_id, "adm_1");
  assert.equal(evt.outcome, "allowed");
  const recent = await service.listRecent(10);
  assert.equal(recent.length, 1);
  assert.equal(recent[0]?.event_id, evt.event_id);
});

test("records denied privileged action", async () => {
  const repo = new InMemoryAuditEventRepository();
  const service = new AuditService(repo);

  const evt = await service.record({
    actorAdminId: "adm_viewer",
    actorRole: "viewer",
    action: "admin.system.verify_privileged",
    resourceType: "system",
    resourceId: "config",
    requestId: "req_2",
    outcome: "denied",
    reason: "INSUFFICIENT_PERMISSION",
    metadata: { permission: "system:settings:write", statusCode: 403 },
  });

  assert.equal(evt.outcome, "denied");
  assert.equal(evt.reason, "INSUFFICIENT_PERMISSION");
  assert.equal(evt.metadata.statusCode, 403);
});

test("redacts sensitive information and strips non-allowlisted metadata", () => {
  const sanitized = sanitizeAuditMetadata({
    note: "Bearer secret-jwt-value",
    password: "super-secret-password",
    privateKey: "-----BEGIN PRIVATE KEY-----",
    permission: "audit:read",
  });

  assert.equal(sanitized.note, "[REDACTED]");
  assert.equal(sanitized.permission, "audit:read");
  assert.equal("password" in sanitized, false);
  assert.equal("privateKey" in sanitized, false);

  const redactedLog = redactSensitiveData({
    authorization: "Bearer abc",
    signingKey: "raw-key",
    safeField: "ok",
  }) as Record<string, unknown>;
  assert.equal(redactedLog.authorization, "[REDACTED]");
  assert.equal(redactedLog.signingKey, "[REDACTED]");
  assert.equal(redactedLog.safeField, "ok");
});

test("fails loudly when audit persistence fails", async () => {
  const failingRepo: AuditEventRepository = {
    async append(_event: AuditEventRecord): Promise<void> {
      throw new Error("Simulated disk/Firestore failure");
    },
    async listRecent(): Promise<AuditEventRecord[]> {
      return [];
    },
  };
  const service = new AuditService(failingRepo);

  await assert.rejects(
    () =>
      service.record({
        actorAdminId: "adm_1",
        actorRole: "super_admin",
        action: "admin.system.verify_privileged",
        resourceType: "system",
        resourceId: "config",
        requestId: "req_fail",
        outcome: "allowed",
      }),
    AuditPersistenceError
  );
});
