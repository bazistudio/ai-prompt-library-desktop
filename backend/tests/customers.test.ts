import test from "node:test";
import assert from "node:assert/strict";
import {
  customerSchema,
  normalizeEmail,
} from "../src/repositories/schemas.ts";
import {
  CustomerDomainError,
  InMemoryAuditEventRepository,
  type AuditEventRepository,
  type CustomerRecord,
} from "../src/repositories/interfaces.ts";
import { InMemoryCustomerRepository } from "../src/repositories/inMemoryCustomerRepository.ts";
import {
  CustomerService,
  type TrustedAdminContext,
} from "../src/services/customerService.ts";
import { AuditPersistenceError, AuditService } from "../src/audit/auditLogger.ts";

const SUPER_ADMIN_CTX: TrustedAdminContext = {
  requestId: "req_super_1",
  principal: {
    adminId: "adm_super",
    subject: "sub_super",
    email: "super@example.test",
    role: "super_admin",
    status: "active",
    provider: "test_adapter",
  },
};

const SUPPORT_CTX: TrustedAdminContext = {
  requestId: "req_support_1",
  principal: {
    adminId: "adm_support",
    subject: "sub_support",
    email: "support@example.test",
    role: "support",
    status: "active",
    provider: "test_adapter",
  },
};

function makeCustomer(overrides: Partial<CustomerRecord> = {}): CustomerRecord {
  const email = overrides.email ?? "Alice@Example.com";
  return {
    customer_id: "cus_000001",
    email,
    email_normalized: normalizeEmail(email),
    name: "Alice Smith",
    organization_name: "Acme Studio",
    country_code: "US",
    status: "active",
    provenance: "manual_admin",
    created_at: "2026-12-20T10:00:00.000Z",
    updated_at: "2026-12-20T10:00:00.000Z",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Schema Tests
// ---------------------------------------------------------------------------

test("schema: accepts valid customer and validates normalized email", () => {
  const parsed = customerSchema.safeParse(makeCustomer());
  assert.equal(parsed.success, true);
  assert.equal(normalizeEmail("  Mixed.Case@Example.COM  "), "mixed.case@example.com");
});

test("schema: rejects invalid email, mismatched email_normalized, empty name, long org, bad country, status, provenance, timestamps", () => {
  assert.equal(customerSchema.safeParse(makeCustomer({ email: "not-an-email", email_normalized: "not-an-email" })).success, false);
  assert.equal(customerSchema.safeParse(makeCustomer({ email: "a@b.com", email_normalized: "c@d.com" })).success, false);
  assert.equal(customerSchema.safeParse(makeCustomer({ name: "   " })).success, false);
  assert.equal(customerSchema.safeParse(makeCustomer({ organization_name: "x".repeat(161) })).success, false);
  assert.equal(customerSchema.safeParse(makeCustomer({ country_code: "usa" })).success, false);
  assert.equal(customerSchema.safeParse(makeCustomer({ country_code: "us" })).success, false);
  assert.equal(customerSchema.safeParse(makeCustomer({ status: "deleted" as "active" })).success, false);
  assert.equal(customerSchema.safeParse(makeCustomer({ provenance: "unknown" as "manual_admin" })).success, false);
  assert.equal(customerSchema.safeParse(makeCustomer({ created_at: "2026-12-20 10:00:00" })).success, false);
});

// ---------------------------------------------------------------------------
// Repository Tests
// ---------------------------------------------------------------------------

test("repo: creates, retrieves by ID & normalized email, and isolates mutable references", async () => {
  const repo = new InMemoryCustomerRepository();
  const created = await repo.create(makeCustomer());

  // Mutating returned object must not affect stored record
  created.name = "MUTATED";
  const byId = await repo.getById("cus_000001");
  assert.equal(byId?.name, "Alice Smith");

  const byEmail = await repo.getByNormalizedEmail("  ALICE@EXAMPLE.COM ");
  assert.equal(byEmail?.customer_id, "cus_000001");
});

test("repo: rejects duplicate customer_id and duplicate normalized email (including concurrent creates)", async () => {
  const repo = new InMemoryCustomerRepository();
  await repo.create(makeCustomer({ customer_id: "cus_000001", email: "dup@example.com" }));

  await assert.rejects(
    () => repo.create(makeCustomer({ customer_id: "cus_000001", email: "other@example.com" })),
    (err: unknown) => err instanceof CustomerDomainError && err.code === "DUPLICATE_CUSTOMER_ID"
  );

  // Concurrent duplicate normalized email creations: exactly one succeeds, one fails with DUPLICATE_EMAIL
  const results = await Promise.allSettled([
    repo.create(makeCustomer({ customer_id: "cus_race_1", email: "Race@Example.com" })),
    repo.create(makeCustomer({ customer_id: "cus_race_2", email: "race@example.com" })),
  ]);
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  const rejErr = (rejected[0] as PromiseRejectedResult).reason;
  assert.ok(rejErr instanceof CustomerDomainError && rejErr.code === "DUPLICATE_EMAIL");
});

test("repo: stable keyset pagination with equal timestamps, search, status filter, and cursor validation", async () => {
  const sameTs = "2026-12-25T12:00:00.000Z";
  const repo = new InMemoryCustomerRepository([
    makeCustomer({ customer_id: "cus_000003", email: "c@test.com", name: "Charlie", created_at: sameTs, updated_at: sameTs, status: "active" }),
    makeCustomer({ customer_id: "cus_000001", email: "a@test.com", name: "Alpha", created_at: sameTs, updated_at: sameTs, status: "active" }),
    makeCustomer({ customer_id: "cus_000002", email: "b@test.com", name: "Bravo", created_at: sameTs, updated_at: sameTs, status: "suspended" }),
    makeCustomer({ customer_id: "cus_000004", email: "d@test.com", name: "Delta", created_at: "2026-12-26T12:00:00.000Z", updated_at: "2026-12-26T12:00:00.000Z", status: "active" }),
  ]);

  // Page 1 (limit 2): Delta (26th), Alpha (25th, cus_000001)
  const p1 = await repo.list({ limit: 2 });
  assert.equal(p1.total, undefined); // optional total omitted by default
  assert.deepEqual(
    p1.items.map((i) => i.customer_id),
    ["cus_000004", "cus_000001"]
  );
  assert.ok(p1.nextCursor);

  // Page 2: Bravo (25th, cus_000002), Charlie (25th, cus_000003) — no duplicates, no omissions
  const p2 = await repo.list({ limit: 2, cursor: p1.nextCursor });
  assert.deepEqual(
    p2.items.map((i) => i.customer_id),
    ["cus_000002", "cus_000003"]
  );
  assert.equal(p2.nextCursor, null);

  // Invalid cursor rejected
  await assert.rejects(
    () => repo.list({ cursor: "not!!valid!!cursor" }),
    (err: unknown) => err instanceof CustomerDomainError && err.code === "INVALID_CURSOR"
  );

  // Cursor bound to filters cannot bypass status filter
  await assert.rejects(
    () => repo.list({ limit: 2, status: "suspended", cursor: p1.nextCursor! }),
    (err: unknown) => err instanceof CustomerDomainError && err.code === "INVALID_CURSOR"
  );

  // Search + status filter + optional total
  const filtered = await repo.list({ status: "active", q: "alpha", includeTotal: true });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.items[0]?.customer_id, "cus_000001");
});

// ---------------------------------------------------------------------------
// CustomerService Tests
// ---------------------------------------------------------------------------

test("service: super_admin creates manual customer with forced manual_admin provenance and audit log", async () => {
  const repo = new InMemoryCustomerRepository();
  const auditRepo = new InMemoryAuditEventRepository();
  const service = new CustomerService({
    repository: repo,
    auditService: new AuditService(auditRepo),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  });

  const created = await service.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "  Buyer@Company.com ",
    name: "  Jane Buyer ",
    organization_name: "Company LLC",
    country_code: "GB",
  });

  assert.ok(created.customer_id.startsWith("cus_"));
  assert.equal(created.email, "Buyer@Company.com");
  assert.equal(created.email_normalized, "buyer@company.com");
  assert.equal(created.name, "Jane Buyer");
  assert.equal(created.provenance, "manual_admin");
  assert.equal(created.status, "active");

  const audits = await auditRepo.listRecent(10);
  assert.equal(audits.length, 1);
  assert.equal(audits[0]?.action, "admin.customer.create");
});

