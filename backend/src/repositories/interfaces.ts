import type {
  AdminUserDocument,
  CustomerDocument,
  LicenseDocument,
  ActivationDocument,
  AuditEventDocument,
} from "./schemas.ts";

export type AdminUserRecord = Omit<AdminUserDocument, "role"> & { role: string };
export type CustomerRecord = CustomerDocument;
export type LicenseRecord = LicenseDocument;
export type ActivationRecord = ActivationDocument;
export type AuditEventRecord = AuditEventDocument;

export interface AdminUserRepository {
  findById(adminId: string): Promise<AdminUserRecord | null>;
  findBySubject(subject: string): Promise<AdminUserRecord | null>;
  findByEmail(email: string): Promise<AdminUserRecord | null>;
  upsert(record: AdminUserRecord): Promise<void>;
}

export interface CustomerRepository {
  findById(customerId: string): Promise<CustomerRecord | null>;
  findByEmail(email: string): Promise<CustomerRecord | null>;
  upsert(record: CustomerRecord): Promise<void>;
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
// Local / Test In-Memory Adapters (No Firestore SDK or GCP writes in Stage 1)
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
