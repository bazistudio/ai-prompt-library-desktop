import http, { type IncomingMessage, type ServerResponse } from "node:http";
import crypto from "node:crypto";
import type { BackendConfig } from "../config/env.ts";
import { StructuredLogger } from "../logging/logger.ts";
import type { IdentityVerifier } from "../auth/types.ts";
import { authorizeAdminRequest, type AdminPermission } from "../auth/rbac.ts";
import {
  CustomerDomainError,
  type AdminUserRepository,
} from "../repositories/interfaces.ts";
import { AuditPersistenceError, AuditService } from "../audit/auditLogger.ts";
import type { CustomerService } from "../services/customerService.ts";
import type { OverviewService } from "../services/overviewService.ts";
import { HttpRequestError } from "./bodyParser.ts";

export interface BackendDependencies {
  config: BackendConfig;
  logger: StructuredLogger;
  identityVerifier: IdentityVerifier;
  adminRepository: AdminUserRepository;
  auditService: AuditService;
  customerService?: CustomerService;
  overviewService?: OverviewService;
  now?: () => number;
}

export interface MappedHttpError {
  statusCode: number;
  code: string;
  message: string;
  closeConnection: boolean;
  logLevel: "warn" | "error";
  logLabel: string;
}

/**
 * Maps known HTTP request, customer domain, and audit persistence errors into
 * safe, stable client-facing HTTP error responses without leaking stack traces
 * or internal storage details.
 */
export function mapBackendError(err: unknown): MappedHttpError {
  if (err instanceof HttpRequestError) {
    return {
      statusCode: err.statusCode,
      code: err.code,
      message: err.message,
      closeConnection: err.statusCode === 413,
      logLevel: "warn",
      logLabel: "HTTP request validation failed",
    };
  }

  if (err instanceof CustomerDomainError) {
    return {
      statusCode: err.statusCode,
      code: err.code,
      message: err.message,
      closeConnection: false,
      logLevel: err.statusCode >= 500 ? "error" : "warn",
      logLabel: "Customer domain operation rejected",
    };
  }

  if (err instanceof AuditPersistenceError) {
    return {
      statusCode: 500,
      code: "AUDIT_PERSISTENCE_FAILED",
      message: "Operation aborted because audit logging failed.",
      closeConnection: false,
      logLevel: "error",
      logLabel: "Mandatory audit persistence failed",
    };
  }

  return {
    statusCode: 500,
    code: "INTERNAL_ERROR",
    message: "An internal server error occurred.",
    closeConnection: false,
    logLevel: "error",
    logLabel: "Unhandled backend request error",
  };
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

/**
 * Deterministic in-memory fixed-window rate limiter with request-path pruning.
 * Because all buckets share the same `windowMs` and `Map` preserves insertion order,
 * expired buckets are strictly at the head of the map and are pruned in O(expired)
 * time on each check without timers or secondary collections.
 */
export class InMemoryRateLimiter {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly now: () => number;

  constructor(windowMs: number, maxRequests: number, now: () => number = () => Date.now()) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.now = now;
  }

  public get size(): number {
    return this.buckets.size;
  }

  public pruneExpired(currentTime: number = this.now()): number {
    let removed = 0;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= currentTime) {
        this.buckets.delete(key);
        removed += 1;
      } else {
        break;
      }
    }
    return removed;
  }

  public check(clientKey: string): boolean {
    const currentTime = this.now();
    this.pruneExpired(currentTime);

    const existing = this.buckets.get(clientKey);
    if (!existing) {
      this.buckets.set(clientKey, {
        count: 1,
        resetAt: currentTime + this.windowMs,
      });
      return true;
    }

    if (existing.count >= this.maxRequests) {
      return false;
    }

    existing.count += 1;
    return true;
  }
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
  requestId: string
): void {
  const payload = JSON.stringify({ ...body, requestId });
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(payload);
}

function applySecurityHeaders(res: ServerResponse, requestId: string, correlationId: string): void {
  res.setHeader("X-Request-Id", requestId);
  res.setHeader("X-Correlation-Id", correlationId);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
}

function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  allowedOrigins: string[]
): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Request-Id, X-Correlation-Id");
    return true;
  }
  return false;
}