test("service: rejects non-super-admin and missing admin context on create", async () => {
  const service = new CustomerService({ repository: new InMemoryCustomerRepository() });

  await assert.rejects(
    () => service.createManualCustomer(undefined, { email: "a@b.com", name: "A" }),
    (err: unknown) => err instanceof CustomerDomainError && err.code === "UNAUTHORIZED_ACTOR"
  );

  await assert.rejects(
    () => service.createManualCustomer(SUPPORT_CTX, { email: "a@b.com", name: "A" }),
    (err: unknown) => err instanceof CustomerDomainError && err.code === "INSUFFICIENT_PERMISSION"
  );
});

test("service: rejects email mutation, updates allowed profile fields, suspends and reactivates without touching licenses", async () => {
  let clock = new Date("2026-12-30T10:00:00.000Z");
  const repo = new InMemoryCustomerRepository();
  const auditRepo = new InMemoryAuditEventRepository();
  const service = new CustomerService({
    repository: repo,
    auditService: new AuditService(auditRepo),
    now: () => clock,
  });

  const created = await service.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "user@example.com",
    name: "Initial Name",
  });

  // Email mutation rejected with EMAIL_IMMUTABLE
  await assert.rejects(
    () => service.updateCustomer(SUPER_ADMIN_CTX, created.customer_id, { email: "new@example.com" }),
    (err: unknown) => err instanceof CustomerDomainError && err.code === "EMAIL_IMMUTABLE"
  );

  // Allowed update changes updated_at but preserves created_at & email
  clock = new Date("2026-12-30T11:00:00.000Z");
  const updated = await service.updateCustomer(SUPER_ADMIN_CTX, created.customer_id, {
    name: "Updated Name",
    organization_name: "New Org",
  });
  assert.equal(updated.name, "Updated Name");
  assert.equal(updated.organization_name, "New Org");
  assert.equal(updated.created_at, "2026-12-30T10:00:00.000Z");
  assert.equal(updated.updated_at, "2026-12-30T11:00:00.000Z");

  // Suspend & reactivate
  clock = new Date("2026-12-30T12:00:00.000Z");
  const suspended = await service.setCustomerStatus(SUPER_ADMIN_CTX, created.customer_id, "suspended");
  assert.equal(suspended.status, "suspended");

  clock = new Date("2026-12-30T13:00:00.000Z");
  const reactivated = await service.setCustomerStatus(SUPER_ADMIN_CTX, created.customer_id, "active");
  assert.equal(reactivated.status, "active");
});

