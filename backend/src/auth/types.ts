export type AdminRole = "super_admin" | "support" | "viewer";
export type AdminAccountStatus = "active" | "disabled";

export interface VerifiedIdentity {
  /** Subject identifier from the verified IdP (Firebase UID or Google OIDC `sub`). */
  subject: string;
  email: string;
  emailVerified: boolean;
  provider: "firebase" | "google_oidc" | "test_adapter";
  issuedAt?: number;
  expiresAt?: number;
}

export interface AdminPrincipal {
  adminId: string;
  subject: string;
  email: string;
  role: AdminRole;
  status: AdminAccountStatus;
  provider: VerifiedIdentity["provider"];
}

/**
 * Provider-neutral identity verifier contract.
 * Implementations verify cryptographic bearer tokens issued by Firebase Auth or Google OIDC
 * and NEVER trust unsigned claims or client-supplied roles.
 */
export interface IdentityVerifier {
  readonly providerName: string;
  verifyBearerToken(token: string): Promise<VerifiedIdentity | null>;
}

/**
 * Fail-closed verifier used when no production IdP is configured yet.
 */
export class FailClosedIdentityVerifier implements IdentityVerifier {
  public readonly providerName = "disabled";

  public async verifyBearerToken(_token: string): Promise<null> {
    return null;
  }
}

/**
 * Test-only identity verifier for local automated tests.
 * Explicitly throws if instantiated in production mode.
 */
export class TestIdentityVerifier implements IdentityVerifier {
  public readonly providerName = "test_adapter";
  private readonly tokens: Map<string, VerifiedIdentity>;

  constructor(
    nodeEnv: string,
    tokenMap: Record<string, VerifiedIdentity> = {}
  ) {
    if (nodeEnv === "production") {
      throw new Error("TestIdentityVerifier cannot be instantiated in production.");
    }
    this.tokens = new Map(Object.entries(tokenMap));
  }

  public registerToken(token: string, identity: VerifiedIdentity): void {
    this.tokens.set(token, identity);
  }

  public async verifyBearerToken(token: string): Promise<VerifiedIdentity | null> {
    const identity = this.tokens.get(token);
    if (!identity) return null;
    if (identity.expiresAt !== undefined && identity.expiresAt <= Date.now()) {
      return null;
    }
    return identity;
  }
}
