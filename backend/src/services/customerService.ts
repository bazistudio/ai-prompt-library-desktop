import crypto from "node:crypto";
import type { AdminPrincipal } from "../auth/types.ts";
import { hasPermission } from "../auth/rbac.ts";
import type { AuditService } from "../audit/auditLogger.ts";
import {
  customerCountryCodeSchema,
  customerEmailSchema,
  customerIdSchema,
  customerNameSchema,
  customerOrganizationSchema,
  customerStatusSchema,
  normalizeEmail,
  type CustomerListQuery,
  type CustomerStatus,
} from "../repositories/schemas.ts";
import {
  CustomerDomainError,
  type CustomerListResult,
  type CustomerRecord,
  type CustomerRepository,
} from "../repositories/interfaces.ts";

/**
 * Trusted server-side administrative context constructed ONLY after HTTP-layer
 * authentication (`authorizeAdminRequest`). Never constructed from unverified client headers.
 */
export interface TrustedAdminContext {
  principal: AdminPrincipal;
  requestId: string;
}

export interface CreateManualCustomerInput {
  email: string;
  name: string;
  organization_name?: string;
  country_code?: string;
}

export interface UpdateCustomerInput {
  name?: string;
  organization_name?: string | null;
  country_code?: string | null;
  status?: CustomerStatus;
  // Explicitly typed as unknown so accidental or malicious attempts can be detected & rejected
  email?: unknown;
  email_normalized?: unknown;
  customer_id?: unknown;
  provenance?: unknown;
  created_at?: unknown;
}

export interface CustomerServiceDeps {
  repository: CustomerRepository;
  auditService?: AuditService;
  now?: () => Date;
  generateId?: () => string;
}

function assertValidAdminContext(ctx: TrustedAdminContext | undefined): AdminPrincipal {
  if (!ctx || !ctx.principal || !ctx.requestId || !ctx.requestId.trim()) {
    throw new CustomerDomainError(
      "UNAUTHORIZED_ACTOR",
      "A verified administrative context is required.",
      401
    );
  }
  if (ctx.principal.status !== "active") {
    throw new CustomerDomainError(
      "UNAUTHORIZED_ACTOR",
      "Administrator account is not active.",
      403
    );
  }
  return ctx.principal;
}

/**
 * Provider-neutral CustomerService.
 *
 * Enforces locked Stage 2C business rules:
 * - Manual customer creation restricted strictly to `super_admin` with `customers:write`.
 * - Provenance is always forced to `manual_admin` (caller cannot override).
 * - Email is immutable on update (returns `EMAIL_IMMUTABLE`).
 * - Status transitions (`active` <-> `suspended`) NEVER cascade to licenses or activations.
 * - Mandatory audit recording propagates `AuditPersistenceError` loudly when `auditService` is attached.
 */
export class CustomerService {
  private readonly repository: CustomerRepository;
  private readonly auditService?: AuditService;
  private readonly now: () => Date;
  private readonly generateId: () => string;

  constructor(deps: CustomerServiceDeps) {
    this.repository = deps.repository;
    this.auditService = deps.auditService;
    this.now = deps.now ?? (() => new Date());
    this.generateId = deps.generateId ?? (() => `cus_${crypto.randomUUID().replace(/-/g, "")}`);
  }

