import type {
  AdminUserDocument,
  CustomerDocument,
  CustomerListQuery,
  CustomerStatus,
  LicenseDocument,
  ActivationDocument,
  AuditEventDocument,
} from "./schemas.ts";

export type AdminUserRecord = Omit<AdminUserDocument, "role"> & { role: string };
export type CustomerRecord = CustomerDocument;
export type LicenseRecord = LicenseDocument;
export type ActivationRecord = ActivationDocument;
export type AuditEventRecord = AuditEventDocument;

export type CustomerDomainErrorCode =
  | "VALIDATION_ERROR"
  | "CUSTOMER_NOT_FOUND"
  | "DUPLICATE_CUSTOMER_ID"
  | "DUPLICATE_EMAIL"
  | "EMAIL_IMMUTABLE"
  | "IMMUTABLE_FIELD_MUTATION"
  | "INVALID_CURSOR"
  | "UNAUTHORIZED_ACTOR"
  | "INSUFFICIENT_PERMISSION";

export class CustomerDomainError extends Error {
  public readonly code: CustomerDomainErrorCode;
  public readonly statusCode: number;

  constructor(code: CustomerDomainErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "CustomerDomainError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface CustomerListResult {
  items: CustomerRecord[];
  nextCursor: string | null;
  /** Optional to stay compatible with Firestore cost model (avoid mandatory full-collection counts). */
  total?: number;
}

export interface CustomerStatusCounts {
  total: number;
  active: number;
  suspended: number;
}

export interface CustomerUpdateFields {
  name?: string;
  organization_name?: string | null;
  country_code?: string | null;
  status?: CustomerStatus;
  updated_at: string;
}

export interface AdminUserRepository {
  findById(adminId: string): Promise<AdminUserRecord | null>;
  findBySubject(subject: string): Promise<AdminUserRecord | null>;
  findByEmail(email: string): Promise<AdminUserRecord | null>;
  upsert(record: AdminUserRecord): Promise<void>;
}

/**
 * Provider-neutral CustomerRepository contract.
 *
 * Future Firestore transactional uniqueness design:
 * - Maintain a deterministic email-index collection `customerEmailIndex/{sha256(email_normalized)}`
 *   storing `{ customer_id, email_normalized, created_at }`.
 * - `create()` claims both the email-index document and `customers/{customer_id}` inside a single
 *   Firestore transaction, rejecting duplicates with `CustomerDomainError("DUPLICATE_EMAIL", ..., 409)`.
 * - Required composite indexes: `(status ASC, created_at DESC, customer_id ASC)` and
 *   `(created_at DESC, customer_id ASC)`.
 */
export interface CustomerCreateHooks {
  /**
   * Optional post-write hook (e.g. mandatory audit persistence).
   * If this hook throws, the repository MUST roll back the newly created record
   * (and its email-index entry) unless a newer concurrent mutation superseded it,
   * and propagate the original error.
   * In a future Firestore adapter, this runs inside the same Firestore transaction.
   */
  onPersisted?: (created: CustomerRecord) => Promise<void>;
}

export interface CustomerUpdateHooks {
  /**
   * Optional post-write hook (e.g. mandatory audit persistence).
   * If this hook throws, the repository MUST restore the previous snapshot ONLY IF
   * no concurrent mutation has superseded the written revision, and propagate the error.
   * In a future Firestore adapter, this runs inside the same Firestore transaction.
   */
  onPersisted?: (updated: CustomerRecord, previous: CustomerRecord) => Promise<void>;
}

export interface CustomerRepository {
  create(record: CustomerRecord, hooks?: CustomerCreateHooks): Promise<CustomerRecord>;
  getById(customerId: string): Promise<CustomerRecord | null>;
  getByNormalizedEmail(emailNormalized: string): Promise<CustomerRecord | null>;
  update(
    customerId: string,
    fields: CustomerUpdateFields,
    hooks?: CustomerUpdateHooks
  ): Promise<CustomerRecord>;
  list(query?: Partial<CustomerListQuery>): Promise<CustomerListResult>;
  countByStatus(): Promise<CustomerStatusCounts>;
  /**
   * Counts customers whose valid `created_at` satisfies `sinceIso <= created_at <= untilIso`
   * (inclusive UTC bounds; excludes invalid or future-dated timestamps beyond `untilIso`).
   */
  countCreatedSince(sinceIso: string, untilIso: string): Promise<number>;
}

export interface LicenseRepository {
  findById(licenseId: string): Promise<LicenseRecord | null>;
  listByCustomerId(customerId: string): Promise<LicenseRecord[]>;
  upsert(record: LicenseRecord): Promise<void>;
}

export interface ActivationRepository {
  findById(activationId: string): Promise<ActivationRecord | null>;
  listByLicenseId(licenseId: string): Promise<ActivationRecord[]>;
  upsert(record: ActivationRecord): Promise<void>;
}

export interface AuditEventRepository {
  append(event: AuditEventRecord): Promise<void>;
  listRecent(limit: number): Promise<AuditEventRecord[]>;
}

// ---------------------------------------------------------------------------
// Local / Test In-Memory Adapters (No Firestore SDK or GCP writes)
// ---------------------------------------------------------------------------

export class InMemoryAdminUserRepository implements AdminUserRepository {
  private readonly records = new Map<string, AdminUserRecord>();

  constructor(initial: AdminUserRecord[] = []) {
    for (const r of initial) {
      this.records.set(r.admin_id, r);
    }
  }

  public async findById(adminId: string): Promise<AdminUserRecord | null> {
    return this.records.get(adminId) ?? null;
  }

  public async findBySubject(subject: string): Promise<AdminUserRecord | null> {
    for (const r of this.records.values()) {
      if (r.subject === subject) return r;
    }
    return null;
  }

  public async findByEmail(email: string): Promise<AdminUserRecord | null> {
    const normalized = email.trim().toLowerCase();
    for (const r of this.records.values()) {
      if (r.email.trim().toLowerCase() === normalized) return r;
    }
    return null;
  }

  public async upsert(record: AdminUserRecord): Promise<void> {
    this.records.set(record.admin_id, record);
  }
}

export class InMemoryAuditEventRepository implements AuditEventRepository {
  private readonly events: AuditEventRecord[] = [];

  public async append(event: AuditEventRecord): Promise<void> {
    this.events.push(event);
  }

  public async listRecent(limit: number): Promise<AuditEventRecord[]> {
    return this.events.slice(-Math.max(1, limit)).reverse();
  }
}
