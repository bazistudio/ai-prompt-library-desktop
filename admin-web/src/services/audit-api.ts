import type { AdminApiClient } from "./api-client.ts";
import type { AuditEventRecord } from "../types/api.ts";

function isAuditEventRecord(raw: unknown): raw is AuditEventRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const e = raw as Record<string, unknown>;
  return (
    typeof e.event_id === "string" &&
    typeof e.actor_admin_id === "string" &&
    typeof e.actor_role === "string" &&
    typeof e.action === "string" &&
    typeof e.resource_type === "string" &&
    typeof e.resource_id === "string" &&
    typeof e.timestamp === "string" &&
    typeof e.request_id === "string" &&
    (e.outcome === "allowed" || e.outcome === "denied" || e.outcome === "failed") &&
    typeof e.metadata === "object" &&
    e.metadata !== null
  );
}

export function validateAuditLogsData(raw: unknown): { events: AuditEventRecord[] } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.events)) return null;
  if (!obj.events.every(isAuditEventRecord)) return null;
  return { events: obj.events };
}

export async function fetchAuditLogs(
  client: AdminApiClient,
  bearerToken: string | null,
  signal?: AbortSignal
): Promise<{ data: { events: AuditEventRecord[] }; requestId: string }> {
  return client.request<{ events: AuditEventRecord[] }>(
    {
      path: "/v1/admin/audit-logs",
      bearerToken,
      signal,
    },
    validateAuditLogsData
  );
}