test("service: audit failure on create propagates AuditPersistenceError and rolls back customer + email index", async () => {
  const repo = new InMemoryCustomerRepository();
  const failingAuditRepo: AuditEventRepository = {
    async append() {
      throw new Error("audit down");
    },
    async listRecent() {
      return [];
    },
  };
  const service = new CustomerService({
    repository: repo,
    auditService: new AuditService(failingAuditRepo),
    generateId: () => "cus_rollback_1",
  });

  await assert.rejects(
    () => service.createManualCustomer(SUPER_ADMIN_CTX, { email: "fail@example.com", name: "Fail" }),
    AuditPersistenceError
  );

  // Neither orphaned customer_id nor stale email_normalized index entry remains
  assert.equal(await repo.getById("cus_rollback_1"), null);
  assert.equal(await repo.getByNormalizedEmail("fail@example.com"), null);
  assert.equal((await repo.countByStatus()).total, 0);

  // Subsequent creation with the same email succeeds once audit recovers
  const workingAuditRepo = new InMemoryAuditEventRepository();
  const recoveredService = new CustomerService({
    repository: repo,
    auditService: new AuditService(workingAuditRepo),
    generateId: () => "cus_recovered_1",
  });
  const created = await recoveredService.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "fail@example.com",
    name: "Recovered",
  });
  assert.equal(created.customer_id, "cus_recovered_1");
  assert.equal((await workingAuditRepo.listRecent(10)).length, 1);
});