export function createBackendServer(deps: BackendDependencies): http.Server {
  const rateLimiter = new InMemoryRateLimiter(
    deps.config.RATE_LIMIT_WINDOW_MS,
    deps.config.RATE_LIMIT_MAX_REQUESTS,
    deps.now
  );

  const requireAdmin = async (
    req: IncomingMessage,
    res: ServerResponse,
    requestId: string,
    action: string,
    resourceType: string,
    resourceId: string,
    requiredPermission?: AdminPermission
  ) => {
    const auth = await authorizeAdminRequest({
      authorizationHeader: req.headers.authorization,
      identityVerifier: deps.identityVerifier,
      adminRepository: deps.adminRepository,
      requiredPermission,
    });

    if (!auth.allowed) {
      if (auth.principal && requiredPermission) {
        try {
          await deps.auditService.record({
            actorAdminId: auth.principal.adminId,
            actorRole: auth.principal.role,
            action,
            resourceType,
            resourceId,
            requestId,
            outcome: "denied",
            reason: auth.code,
            metadata: {
              permission: requiredPermission,
              method: req.method,
              path: req.url,
              statusCode: auth.statusCode,
            },
          });
        } catch (auditErr) {
          deps.logger.error("Failed to record denied privileged action audit event", {
            requestId,
            context: { error: auditErr instanceof Error ? auditErr.message : String(auditErr) },
          });
        }
      }

      sendJson(
        res,
        auth.statusCode,
        { ok: false, error: { code: auth.code, message: auth.message } },
        requestId
      );
      return null;
    }

    return auth.principal;
  };

  return http.createServer(async (req, res) => {
    const requestId =
      (typeof req.headers["x-request-id"] === "string" && req.headers["x-request-id"].trim()) ||
      crypto.randomUUID();
    const correlationId =
      (typeof req.headers["x-correlation-id"] === "string" &&
        req.headers["x-correlation-id"].trim()) ||
      requestId;

    applySecurityHeaders(res, requestId, correlationId);
    const corsAllowed = applyCorsHeaders(req, res, deps.config.CORS_ALLOWED_ORIGINS);

    if (req.method === "OPTIONS") {
      res.statusCode = corsAllowed ? 204 : 403;
      res.end();
      return;
    }

    const clientIp = req.socket.remoteAddress ?? "unknown";
    if (!rateLimiter.check(clientIp)) {
      sendJson(
        res,
        429,
        { ok: false, error: { code: "RATE_LIMITED", message: "Too many requests." } },
        requestId
      );
      return;
    }

    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname;

      // Public honest health endpoint
      if (req.method === "GET" && pathname === "/v1/health") {
        sendJson(
          res,
          200,
          {
            ok: true,
            data: {
              service: "prompty-admin-backend",
              apiVersion: "v1",
              status: "ok",
              environment: deps.config.NODE_ENV,
              dependencies: {
                authProvider: deps.identityVerifier.providerName,
                firestore: deps.config.FIRESTORE_CONFIGURED ? "configured" : "not_configured",
                kms: deps.config.KMS_CONFIGURED ? "configured" : "not_configured",
              },
            },
          },
          requestId
        );
        return;
      }

      // Protected admin identity check endpoint
      if (req.method === "GET" && pathname === "/v1/admin/me") {
        const principal = await requireAdmin(
          req,
          res,
          requestId,
          "admin.identity.read",
          "adminUser",
          "self",
          "dashboard:read"
        );
        if (!principal) return;
        sendJson(res, 200, { ok: true, data: { admin: principal } }, requestId);
        return;
      }

      // Protected audit log read endpoint
      if (req.method === "GET" && pathname === "/v1/admin/audit-logs") {
        const principal = await requireAdmin(
          req,
          res,
          requestId,
          "admin.audit.read",
          "auditEvent",
          "list",
          "audit:read"
        );
        if (!principal) return;
        const limitParam = Number(url.searchParams.get("limit") ?? "50");
        const limit = Number.isFinite(limitParam) ? Math.min(Math.max(1, limitParam), 200) : 50;
        const events = await deps.auditService.listRecent(limit);
        sendJson(res, 200, { ok: true, data: { events } }, requestId);
        return;
      }

      // Protected privileged action demonstration endpoint (super_admin only + mandatory audit)
      if (req.method === "POST" && pathname === "/v1/admin/system/verify-privileged") {
        const principal = await requireAdmin(
          req,
          res,
          requestId,
          "admin.system.verify_privileged",
          "system",
          "config",
          "system:settings:write"
        );
        if (!principal) return;

        const auditEvent = await deps.auditService.record({
          actorAdminId: principal.adminId,
          actorRole: principal.role,
          action: "admin.system.verify_privileged",
          resourceType: "system",
          resourceId: "config",
          requestId,
          outcome: "allowed",
          metadata: {
            permission: "system:settings:write",
            method: req.method,
            path: pathname,
          },
        });

        sendJson(
          res,
          200,
          { ok: true, data: { verified: true, auditEventId: auditEvent.event_id } },
          requestId
        );
        return;
      }

      sendJson(
        res,
        404,
        { ok: false, error: { code: "NOT_FOUND", message: "Endpoint not found." } },
        requestId
      );
    } catch (err) {
      const mapped = mapBackendError(err);
      const logMeta = {
        requestId,
        correlationId,
        context: {
          code: mapped.code,
          statusCode: mapped.statusCode,
          error: err instanceof Error ? err.message : String(err),
        },
      };

      if (mapped.logLevel === "error") {
        deps.logger.error(mapped.logLabel, logMeta);
      } else {
        deps.logger.warn(mapped.logLabel, logMeta);
      }

      if (!res.writableEnded) {
        if (mapped.closeConnection && !res.headersSent) {
          res.setHeader("Connection", "close");
        }
        sendJson(
          res,
          mapped.statusCode,
          {
            ok: false,
            error: {
              code: mapped.code,
              message: mapped.message,
            },
          },
          requestId
        );
      }
    }
  });
}
