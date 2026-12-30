import type { AdminPrincipal, AdminRole, IdentityVerifier } from "./types.ts";
import type { AdminUserRecord, AdminUserRepository } from "../repositories/interfaces.ts";

export type AdminPermission =
  | "dashboard:read"
  | "customers:read"
  | "customers:write"
  | "licenses:read"
  | "licenses:issue"
  | "licenses:revoke"
  | "activations:read"
  | "activations:manage"
  | "admins:manage"
  | "audit:read"
  | "system:settings:write";

const VALID_ROLES = new Set<AdminRole>(["super_admin", "support", "viewer"]);

/**
 * Central, explicit RBAC permission matrix.
 * Policy-dependent actions (`licenses:issue`, `licenses:revoke`, `customers:write`, `activations:manage`)
 * are restricted to `super_admin` by default until commercial support policy is finalized.
 */
export const ROLE_PERMISSIONS: Readonly<Record<AdminRole, ReadonlySet<AdminPermission>>> = {
  super_admin: new Set<AdminPermission>([
    "dashboard:read",
    "customers:read",
    "customers:write",
    "licenses:read",
    "licenses:issue",
    "licenses:revoke",
    "activations:read",
    "activations:manage",
    "admins:manage",
    "audit:read",
    "system:settings:write",
  ]),
  support: new Set<AdminPermission>([
    "dashboard:read",
    "customers:read",
    "licenses:read",
    "activations:read",
    "audit:read",
  ]),
  viewer: new Set<AdminPermission>([
    "dashboard:read",
    "customers:read",
    "licenses:read",
    "activations:read",
    "audit:read",
  ]),
};

export function isValidAdminRole(role: string): role is AdminRole {
  return VALID_ROLES.has(role as AdminRole);
}

export function hasPermission(role: AdminRole, permission: AdminPermission): boolean {
  if (!isValidAdminRole(role)) return false;
  return ROLE_PERMISSIONS[role].has(permission);
}

export type AuthFailureCode =
  | "MISSING_CREDENTIALS"
  | "INVALID_TOKEN"
  | "UNVERIFIED_EMAIL"
  | "UNKNOWN_ADMIN"
  | "DISABLED_ADMIN"
  | "UNKNOWN_ROLE"
  | "INSUFFICIENT_PERMISSION";

export type AuthorizationResult =
  | { allowed: true; principal: AdminPrincipal }
  | {
      allowed: false;
      statusCode: 401 | 403;
      code: AuthFailureCode;
      message: string;
      principal?: AdminPrincipal;
    };

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

/**
 * Fail-closed server-side authentication & RBAC authorization check.
 * 1. Extracts & cryptographically verifies bearer token via provider-neutral IdentityVerifier.
 * 2. Requires verified email on the identity.
 * 3. Resolves administrator record from the server-side allowlist repository (never trusts client roles).
 * 4. Verifies account status is `active` and role is recognized.
 * 5. Enforces the required permission when specified.
 */
export async function authorizeAdminRequest(params: {
  authorizationHeader: string | undefined;
  identityVerifier: IdentityVerifier;
  adminRepository: AdminUserRepository;
  requiredPermission?: AdminPermission;
}): Promise<AuthorizationResult> {
  const token = extractBearerToken(params.authorizationHeader);
  if (!token) {
    return {
      allowed: false,
      statusCode: 401,
      code: "MISSING_CREDENTIALS",
      message: "Authorization bearer token is required.",
    };
  }

  const identity = await params.identityVerifier.verifyBearerToken(token);
  if (!identity) {
    return {
      allowed: false,
      statusCode: 401,
      code: "INVALID_TOKEN",
      message: "Authentication token is invalid, expired, or unverified.",
    };
  }

  if (!identity.emailVerified) {
    return {
      allowed: false,
      statusCode: 401,
      code: "UNVERIFIED_EMAIL",
      message: "Administrator identity email is not verified.",
    };
  }

  const adminRecord: AdminUserRecord | null =
    (await params.adminRepository.findBySubject(identity.subject)) ??
    (await params.adminRepository.findByEmail(identity.email));

  if (!adminRecord) {
    return {
      allowed: false,
      statusCode: 403,
      code: "UNKNOWN_ADMIN",
      message: "Authenticated identity is not in the administrator allowlist.",
    };
  }

  if (adminRecord.status !== "active") {
    return {
      allowed: false,
      statusCode: 403,
      code: "DISABLED_ADMIN",
      message: "Administrator account is disabled.",
    };
  }

  if (!isValidAdminRole(adminRecord.role)) {
    return {
      allowed: false,
      statusCode: 403,
      code: "UNKNOWN_ROLE",
      message: "Administrator account has an unrecognized role.",
    };
  }

  const principal: AdminPrincipal = {
    adminId: adminRecord.admin_id,
    subject: identity.subject,
    email: adminRecord.email,
    role: adminRecord.role,
    status: adminRecord.status,
    provider: identity.provider,
  };

  if (params.requiredPermission && !hasPermission(principal.role, params.requiredPermission)) {
    return {
      allowed: false,
      statusCode: 403,
      code: "INSUFFICIENT_PERMISSION",
      message: `Role '${principal.role}' lacks required permission '${params.requiredPermission}'.`,
      principal,
    };
  }

  return { allowed: true, principal };
}