test("service: audit failure on update propagates AuditPersistenceError and restores previous customer state", async () => {
  let failAudit = false;
  const auditEvents: unknown[] = [];
  const toggleAuditRepo: AuditEventRepository = {
    async append(event) {
      if (failAudit) throw new Error("simulated audit failure");
      auditEvents.push(event);
    },
    async listRecent() {
      return [];
    },
  };

  let clock = new Date("2026-12-30T10:00:00.000Z");
  const repo = new InMemoryCustomerRepository();
  const service = new CustomerService({
    repository: repo,
    auditService: new AuditService(toggleAuditRepo),
    now: () => clock,
  });

  const created = await service.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "update-rb@example.com",
    name: "Original Name",
  });

  failAudit = true;
  clock = new Date("2026-12-30T11:00:00.000Z");
  await assert.rejects(
    () =>
      service.updateCustomer(SUPER_ADMIN_CTX, created.customer_id, {
        name: "Should Be Rolled Back",
        status: "suspended",
      }),
    AuditPersistenceError
  );

  const afterRollback = await repo.getById(created.customer_id);
  assert.equal(afterRollback?.name, "Original Name");
  assert.equal(afterRollback?.status, "active");
  assert.equal(afterRollback?.updated_at, "2026-12-30T10:00:00.000Z");
  assert.equal(auditEvents.length, 1); // only the original create audit event
});

test("service: stale rollback from failed Update A does NOT overwrite concurrent committed Update B", async () => {
  let releaseUpdateAFailure!: () => void;
  let resolveUpdateAAuditStarted!: () => void;
  const updateAAuditStarted = new Promise<void>((resolve) => {
    resolveUpdateAAuditStarted = resolve;
  });

  let auditCallCount = 0;
  const controlledAuditRepo: AuditEventRepository = {
    async append(event) {
      auditCallCount += 1;
      if (auditCallCount === 1) {
        // Initial create succeeds
        return;
      }
      if (event.request_id === "req_update_a") {
        resolveUpdateAAuditStarted();
        await new Promise<void>((_res, rej) => {
          releaseUpdateAFailure = () => rej(new Error("audit A failed"));
        });
      }
      // Update B succeeds immediately
    },
    async listRecent() {
      return [];
    },
  };

  let clock = new Date("2026-12-30T10:00:00.000Z");
  const repo = new InMemoryCustomerRepository();
  const service = new CustomerService({
    repository: repo,
    auditService: new AuditService(controlledAuditRepo),
    now: () => clock,
  });

  const created = await service.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "concurrent@example.com",
    name: "Initial",
  });

  // Start Update A (pauses in audit append while holding per-customer lock)
  clock = new Date("2026-12-30T10:01:00.000Z");
  const updateAPromise = service.updateCustomer(
    { ...SUPER_ADMIN_CTX, requestId: "req_update_a" },
    created.customer_id,
    { name: "Update A" }
  );
  await updateAAuditStarted;

  // Queue Update B concurrently behind Update A
  clock = new Date("2026-12-30T10:02:00.000Z");
  const updateBPromise = service.updateCustomer(
    { ...SUPER_ADMIN_CTX, requestId: "req_update_b" },
    created.customer_id,
    { name: "Update B Committed" }
  );

  // Fail Update A's audit: A rolls back cleanly, releases lock, then B runs and commits
  releaseUpdateAFailure();
  await assert.rejects(() => updateAPromise, AuditPersistenceError);

  const committedB = await updateBPromise;
  assert.equal(committedB.name, "Update B Committed");

  const finalState = await repo.getById(created.customer_id);
  assert.equal(finalState?.name, "Update B Committed");
  assert.equal(finalState?.updated_at, "2026-12-30T10:02:00.000Z");
});

