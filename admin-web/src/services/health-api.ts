import type { AdminApiClient } from "./api-client.ts";
import type { HealthData } from "../types/api.ts";

export function validateHealthData(raw: unknown): HealthData | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const deps = obj.dependencies as Record<string, unknown> | undefined;
  if (
    typeof obj.service !== "string" ||
    typeof obj.apiVersion !== "string" ||
    typeof obj.status !== "string" ||
    typeof obj.environment !== "string" ||
    !deps ||
    typeof deps !== "object" ||
    typeof deps.authProvider !== "string" ||
    typeof deps.firestore !== "string" ||
    typeof deps.kms !== "string"
  ) {
    return null;
  }

  return {
    service: obj.service,
    apiVersion: obj.apiVersion,
    status: obj.status,
    environment: obj.environment,
    dependencies: {
      authProvider: deps.authProvider,
      firestore: deps.firestore,
      kms: deps.kms,
    },
  };
}

export async function fetchBackendHealth(
  client: AdminApiClient,
  signal?: AbortSignal
): Promise<{ data: HealthData; requestId: string }> {
  return client.request<HealthData>({ path: "/v1/health", signal }, validateHealthData);
}
