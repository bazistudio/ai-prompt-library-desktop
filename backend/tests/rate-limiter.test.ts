import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config/env.ts";
import { StructuredLogger } from "../src/logging/logger.ts";
import { FailClosedIdentityVerifier } from "../src/auth/types.ts";
import {
  InMemoryAdminUserRepository,
  InMemoryAuditEventRepository,
} from "../src/repositories/interfaces.ts";
import { AuditService } from "../src/audit/auditLogger.ts";
import { createBackendServer, InMemoryRateLimiter } from "../src/http/server.ts";

test("P3.1 removes expired entries while retaining active entries", () => {
  let currentTime = 1_000_000;
  const limiter = new InMemoryRateLimiter(10_000, 3, () => currentTime);

  assert.equal(limiter.check("10.0.0.1"), true);
  assert.equal(limiter.check("10.0.0.2"), true);
  assert.equal(limiter.size, 2);

  // Advance 5s: add an active client; earlier clients are still active
  currentTime += 5_000;
  assert.equal(limiter.check("10.0.0.3"), true);
  assert.equal(limiter.size, 3);

  // Advance 6s (total +11s): 10.0.0.1 and 10.0.0.2 are expired; 10.0.0.3 is still active
  currentTime += 6_000;
  assert.equal(limiter.check("10.0.0.4"), true);
  assert.equal(limiter.size, 2); // only 10.0.0.3 and 10.0.0.4 remain
});

test("P3.2 preserves exact counting and does not prematurely remove active buckets", () => {
  let currentTime = 2_000_000;
  const limiter = new InMemoryRateLimiter(10_000, 2, () => currentTime);

  assert.equal(limiter.check("192.168.1.10"), true);
  currentTime += 9_999; // 1ms before expiration — still active
  assert.equal(limiter.check("192.168.1.10"), true);
  assert.equal(limiter.check("192.168.1.10"), false); // 3rd request denied
  assert.equal(limiter.size, 1);

  // Advance 1ms: window expired, bucket is pruned and recreated on next request
  currentTime += 1;
  assert.equal(limiter.check("192.168.1.10"), true);
  assert.equal(limiter.size, 1);
});

test("P3.3 HTTP server returns 429 when threshold exceeded and recovers after window expiry", async () => {
  let currentTime = 5_000_000;
  const server = createBackendServer({
    config: loadConfig({
      NODE_ENV: "test",
      AUTH_MODE: "disabled",
      RATE_LIMIT_WINDOW_MS: "5000",
      RATE_LIMIT_MAX_REQUESTS: "2",
    }),
    logger: new StructuredLogger(() => {}),
    identityVerifier: new FailClosedIdentityVerifier(),
    adminRepository: new InMemoryAdminUserRepository(),
    auditService: new AuditService(new InMemoryAuditEventRepository()),
    now: () => currentTime,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    assert.equal((await fetch(`${baseUrl}/v1/health`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/v1/health`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/v1/health`)).status, 429);

    // Advance deterministic clock past 5000ms window
    currentTime += 5_001;
    assert.equal((await fetch(`${baseUrl}/v1/health`)).status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