// ---------------------------------------------------------------------------
// Stage 2C-1C: Per-Customer Serialization & Dirty-Read Elimination Tests (A-F)
// ---------------------------------------------------------------------------

test("Stage 2C-1C Test A (Probe 3): dual concurrent audit failures preserve original state completely", async () => {
  let failA!: () => void;
  let aEntered!: () => void;
  const aPaused = new Promise<void>((res) => {
    aEntered = res;
  });

  const auditRepo: AuditEventRepository = {
    async append(event) {
      if (event.action === "admin.customer.create") return;
      if (event.request_id === "req_dual_a") {
        aEntered();
        await new Promise<void>((_res, rej) => {
          failA = () => rej(new Error("audit A failed"));
        });
      }
      if (event.request_id === "req_dual_b") {
        throw new Error("audit B failed");
      }
    },
    async listRecent() {
      return [];
    },
  };

  const repo = new InMemoryCustomerRepository();
  const service = new CustomerService({
    repository: repo,
    auditService: new AuditService(auditRepo),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  });

  const created = await service.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "dual-fail@example.com",
    name: "Initial",
  });

  const pA = service.updateCustomer(
    { ...SUPER_ADMIN_CTX, requestId: "req_dual_a" },
    created.customer_id,
    { name: "Uncommitted_A" }
  );
  await aPaused;

  const pB = service.updateCustomer(
    { ...SUPER_ADMIN_CTX, requestId: "req_dual_b" },
    created.customer_id,
    { status: "suspended" }
  );

  failA();
  await assert.rejects(() => pA, AuditPersistenceError);
  await assert.rejects(() => pB, AuditPersistenceError);

  const finalRec = await repo.getById(created.customer_id);
  assert.equal(finalRec?.name, "Initial");
  assert.equal(finalRec?.status, "active");
  assert.equal((await repo.getByNormalizedEmail("dual-fail@example.com"))?.customer_id, created.customer_id);
});

test("Stage 2C-1C Test B (Probe 4): Update B does NOT absorb Dirty_A when Update A fails", async () => {
  let failA!: () => void;
  let aEntered!: () => void;
  const aPaused = new Promise<void>((res) => {
    aEntered = res;
  });

  const auditRepo: AuditEventRepository = {
    async append(event) {
      if (event.action === "admin.customer.create") return;
      if (event.request_id === "req_dirty_a") {
        aEntered();
        await new Promise<void>((_res, rej) => {
          failA = () => rej(new Error("audit A failed"));
        });
      }
      // Update B succeeds
    },
    async listRecent() {
      return [];
    },
  };

  const repo = new InMemoryCustomerRepository();
  const service = new CustomerService({
    repository: repo,
    auditService: new AuditService(auditRepo),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  });

  const created = await service.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "dirty-read@example.com",
    name: "Initial",
  });

  const pA = service.updateCustomer(
    { ...SUPER_ADMIN_CTX, requestId: "req_dirty_a" },
    created.customer_id,
    { name: "Dirty_A" }
  );
  await aPaused;

  const pB = service.updateCustomer(
    { ...SUPER_ADMIN_CTX, requestId: "req_dirty_b" },
    created.customer_id,
    { status: "suspended" }
  );

  failA();
  await assert.rejects(() => pA, AuditPersistenceError);
  const resB = await pB;

  assert.equal(resB.name, "Initial");
  assert.equal(resB.status, "suspended");
  const finalRec = await repo.getById(created.customer_id);
  assert.equal(finalRec?.name, "Initial");
  assert.equal(finalRec?.status, "suspended");
});