  public async createManualCustomer(
    ctx: TrustedAdminContext | undefined,
    input: CreateManualCustomerInput
  ): Promise<CustomerRecord> {
    const principal = assertValidAdminContext(ctx);
    if (principal.role !== "super_admin" || !hasPermission(principal.role, "customers:write")) {
      throw new CustomerDomainError(
        "INSUFFICIENT_PERMISSION",
        "Manual customer creation requires super_admin with customers:write permission.",
        403
      );
    }

    const emailParsed = customerEmailSchema.safeParse(input.email);
    if (!emailParsed.success) {
      throw new CustomerDomainError(
        "VALIDATION_ERROR",
        emailParsed.error.issues[0]?.message ?? "Invalid email address.",
        400
      );
    }

    const nameParsed = customerNameSchema.safeParse(input.name);
    if (!nameParsed.success) {
      throw new CustomerDomainError(
        "VALIDATION_ERROR",
        nameParsed.error.issues[0]?.message ?? "Invalid customer name.",
        400
      );
    }

    const orgParsed = customerOrganizationSchema.safeParse(input.organization_name);
    if (!orgParsed.success) {
      throw new CustomerDomainError(
        "VALIDATION_ERROR",
        orgParsed.error.issues[0]?.message ?? "Invalid organization_name.",
        400
      );
    }

    const countryParsed = customerCountryCodeSchema.safeParse(input.country_code);
    if (!countryParsed.success) {
      throw new CustomerDomainError(
        "VALIDATION_ERROR",
        countryParsed.error.issues[0]?.message ?? "Invalid country_code.",
        400
      );
    }

    const nowIso = this.now().toISOString();
    const record: CustomerRecord = {
      customer_id: this.generateId(),
      email: emailParsed.data,
      email_normalized: normalizeEmail(emailParsed.data),
      name: nameParsed.data,
      ...(orgParsed.data !== undefined ? { organization_name: orgParsed.data } : {}),
      ...(countryParsed.data !== undefined ? { country_code: countryParsed.data } : {}),
      status: "active",
      provenance: "manual_admin",
      created_at: nowIso,
      updated_at: nowIso,
    };

    return this.repository.create(record, {
      onPersisted: this.auditService
        ? async (created) => {
            await this.auditService!.record({
              actorAdminId: principal.adminId,
              actorRole: principal.role,
              action: "admin.customer.create",
              resourceType: "customer",
              resourceId: created.customer_id,
              requestId: ctx!.requestId,
              outcome: "allowed",
              metadata: {
                permission: "customers:write",
                newStatus: created.status,
                note: "manual_admin",
              },
            });
          }
        : undefined,
    });
  }

  public async getCustomerById(
    ctx: TrustedAdminContext | undefined,
    customerId: string
  ): Promise<CustomerRecord> {
    const principal = assertValidAdminContext(ctx);
    if (!hasPermission(principal.role, "customers:read")) {
      throw new CustomerDomainError(
        "INSUFFICIENT_PERMISSION",
        "Reading customers requires customers:read permission.",
        403
      );
    }

    const idParsed = customerIdSchema.safeParse(customerId);
    if (!idParsed.success) {
      throw new CustomerDomainError("VALIDATION_ERROR", "Invalid customer_id format.", 400);
    }

    const found = await this.repository.getById(idParsed.data);
    if (!found) {
      throw new CustomerDomainError("CUSTOMER_NOT_FOUND", "Customer not found.", 404);
    }
    return found;
  }

  public async getCustomerByEmail(
    ctx: TrustedAdminContext | undefined,
    email: string
  ): Promise<CustomerRecord | null> {
    const principal = assertValidAdminContext(ctx);
    if (!hasPermission(principal.role, "customers:read")) {
      throw new CustomerDomainError(
        "INSUFFICIENT_PERMISSION",
        "Reading customers requires customers:read permission.",
        403
      );
    }

    const emailParsed = customerEmailSchema.safeParse(email);
    if (!emailParsed.success) {
      throw new CustomerDomainError("VALIDATION_ERROR", "Invalid email format.", 400);
    }

    return this.repository.getByNormalizedEmail(normalizeEmail(emailParsed.data));
  }

  public async listCustomers(
    ctx: TrustedAdminContext | undefined,
    query: Partial<CustomerListQuery> = {}
  ): Promise<CustomerListResult> {
    const principal = assertValidAdminContext(ctx);
    if (!hasPermission(principal.role, "customers:read")) {
      throw new CustomerDomainError(
        "INSUFFICIENT_PERMISSION",
        "Listing customers requires customers:read permission.",
        403
      );
    }
    return this.repository.list(query);
  }

