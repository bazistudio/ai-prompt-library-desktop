import crypto from "node:crypto";
import { redactSensitiveData } from "../logging/logger.ts";
import type { AuditEventRecord, AuditEventRepository } from "../repositories/interfaces.ts";
import type { AdminRole } from "../auth/types.ts";

export interface RecordAuditInput {
  actorAdminId: string;
  actorRole: AdminRole | "unknown";
  action: string;
  resourceType: string;
  resourceId: string;
  requestId: string;
  outcome: "allowed" | "denied" | "failed";
  reason?: string;
  metadata?: Record<string, unknown>;
}

const ALLOWED_METADATA_KEYS = new Set([
  "permission",
  "method",
  "path",
  "statusCode",
  "targetRole",
  "previousStatus",
  "newStatus",
  "note",
]);

/**
 * Allowlists and redacts user-controlled metadata so secrets/tokens never reach audit storage.
 */
export function sanitizeAuditMetadata(
  raw: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!raw) return {};
  const filtered: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (ALLOWED_METADATA_KEYS.has(key)) {
      filtered[key] = redactSensitiveData(val);
    }
  }
  return filtered;
}

export class AuditPersistenceError extends Error {
  public readonly causeError: unknown;

  constructor(message: string, causeError: unknown) {
    super(message);
    this.name = "AuditPersistenceError";
    this.causeError = causeError;
  }
}

export class AuditService {
  private readonly repository: AuditEventRepository;

  constructor(repository: AuditEventRepository) {
    this.repository = repository;
  }

  /**
   * Persists an immutable audit event.
   * Fails loudly (`AuditPersistenceError`) if persistence fails so callers never
   * silently report success when a required audit record could not be stored.
   */
  public async record(input: RecordAuditInput): Promise<AuditEventRecord> {
    const event: AuditEventRecord = {
      event_id: `aud_${crypto.randomUUID()}`,
      actor_admin_id: input.actorAdminId,
      actor_role: input.actorRole,
      action: input.action,
      resource_type: input.resourceType,
      resource_id: input.resourceId,
      timestamp: new Date().toISOString(),
      request_id: input.requestId,
      outcome: input.outcome,
      reason: input.reason ? String(redactSensitiveData(input.reason)) : undefined,
      metadata: sanitizeAuditMetadata(input.metadata),
    };

    try {
      await this.repository.append(event);
      return event;
    } catch (err) {
      throw new AuditPersistenceError(
        "Failed to persist mandatory administrative audit event.",
        err
      );
    }
  }

  public async listRecent(limit = 50): Promise<AuditEventRecord[]> {
    return this.repository.listRecent(limit);
  }
}