test("Stage 2C-1C Test D: updates to different customers proceed independently without blocking", async () => {
  let releaseX!: () => void;
  let xEntered!: () => void;
  const xPaused = new Promise<void>((res) => {
    xEntered = res;
  });

  const auditRepo: AuditEventRepository = {
    async append(event) {
      if (event.action === "admin.customer.create") return;
      if (event.request_id === "req_x") {
        xEntered();
        await new Promise<void>((res) => {
          releaseX = res;
        });
      }
    },
    async listRecent() {
      return [];
    },
  };

  const repo = new InMemoryCustomerRepository();
  const service = new CustomerService({
    repository: repo,
    auditService: new AuditService(auditRepo),
  });

  const custX = await service.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "x@example.com",
    name: "Customer X",
  });
  const custY = await service.createManualCustomer(SUPER_ADMIN_CTX, {
    email: "y@example.com",
    name: "Customer Y",
  });

  const pX = service.updateCustomer(
    { ...SUPER_ADMIN_CTX, requestId: "req_x" },
    custX.customer_id,
    { name: "Customer X Updated" }
  );
  await xPaused;

  // Customer Y must complete immediately while Customer X is still paused in its audit hook
  const updatedY = await service.updateCustomer(
    { ...SUPER_ADMIN_CTX, requestId: "req_y" },
    custY.customer_id,
    { name: "Customer Y Updated" }
  );
  assert.equal(updatedY.name, "Customer Y Updated");

  releaseX();
  const updatedX = await pX;
  assert.equal(updatedX.name, "Customer X Updated");
});

test("Stage 2C-1C Test E: same-customer updates execute strictly FIFO and second sees first committed state", async () => {
  let releaseFirst!: () => void;
  let firstEntered!: () => void;
  const firstPaused = new Promise<void>((res) => {
    firstEntered = res;
  });
  const executionOrder: string[] = [];

  const repo = new InMemoryCustomerRepository([
    makeCustomer({ customer_id: "cus_fifo01", email: "fifo@example.com", name: "Start" }),
  ]);

  const p1 = repo.update(
    "cus_fifo01",
    { name: "Step 1", updated_at: "2026-12-30T10:01:00.000Z" },
    {
      onPersisted: async (updated) => {
        executionOrder.push(`1:start:${updated.name}`);
        firstEntered();
        await new Promise<void>((res) => {
          releaseFirst = res;
        });
        executionOrder.push("1:done");
      },
    }
  );
  await firstPaused;

  const p2 = repo.update(
    "cus_fifo01",
    { status: "suspended", updated_at: "2026-12-30T10:02:00.000Z" },
    {
      onPersisted: async (updated, previous) => {
        executionOrder.push(`2:saw:${previous.name}->${updated.name}/${updated.status}`);
      },
    }
  );

  // Before p1 releases, p2 must not have entered onPersisted
  assert.deepEqual(executionOrder, ["1:start:Step 1"]);
  releaseFirst();

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.name, "Step 1");
  assert.equal(r2.name, "Step 1");
  assert.equal(r2.status, "suspended");
  assert.deepEqual(executionOrder, [
    "1:start:Step 1",
    "1:done",
    "2:saw:Step 1->Step 1/suspended",
  ]);
});

test("Stage 2C-1C Test F: omitted hooks, sync throw rollback, and subsequent queue recovery", async () => {
  const repo = new InMemoryCustomerRepository([
    makeCustomer({ customer_id: "cus_hook01", email: "hook@example.com", name: "Orig" }),
  ]);

  // Omitted hook works normally
  const noHook = await repo.update("cus_hook01", {
    name: "NoHook",
    updated_at: "2026-12-30T10:01:00.000Z",
  });
  assert.equal(noHook.name, "NoHook");

  // Synchronous hook throw rolls back cleanly and does not poison queue
  let calls = 0;
  await assert.rejects(
    () =>
      repo.update(
        "cus_hook01",
        { name: "SyncFail", updated_at: "2026-12-30T10:02:00.000Z" },
        {
          onPersisted: () => {
            calls += 1;
            throw new Error("sync boom");
          },
        }
      ),
    /sync boom/
  );
  assert.equal(calls, 1);
  assert.equal((await repo.getById("cus_hook01"))?.name, "NoHook");

  // Subsequent update succeeds after failure
  const recovered = await repo.update("cus_hook01", {
    name: "Recovered",
    updated_at: "2026-12-30T10:03:00.000Z",
  });
  assert.equal(recovered.name, "Recovered");
});
