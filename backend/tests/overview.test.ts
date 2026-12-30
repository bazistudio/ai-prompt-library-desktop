import test from "node:test";
import assert from "node:assert/strict";
import { normalizeEmail } from "../src/repositories/schemas.ts";
import type { CustomerRecord } from "../src/repositories/interfaces.ts";
import { InMemoryCustomerRepository } from "../src/repositories/inMemoryCustomerRepository.ts";
import { OverviewService } from "../src/services/overviewService.ts";

function rec(id: string, createdAt: string, status: "active" | "suspended" = "active"): CustomerRecord {
  const email = `${id}@example.test`;
  return {
    customer_id: id,
    email,
    email_normalized: normalizeEmail(email),
    name: `Customer ${id}`,
    status,
    provenance: "manual_admin",
    created_at: createdAt,
    updated_at: createdAt,
  };
}

test("overview: handles empty customer dataset and marks unimplemented domains honestly", async () => {
  const refDate = new Date("2026-12-30T12:00:00.000Z");
  const service = new OverviewService({
    customerRepository: new InMemoryCustomerRepository(),
    now: () => refDate,
  });

  const overview = await service.getOverview();
  assert.equal(overview.generatedAt, "2026-12-30T12:00:00.000Z");
  assert.deepEqual(overview.customers, {
    available: true,
    total: 0,
    active: 0,
    suspended: 0,
    newLast7Days: 0,
    newLast30Days: 0,
  });
  assert.deepEqual(overview.licenses, { available: false, reason: "not_implemented" });
  assert.deepEqual(overview.activations, { available: false, reason: "not_implemented" });
  assert.deepEqual(overview.telemetry, { available: false, reason: "not_implemented" });
});

test("overview: computes exact 7d/30d inclusive boundaries, excludes future-dated timestamps, and preserves active+suspended=total", async () => {
  const refDate = new Date("2026-12-30T12:00:00.000Z");
  const repo = new InMemoryCustomerRepository([
    // Exactly at reference time (included in 7d & 30d)
    rec("cus_now001", "2026-12-30T12:00:00.000Z", "active"),
    // Exactly 7 days ago (inclusive boundary -> included in 7d & 30d)
    rec("cus_7d_in1", "2026-12-23T12:00:00.000Z", "suspended"),
    // 1ms before 7d boundary -> excluded from 7d, included in 30d
    rec("cus_7d_out", "2026-12-23T11:59:59.999Z", "active"),
    // Exactly 30 days ago (inclusive boundary -> included in 30d)
    rec("cus_30d_in", "2026-11-30T12:00:00.000Z", "active"),
    // 1ms before 30d boundary -> excluded from both 7d and 30d
    rec("cus_30d_ot", "2026-11-30T11:59:59.999Z", "suspended"),
    // Future-dated timestamp -> excluded from 7d & 30d windows, still counted in total status
    rec("cus_future", "2026-12-31T12:00:00.000Z", "active"),
  ]);

  let nowCalls = 0;
  const service = new OverviewService({
    customerRepository: repo,
    now: () => {
      nowCalls += 1;
      return refDate;
    },
  });

  const overview = await service.getOverview();
  assert.equal(nowCalls, 1); // single reference time captured per calculation
  assert.equal(overview.customers.total, 6);
  assert.equal(overview.customers.active, 4);
  assert.equal(overview.customers.suspended, 2);
  assert.equal(
    overview.customers.active + overview.customers.suspended,
    overview.customers.total
  );
  assert.equal(overview.customers.newLast7Days, 2);
  assert.equal(overview.customers.newLast30Days, 4);
});