  public async updateCustomer(
    ctx: TrustedAdminContext | undefined,
    customerId: string,
    input: UpdateCustomerInput
  ): Promise<CustomerRecord> {
    const principal = assertValidAdminContext(ctx);
    if (!hasPermission(principal.role, "customers:write")) {
      throw new CustomerDomainError(
        "INSUFFICIENT_PERMISSION",
        "Updating customers requires customers:write permission.",
        403
      );
    }

    const idParsed = customerIdSchema.safeParse(customerId);
    if (!idParsed.success) {
      throw new CustomerDomainError("VALIDATION_ERROR", "Invalid customer_id format.", 400);
    }

    if (input.email !== undefined || input.email_normalized !== undefined) {
      throw new CustomerDomainError(
        "EMAIL_IMMUTABLE",
        "Customer email address cannot be modified.",
        400
      );
    }

    if (
      input.customer_id !== undefined ||
      input.provenance !== undefined ||
      input.created_at !== undefined
    ) {
      throw new CustomerDomainError(
        "IMMUTABLE_FIELD_MUTATION",
        "Immutable customer identity fields cannot be modified.",
        400
      );
    }

    const existing = await this.repository.getById(idParsed.data);
    if (!existing) {
      throw new CustomerDomainError("CUSTOMER_NOT_FOUND", "Customer not found.", 404);
    }

    let validatedName: string | undefined;
    if (input.name !== undefined) {
      const parsed = customerNameSchema.safeParse(input.name);
      if (!parsed.success) {
        throw new CustomerDomainError(
          "VALIDATION_ERROR",
          parsed.error.issues[0]?.message ?? "Invalid customer name.",
          400
        );
      }
      validatedName = parsed.data;
    }

    let validatedOrg: string | null | undefined;
    if (input.organization_name === null) {
      validatedOrg = null;
    } else if (input.organization_name !== undefined) {
      const parsed = customerOrganizationSchema.safeParse(input.organization_name);
      if (!parsed.success) {
        throw new CustomerDomainError(
          "VALIDATION_ERROR",
          parsed.error.issues[0]?.message ?? "Invalid organization_name.",
          400
        );
      }
      validatedOrg = parsed.data ?? null;
    }

    let validatedCountry: string | null | undefined;
    if (input.country_code === null) {
      validatedCountry = null;
    } else if (input.country_code !== undefined) {
      const parsed = customerCountryCodeSchema.safeParse(input.country_code);
      if (!parsed.success) {
        throw new CustomerDomainError(
          "VALIDATION_ERROR",
          parsed.error.issues[0]?.message ?? "Invalid country_code.",
          400
        );
      }
      validatedCountry = parsed.data ?? null;
    }

    let validatedStatus: CustomerStatus | undefined;
    if (input.status !== undefined) {
      const parsed = customerStatusSchema.safeParse(input.status);
      if (!parsed.success) {
        throw new CustomerDomainError("VALIDATION_ERROR", "Invalid customer status.", 400);
      }
      validatedStatus = parsed.data;
    }

    return this.repository.update(
      idParsed.data,
      {
        ...(validatedName !== undefined ? { name: validatedName } : {}),
        ...(validatedOrg !== undefined ? { organization_name: validatedOrg } : {}),
        ...(validatedCountry !== undefined ? { country_code: validatedCountry } : {}),
        ...(validatedStatus !== undefined ? { status: validatedStatus } : {}),
        updated_at: this.now().toISOString(),
      },
      {
        onPersisted: this.auditService
          ? async (updated, previous) => {
              const statusChanged =
                validatedStatus !== undefined && validatedStatus !== previous.status;
              await this.auditService!.record({
                actorAdminId: principal.adminId,
                actorRole: principal.role,
                action: statusChanged
                  ? "admin.customer.status_change"
                  : "admin.customer.update",
                resourceType: "customer",
                resourceId: updated.customer_id,
                requestId: ctx!.requestId,
                outcome: "allowed",
                metadata: {
                  permission: "customers:write",
                  ...(statusChanged
                    ? { previousStatus: previous.status, newStatus: updated.status }
                    : {}),
                },
              });
            }
          : undefined,
      }
    );
  }

  public async setCustomerStatus(
    ctx: TrustedAdminContext | undefined,
    customerId: string,
    status: CustomerStatus
  ): Promise<CustomerRecord> {
    return this.updateCustomer(ctx, customerId, { status });
  }
}
