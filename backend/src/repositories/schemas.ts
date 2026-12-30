import { z } from "zod";

/**
 * Firestore Native Mode Document Schemas (Stage 1 + Stage 2C-1 Customer Refinements)
 *
 * Active contracts (no live GCP writes):
 *   - adminUsers
 *   - customers
 *   - licenses
 *   - activations
 *   - auditEvents
 *
 * Documented future collections (NOT implemented):
 *   - downloads      (Stage 4)
 *   - appEvents      (Stage 4)
 *   - subscriptions  (Stage 5)
 *   - orders         (Stage 5)
 */

const CUSTOMER_ID_RE = /^cus_[A-Za-z0-9_-]{6,64}$/;
const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
const UTC_ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * Single canonical email normalization function shared across schema, repository, and service layers.
 * Trims surrounding whitespace and lowercases deterministically.
 */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export const utcIsoTimestampSchema = z
  .string()
  .regex(UTC_ISO_DATETIME_RE, "Timestamp must be a valid UTC ISO-8601 string ending in 'Z'.")
  .refine((val) => !Number.isNaN(Date.parse(val)), "Timestamp is not a valid calendar date.");

export const customerStatusSchema = z.enum(["active", "suspended"]);
export const customerProvenanceSchema = z.enum([
  "manual_admin",
  "commercial_order",
  "self_registration",
]);

export const customerIdSchema = z
  .string()
  .regex(CUSTOMER_ID_RE, "customer_id must match pattern cus_<6-64 url-safe chars>.");

export const customerEmailSchema = z
  .string()
  .trim()
  .email("A valid email address is required.")
  .max(254, "Email address exceeds maximum length.");

export const customerNameSchema = z
  .string()
  .trim()
  .min(1, "Customer name cannot be empty.")
  .max(160, "Customer name exceeds 160 characters.");

export const customerOrganizationSchema = z
  .string()
  .trim()
  .max(160, "Organization name exceeds 160 characters.")
  .transform((v) => (v.length === 0 ? undefined : v))
  .optional();

export const customerCountryCodeSchema = z
  .string()
  .trim()
  .regex(COUNTRY_CODE_RE, "country_code must be a 2-letter uppercase ISO code.")
  .optional();

export const adminUserSchema = z.object({
  admin_id: z.string().min(1),
  subject: z.string().min(1),
  email: z.string().email(),
  display_name: z.string().min(1).max(120).optional(),
  role: z.enum(["super_admin", "support", "viewer"]),
  status: z.enum(["active", "disabled"]),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
  last_login_at: z.string().datetime().nullable().optional(),
});

export const customerSchema = z
  .object({
    customer_id: customerIdSchema,
    email: customerEmailSchema,
    email_normalized: customerEmailSchema,
    name: customerNameSchema,
    organization_name: z.string().trim().min(1).max(160).optional(),
    country_code: customerCountryCodeSchema,
    status: customerStatusSchema,
    provenance: customerProvenanceSchema,
    created_at: utcIsoTimestampSchema,
    updated_at: utcIsoTimestampSchema,
  })
  .superRefine((doc, ctx) => {
    if (doc.email_normalized !== normalizeEmail(doc.email)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["email_normalized"],
        message: "email_normalized must equal normalizeEmail(email).",
      });
    }
  });

export const customerListQuerySchema = z.object({
  limit: z.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(100).optional(),
  status: customerStatusSchema.optional(),
  cursor: z.string().min(1).max(512).optional(),
  includeTotal: z.boolean().default(false),
});

export const licenseRecordSchema = z.object({
  license_id: z.string().min(1),
  customer_id: z.string().min(1),
  product_id: z.string().min(1),
  license_type: z.enum(["commercial"]),
  edition: z.string().min(1),
  status: z.enum(["active", "revoked", "expired"]),
  key_id: z.string().min(1),
  issued_at: z.string().datetime(),
  expires_at: z.string().datetime().nullable(),
  revoked_at: z.string().datetime().nullable().optional(),
  revocation_reason: z.string().max(500).nullable().optional(),
  features: z.array(z.string().min(1)),
});

export const activationRecordSchema = z.object({
  activation_id: z.string().min(1),
  license_id: z.string().min(1),
  customer_id: z.string().min(1),
  device_hash: z.string().min(16),
  status: z.enum(["active", "deactivated", "replaced"]),
  activated_at: z.string().datetime(),
  last_verified_at: z.string().datetime().nullable(),
  deactivated_at: z.string().datetime().nullable().optional(),
});

export const auditEventSchema = z.object({
  event_id: z.string().min(1),
  actor_admin_id: z.string().min(1),
  actor_role: z.enum(["super_admin", "support", "viewer", "unknown"]),
  action: z.string().min(1),
  resource_type: z.string().min(1),
  resource_id: z.string().min(1),
  timestamp: z.string().datetime(),
  request_id: z.string().min(1),
  outcome: z.enum(["allowed", "denied", "failed"]),
  reason: z.string().max(500).optional(),
  metadata: z.record(z.string(), z.unknown()),
});

export type AdminUserDocument = z.infer<typeof adminUserSchema>;
export type CustomerDocument = z.infer<typeof customerSchema>;
export type CustomerStatus = z.infer<typeof customerStatusSchema>;
export type CustomerProvenance = z.infer<typeof customerProvenanceSchema>;
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;
export type LicenseDocument = z.infer<typeof licenseRecordSchema>;
export type ActivationDocument = z.infer<typeof activationRecordSchema>;
export type AuditEventDocument = z.infer<typeof auditEventSchema>;
