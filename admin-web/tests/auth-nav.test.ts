import test from "node:test";
import assert from "node:assert/strict";
import { AdminApiClient } from "../src/services/api-client.ts";
import {
  resolveAdminSession,
  unconfiguredIdentityAdapter,
  type IdentityProviderAdapter,
} from "../src/lib/auth-session.ts";
import { ADMIN_NAV_ITEMS } from "../src/components/navigation/navConfig.ts";

test("unconfigured identity provider stays strictly unauthenticated (fail-closed)", async () => {
  const client = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    fetchImpl: async () => {
      throw new Error("Should not call backend when IdP is unconfigured");
    },
  });

  const res = await resolveAdminSession(unconfiguredIdentityAdapter, client);
  assert.equal(res.status, "unauthenticated");
  assert.equal(res.principal, null);
  assert.ok(res.errorMessage?.includes("No production identity provider"));
});

test("returns forbidden when backend rejects authenticated non-admin with 403", async () => {
  const adapter: IdentityProviderAdapter = {
    name: "test_idp",
    isConfigured: true,
    async getAccessToken() {
      return "valid-idp-token";
    },
    async signOut() {},
  };

  const client = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          ok: false,
          requestId: "r-403",
          error: { code: "UNKNOWN_ADMIN", message: "Not in allowlist" },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      ),
  });

  const res = await resolveAdminSession(adapter, client);
  assert.equal(res.status, "forbidden");
  assert.equal(res.principal, null);
});

test("authenticates only when /v1/admin/me returns a valid principal", async () => {
  const adapter: IdentityProviderAdapter = {
    name: "test_idp",
    isConfigured: true,
    async getAccessToken() {
      return "valid-admin-token";
    },
    async signOut() {},
  };

  const client = new AdminApiClient({
    baseUrl: "http://127.0.0.1:8080",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          ok: true,
          requestId: "r-200",
          data: {
            admin: {
              adminId: "adm_1",
              subject: "sub_1",
              email: "admin@example.test",
              role: "super_admin",
              status: "active",
              provider: "test_idp",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ),
  });

  const res = await resolveAdminSession(adapter, client);
  assert.equal(res.status, "authenticated");
  assert.equal(res.principal?.adminId, "adm_1");
  assert.equal(res.principal?.role, "super_admin");
});

test("navigation config includes Personal & Friends Licenses separately from Commercial Licenses", () => {
  const paths = ADMIN_NAV_ITEMS.map((i) => i.to);
  assert.ok(paths.includes("/"));
  assert.ok(paths.includes("/health"));
  assert.ok(paths.includes("/audit-logs"));
  assert.ok(paths.includes("/personal-licenses"));
  assert.ok(paths.includes("/licenses"));
  assert.ok(paths.includes("/subscriptions"));

  const personal = ADMIN_NAV_ITEMS.find((i) => i.to === "/personal-licenses");
  assert.equal(personal?.stageBadge, "Planned");
  const subs = ADMIN_NAV_ITEMS.find((i) => i.to === "/subscriptions");
  assert.equal(subs?.stageBadge, "Deferred");
});
