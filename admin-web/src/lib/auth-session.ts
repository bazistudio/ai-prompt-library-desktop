import type { AdminApiClient } from "../services/api-client.ts";
import { AdminApiError, type AdminPrincipal } from "../types/api.ts";

export type AuthStatus =
  | "unknown"
  | "loading"
  | "authenticated"
  | "unauthenticated"
  | "forbidden"
  | "error";

/**
 * Provider-neutral identity adapter contract.
 * Future Stage implementations will wire Firebase Auth or Google OIDC here.
 * Tokens must NEVER be persisted in localStorage or hardcoded in frontend code.
 */
export interface IdentityProviderAdapter {
  readonly name: string;
  readonly isConfigured: boolean;
  getAccessToken(): Promise<string | null>;
  signOut(): Promise<void>;
}

export const unconfiguredIdentityAdapter: IdentityProviderAdapter = {
  name: "unconfigured",
  isConfigured: false,
  async getAccessToken(): Promise<null> {
    return null;
  },
  async signOut(): Promise<void> {
    // No-op when unconfigured
  },
};

function validateAdminMeData(raw: unknown): { admin: AdminPrincipal } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const admin = obj.admin as Record<string, unknown> | undefined;
  if (
    !admin ||
    typeof admin !== "object" ||
    typeof admin.adminId !== "string" ||
    typeof admin.subject !== "string" ||
    typeof admin.email !== "string" ||
    (admin.role !== "super_admin" && admin.role !== "support" && admin.role !== "viewer") ||
    (admin.status !== "active" && admin.status !== "disabled") ||
    typeof admin.provider !== "string"
  ) {
    return null;
  }
  return { admin: admin as unknown as AdminPrincipal };
}

/**
 * Pure session verification helper.
 * Never fabricates an authenticated state without a valid provider token verified by `/v1/admin/me`.
 */
export async function resolveAdminSession(
  adapter: IdentityProviderAdapter,
  apiClient: AdminApiClient
): Promise<{
  status: AuthStatus;
  principal: AdminPrincipal | null;
  errorMessage: string | null;
}> {
  if (!adapter.isConfigured) {
    return {
      status: "unauthenticated",
      principal: null,
      errorMessage:
        "No production identity provider is configured (Firebase Auth vs Google OIDC decision pending).",
    };
  }

  const token = await adapter.getAccessToken();
  if (!token) {
    return {
      status: "unauthenticated",
      principal: null,
      errorMessage: null,
    };
  }

  try {
    const res = await apiClient.request<{ admin: AdminPrincipal }>(
      { path: "/v1/admin/me", bearerToken: token },
      validateAdminMeData
    );
    return {
      status: "authenticated",
      principal: res.data.admin,
      errorMessage: null,
    };
  } catch (err) {
    if (err instanceof AdminApiError) {
      if (err.kind === "FORBIDDEN") {
        return {
          status: "forbidden",
          principal: null,
          errorMessage: err.message,
        };
      }
      if (err.kind === "UNAUTHORIZED") {
        return {
          status: "unauthenticated",
          principal: null,
          errorMessage: err.message,
        };
      }
      return {
        status: "error",
        principal: null,
        errorMessage: err.message,
      };
    }
    return {
      status: "error",
      principal: null,
      errorMessage: "Unexpected error verifying admin session.",
    };
  }
}
