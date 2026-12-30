import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { AdminApiClient, createDefaultApiClient } from "../../services/api-client.ts";
import type { AdminPrincipal } from "../../types/api.ts";
import {
  resolveAdminSession,
  unconfiguredIdentityAdapter,
  type AuthStatus,
  type IdentityProviderAdapter,
} from "../../lib/auth-session.ts";

export { resolveAdminSession, unconfiguredIdentityAdapter };
export type { AuthStatus, IdentityProviderAdapter };

export interface AuthSessionState {
  status: AuthStatus;
  providerName: string;
  isProviderConfigured: boolean;
  principal: AdminPrincipal | null;
  errorMessage: string | null;
  verifySession: () => Promise<void>;
  getBearerToken: () => Promise<string | null>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthSessionState | undefined>(undefined);

export function AuthProvider({
  children,
  adapter = unconfiguredIdentityAdapter,
  apiClient,
}: {
  children: React.ReactNode;
  adapter?: IdentityProviderAdapter;
  apiClient?: AdminApiClient;
}) {
  const client = useMemo(() => apiClient ?? createDefaultApiClient(), [apiClient]);
  const [status, setStatus] = useState<AuthStatus>(
    adapter.isConfigured ? "unknown" : "unauthenticated"
  );
  const [principal, setPrincipal] = useState<AdminPrincipal | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(
    adapter.isConfigured
      ? null
      : "No production identity provider is configured (Firebase Auth vs Google OIDC decision pending)."
  );

  const verifySession = useCallback(async () => {
    setStatus("loading");
    const result = await resolveAdminSession(adapter, client);
    setStatus(result.status);
    setPrincipal(result.principal);
    setErrorMessage(result.errorMessage);
  }, [adapter, client]);

  const getBearerToken = useCallback(async () => {
    if (!adapter.isConfigured) return null;
    return adapter.getAccessToken();
  }, [adapter]);

  const signOut = useCallback(async () => {
    await adapter.signOut();
    setPrincipal(null);
    setStatus("unauthenticated");
  }, [adapter]);

  const value = useMemo<AuthSessionState>(
    () => ({
      status,
      providerName: adapter.name,
      isProviderConfigured: adapter.isConfigured,
      principal,
      errorMessage,
      verifySession,
      getBearerToken,
      signOut,
    }),
    [status, adapter.name, adapter.isConfigured, principal, errorMessage, verifySession, getBearerToken, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthSessionState {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
