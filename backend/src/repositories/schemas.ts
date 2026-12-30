import { z } from "zod";

/**
 * Firestore Native Mode Document Schemas (Stage 1)
 *
 * Active Stage 1 collections (interfaces & validation contracts only — no live GCP writes):
 *   - adminUsers
 *   - customers
 *   - licenses
 *   - activations
 *   - auditEvents
 *
 * Documented future collections (NOT implemented in Stage 1):
 *   - downloads      (Stage 4: installer download request tracking)
 *   - appEvents      (Stage 4: privacy-safe first-launch, version, and updater telemetry)
 *   - subscriptions  (Stage 5: gateway-agnostic subscription records)
 *   - orders         (Stage 5: gateway-agnostic order references)
 */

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

export const customerSchema = z.object({
  customer_id: z.string().min(1),
  email: z.string().email(),
  name: z.string().min(1).max(160),
  status: z.enum(["active", "suspended"]),
  country_code: z.string().length(2).optional(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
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
export type LicenseDocument = z.infer<typeof licenseRecordSchema>;
export type ActivationDocument = z.infer<typeof activationRecordSchema>;
export type AuditEventDocument = z.infer<typeof auditEventSchema>;
