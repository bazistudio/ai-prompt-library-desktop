import {
  customerListQuerySchema,
  customerSchema,
  normalizeEmail,
  type CustomerListQuery,
  type CustomerStatus,
} from "./schemas.ts";
import {
  CustomerDomainError,
  type CustomerCreateHooks,
  type CustomerListResult,
  type CustomerRecord,
  type CustomerRepository,
  type CustomerStatusCounts,
  type CustomerUpdateFields,
  type CustomerUpdateHooks,
} from "./interfaces.ts";

interface CursorPayload {
  created_at: string;
  customer_id: string;
  status: CustomerStatus | null;
  q: string | null;
}

function cloneCustomer(record: CustomerRecord): CustomerRecord {
  return { ...record };
}

function compareCustomers(a: CustomerRecord, b: CustomerRecord): number {
  const timeDiff = Date.parse(b.created_at) - Date.parse(a.created_at);
  if (timeDiff !== 0) return timeDiff;
  return a.customer_id < b.customer_id ? -1 : a.customer_id > b.customer_id ? 1 : 0;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw: string): CursorPayload {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new CustomerDomainError("INVALID_CURSOR", "Pagination cursor is malformed.", 400);
  }
  try {
    const json = Buffer.from(raw, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.created_at !== "string" ||
      Number.isNaN(Date.parse(parsed.created_at)) ||
      typeof parsed.customer_id !== "string" ||
      parsed.customer_id.length === 0 ||
      (parsed.status !== null && parsed.status !== "active" && parsed.status !== "suspended") ||
      (parsed.q !== null && typeof parsed.q !== "string")
    ) {
      throw new Error("Invalid cursor fields");
    }
    return {
      created_at: parsed.created_at,
      customer_id: parsed.customer_id,
      status: parsed.status as CustomerStatus | null,
      q: parsed.q as string | null,
    };
  } catch (err) {
    if (err instanceof CustomerDomainError) throw err;
    throw new CustomerDomainError("INVALID_CURSOR", "Pagination cursor is invalid.", 400);
  }
}

/**
 * In-memory CustomerRepository adapter for local development and automated tests.
 *
 * Guarantees within a single Node.js process:
 * - Atomic check-and-insert on `customer_id` and `email_normalized` (no await between check & write).
 * - Defensive cloning on all inputs and outputs (no shared mutable references).
 * - Schema validation at repository boundaries.
 * - Stable keyset pagination (`created_at DESC, customer_id ASC`) with filter-bound opaque cursors.
 *
 * Limitation: Does NOT provide cross-process or distributed concurrency guarantees.
 */
export class InMemoryCustomerRepository implements CustomerRepository {
  private readonly byId = new Map<string, CustomerRecord>();
  private readonly emailIndex = new Map<string, string>(); // email_normalized -> customer_id
  private readonly revisions = new Map<string, number>(); // monotonic per-customer revision for CAS rollback
  private readonly updateLocks = new Map<string, Promise<void>>(); // per-customer FIFO serialization queue

  private async withCustomerLock<T>(customerId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.updateLocks.get(customerId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.updateLocks.set(customerId, tail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.updateLocks.get(customerId) === tail) {
        this.updateLocks.delete(customerId);
      }
    }
  }

  constructor(initial: CustomerRecord[] = []) {
    for (const raw of initial) {
      const parsed = customerSchema.safeParse(raw);
      if (!parsed.success) {
        throw new CustomerDomainError(
          "VALIDATION_ERROR",
          `Invalid initial customer record: ${parsed.error.issues[0]?.message ?? "schema error"}`,
          400
        );
      }
      const doc = parsed.data;
      if (this.byId.has(doc.customer_id)) {
        throw new CustomerDomainError("DUPLICATE_CUSTOMER_ID", "Duplicate customer_id.", 409);
      }
      if (this.emailIndex.has(doc.email_normalized)) {
        throw new CustomerDomainError("DUPLICATE_EMAIL", "A customer with this email already exists.", 409);
      }
      this.byId.set(doc.customer_id, cloneCustomer(doc));
      this.emailIndex.set(doc.email_normalized, doc.customer_id);
      this.revisions.set(doc.customer_id, 1);
    }
  }

