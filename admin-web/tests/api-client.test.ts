import test from "node:test";
import assert from "node:assert/strict";
import { AdminApiClient, resolveApiBaseUrl } from "../src/services/api-client.ts";
import { fetchBackendHealth } from "../src/services/health-api.ts";
import { fetchAuditLogs } from "../src/services/audit-api.ts";
import { AdminApiError } from "../src/types/api.ts";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("resolves API base URL and trims trailing slashes", () => {
  assert.equal(resolveApiBaseUrl("http://127.0.0.1:8080///"), "http://127.0.0.1:8080");
  assert.equal(resolveApiBaseUrl(undefined), "http://127.0.0.1:8080");
});

test("parses valid Stage 1 /v1/health response preserving not_configured states", async () => {
  const client = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    fetchImpl: async (input) => {
      assert.equal(String(input), "http://127.0.0.1:8080/v1/health");
      return jsonResponse(200, {
        ok: true,
        requestId: "req-1",
        data: {
          service: "prompty-admin-backend",
          apiVersion: "v1",
          status: "ok",
          environment: "development",
          dependencies: {
            authProvider: "disabled",
            firestore: "not_configured",
            kms: "not_configured",
          },
        },
      });
    },
  });

  const res = await fetchBackendHealth(client);
  assert.equal(res.requestId, "req-1");
  assert.equal(res.data.status, "ok");
  assert.equal(res.data.dependencies.firestore, "not_configured");
  assert.equal(res.data.dependencies.kms, "not_configured");
});

test("handles network failure cleanly", async () => {
  const client = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });

  await assert.rejects(
    () => fetchBackendHealth(client),
    (err: unknown) => err instanceof AdminApiError && err.kind === "NETWORK_ERROR"
  );
});

test("classifies HTTP 401, 403, 404, 429, and 500 errors", async () => {
  const cases: Array<[number, AdminApiError["kind"]]> = [
    [401, "UNAUTHORIZED"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [429, "RATE_LIMITED"],
    [500, "SERVER_ERROR"],
  ];

  for (const [status, expectedKind] of cases) {
    const client = new AdminApiClient({
      baseUrl: "http://127.0.0.1:8080",
      fetchImpl: async () =>
        jsonResponse(status, {
          ok: false,
          requestId: `req-${status}`,
          error: { code: "ERR", message: "failed" },
        }),
    });

    await assert.rejects(
      () => fetchAuditLogs(client, null),
      (err: unknown) =>
        err instanceof AdminApiError &&
        err.kind === expectedKind &&
        err.statusCode === status
    );
  }
});

test("rejects invalid JSON and invalid response schema", async () => {
  const badJsonClient = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    fetchImpl: async () => new Response("not-json", { status: 200 }),
  });
  await assert.rejects(
    () => fetchBackendHealth(badJsonClient),
    (err: unknown) => err instanceof AdminApiError && err.kind === "INVALID_JSON"
  );

  const badSchemaClient = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    fetchImpl: async () => jsonResponse(200, { ok: true, requestId: "r", data: { wrong: true } }),
  });
  await assert.rejects(
    () => fetchBackendHealth(badSchemaClient),
    (err: unknown) => err instanceof AdminApiError && err.kind === "INVALID_SCHEMA"
  );
});

test("aborts and reports TIMEOUT when backend hangs", async () => {
  const client = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    defaultTimeoutMs: 30,
    fetchImpl: async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      }),
  });

  await assert.rejects(
    () => fetchBackendHealth(client),
    (err: unknown) => err instanceof AdminApiError && err.kind === "TIMEOUT"
  );
});

test("parses valid /v1/admin/audit-logs response", async () => {
  const client = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    fetchImpl: async (_input, init) => {
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers.Authorization, "Bearer test-token");
      return jsonResponse(200, {
        ok: true,
        requestId: "req-audit-1",
        data: {
          events: [
            {
              event_id: "aud_1",
              actor_admin_id: "adm_1",
              actor_role: "super_admin",
              action: "admin.system.verify_privileged",
              resource_type: "system",
              resource_id: "config",
              timestamp: "2026-12-30T12:00:00.000Z",
              request_id: "req_1",
              outcome: "allowed",
              metadata: {},
            },
          ],
        },
      });
    },
  });

  const res = await fetchAuditLogs(client, "test-token");
  assert.equal(res.data.events.length, 1);
  assert.equal(res.data.events[0]?.event_id, "aud_1");
});
