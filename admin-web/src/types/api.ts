export type AdminRole = "super_admin" | "support" | "viewer";

export interface AdminPrincipal {
  adminId: string;
  subject: string;
  email: string;
  role: AdminRole;
  status: "active" | "disabled";
  provider: string;
}

export interface HealthData {
  service: string;
  apiVersion: string;
  status: string;
  environment: string;
  dependencies: {
    authProvider: string;
    firestore: string;
    kms: string;
  };
}

export interface AuditEventRecord {
  event_id: string;
  actor_admin_id: string;
  actor_role: AdminRole | "unknown";
  action: string;
  resource_type: string;
  resource_id: string;
  timestamp: string;
  request_id: string;
  outcome: "allowed" | "denied" | "failed";
  reason?: string;
  metadata: Record<string, unknown>;
}

export interface ApiSuccessEnvelope<T> {
  ok: true;
  data: T;
  requestId: string;
}

export interface ApiErrorEnvelope {
  ok: false;
  error: {
    code: string;
    message: string;
  };
  requestId?: string;
}

export type ApiErrorKind =
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "SERVER_ERROR"
  | "INVALID_JSON"
  | "INVALID_SCHEMA"
  | "HTTP_ERROR";

export class AdminApiError extends Error {
  public readonly kind: ApiErrorKind;
  public readonly statusCode?: number;
  public readonly code?: string;
  public readonly requestId?: string;

  constructor(params: {
    kind: ApiErrorKind;
    message: string;
    statusCode?: number;
    code?: string;
    requestId?: string;
  }) {
    super(params.message);
    this.name = "AdminApiError";
    this.kind = params.kind;
    this.statusCode = params.statusCode;
    this.code = params.code;
    this.requestId = params.requestId;
  }
}