  public async create(
    record: CustomerRecord,
    hooks?: CustomerCreateHooks
  ): Promise<CustomerRecord> {
    const parsed = customerSchema.safeParse(record);
    if (!parsed.success) {
      throw new CustomerDomainError(
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        400
      );
    }

    const doc = parsed.data;
    // Synchronous atomic check-and-insert within single-threaded JS event loop
    if (this.byId.has(doc.customer_id)) {
      throw new CustomerDomainError(
        "DUPLICATE_CUSTOMER_ID",
        `Customer ID '${doc.customer_id}' already exists.`,
        409
      );
    }
    if (this.emailIndex.has(doc.email_normalized)) {
      throw new CustomerDomainError(
        "DUPLICATE_EMAIL",
        "A customer with this email address already exists.",
        409
      );
    }

    const stored = cloneCustomer(doc);
    const createdRevision = 1;
    this.byId.set(stored.customer_id, stored);
    this.emailIndex.set(stored.email_normalized, stored.customer_id);
    this.revisions.set(stored.customer_id, createdRevision);

    if (hooks?.onPersisted) {
      try {
        await hooks.onPersisted(cloneCustomer(stored));
      } catch (err) {
        // Revision-guarded rollback: remove only if no concurrent mutation superseded revision 1
        if (this.revisions.get(stored.customer_id) === createdRevision) {
          this.byId.delete(stored.customer_id);
          if (this.emailIndex.get(stored.email_normalized) === stored.customer_id) {
            this.emailIndex.delete(stored.email_normalized);
          }
          this.revisions.delete(stored.customer_id);
        }
        throw err;
      }
    }

    return cloneCustomer(stored);
  }

  public async getById(customerId: string): Promise<CustomerRecord | null> {
    const found = this.byId.get(customerId);
    return found ? cloneCustomer(found) : null;
  }

  public async getByNormalizedEmail(emailNormalized: string): Promise<CustomerRecord | null> {
    const normalized = normalizeEmail(emailNormalized);
    const id = this.emailIndex.get(normalized);
    if (!id) return null;
    const found = this.byId.get(id);
    return found ? cloneCustomer(found) : null;
  }

  public async update(
    customerId: string,
    fields: CustomerUpdateFields,
    hooks?: CustomerUpdateHooks
  ): Promise<CustomerRecord> {
    return this.withCustomerLock(customerId, async () => {
      const existing = this.byId.get(customerId);
      if (!existing) {
        throw new CustomerDomainError("CUSTOMER_NOT_FOUND", "Customer not found.", 404);
      }

      const previousSnapshot = cloneCustomer(existing);
      const candidate: CustomerRecord = {
        ...existing,
        ...(fields.name !== undefined ? { name: fields.name } : {}),
        ...(fields.status !== undefined ? { status: fields.status } : {}),
        updated_at: fields.updated_at,
      };

      if (fields.organization_name === null) {
        delete candidate.organization_name;
      } else if (fields.organization_name !== undefined) {
        candidate.organization_name = fields.organization_name;
      }

      if (fields.country_code === null) {
        delete candidate.country_code;
      } else if (fields.country_code !== undefined) {
        candidate.country_code = fields.country_code;
      }

      const parsed = customerSchema.safeParse(candidate);
      if (!parsed.success) {
        throw new CustomerDomainError(
          "VALIDATION_ERROR",
          parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          400
        );
      }

      const updated = cloneCustomer(parsed.data);
      const nextRevision = (this.revisions.get(customerId) ?? 0) + 1;
      this.byId.set(customerId, updated);
      this.revisions.set(customerId, nextRevision);

      if (hooks?.onPersisted) {
        try {
          await hooks.onPersisted(cloneCustomer(updated), cloneCustomer(previousSnapshot));
        } catch (err) {
          // Revision-guarded rollback retained as defense-in-depth inside per-customer critical section
          if (this.revisions.get(customerId) === nextRevision) {
            this.byId.set(customerId, cloneCustomer(previousSnapshot));
            this.revisions.set(customerId, nextRevision + 1);
          }
          throw err;
        }
      }

      return cloneCustomer(updated);
    });
  }

  public async list(rawQuery: Partial<CustomerListQuery> = {}): Promise<CustomerListResult> {
    const parsedQuery = customerListQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      throw new CustomerDomainError(
        "VALIDATION_ERROR",
        parsedQuery.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        400
      );
    }

    const { limit, status, cursor, includeTotal } = parsedQuery.data;
    const normalizedQ =
      parsedQuery.data.q && parsedQuery.data.q.length > 0
        ? parsedQuery.data.q.toLowerCase()
        : null;

    let decodedCursor: CursorPayload | null = null;
    if (cursor) {
      decodedCursor = decodeCursor(cursor);
      if (
        decodedCursor.status !== (status ?? null) ||
        decodedCursor.q !== normalizedQ
      ) {
        throw new CustomerDomainError(
          "INVALID_CURSOR",
          "Pagination cursor does not match active query filters.",
          400
        );
      }
    }

    let matched = Array.from(this.byId.values()).filter((rec) => {
      if (status && rec.status !== status) return false;
      if (normalizedQ) {
        const hayName = rec.name.toLowerCase();
        const hayEmail = rec.email_normalized;
        const hayId = rec.customer_id.toLowerCase();
        if (
          !hayName.includes(normalizedQ) &&
          !hayEmail.includes(normalizedQ) &&
          !hayId.includes(normalizedQ)
        ) {
          return false;
        }
      }
      return true;
    });

    matched.sort(compareCustomers);
    const total = includeTotal ? matched.length : undefined;

    if (decodedCursor) {
      const cursorTime = Date.parse(decodedCursor.created_at);
      matched = matched.filter((rec) => {
        const recTime = Date.parse(rec.created_at);
        if (recTime < cursorTime) return true;
        if (recTime === cursorTime && rec.customer_id > decodedCursor.customer_id) return true;
        return false;
      });
    }

    const pageSlice = matched.slice(0, limit);
    const hasMore = matched.length > limit;
    const last = pageSlice[pageSlice.length - 1];

    const nextCursor =
      hasMore && last
        ? encodeCursor({
            created_at: last.created_at,
            customer_id: last.customer_id,
            status: status ?? null,
            q: normalizedQ,
          })
        : null;

    return {
      items: pageSlice.map(cloneCustomer),
      nextCursor,
      ...(total !== undefined ? { total } : {}),
    };
  }

  public async countByStatus(): Promise<CustomerStatusCounts> {
    let active = 0;
    let suspended = 0;
    for (const rec of this.byId.values()) {
      if (rec.status === "active") active += 1;
      else if (rec.status === "suspended") suspended += 1;
    }
    return {
      total: active + suspended,
      active,
      suspended,
    };
  }

  public async countCreatedSince(sinceIso: string, untilIso: string): Promise<number> {
    const sinceMs = Date.parse(sinceIso);
    const untilMs = Date.parse(untilIso);
    if (Number.isNaN(sinceMs) || Number.isNaN(untilMs) || sinceMs > untilMs) {
      throw new CustomerDomainError("VALIDATION_ERROR", "Invalid date window bounds.", 400);
    }

    let count = 0;
    for (const rec of this.byId.values()) {
      const createdMs = Date.parse(rec.created_at);
      if (Number.isNaN(createdMs)) continue;
      if (createdMs >= sinceMs && createdMs <= untilMs) {
        count += 1;
      }
    }
    return count;
  }
}
