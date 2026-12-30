import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, ScrollText } from "lucide-react";
import { createDefaultApiClient } from "../../services/api-client";
import { fetchAuditLogs } from "../../services/audit-api";
import { useAuth } from "../../app/providers/AuthProvider";
import { AdminApiError, type AuditEventRecord } from "../../types/api";
import {
  Badge,
  Button,
  Card,
  DataTable,
  PageHeader,
  TableSkeleton,
  type DataTableColumn,
} from "../../components/ui/primitives";
import { EmptyState, ErrorState, PermissionDenied } from "../../components/feedback/States";

export function AuditLogsPage() {
  const apiClient = useMemo(() => createDefaultApiClient(), []);
  const auth = useAuth();

  const [loading, setLoading] = useState(true);
  const [events, setEvents] = useState<AuditEventRecord[]>([]);
  const [errorKind, setErrorKind] = useState<AdminApiError["kind"] | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setErrorKind(null);
    setErrorMessage(null);
    try {
      const token = await auth.getBearerToken();
      const res = await fetchAuditLogs(apiClient, token);
      setEvents(res.data.events);
    } catch (err) {
      setEvents([]);
      if (err instanceof AdminApiError) {
        setErrorKind(err.kind);
        setErrorMessage(err.message);
      } else {
        setErrorKind("NETWORK_ERROR");
        setErrorMessage("Unable to fetch administrative audit logs.");
      }
    } finally {
      setLoading(false);
    }
  }, [apiClient, auth]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const columns: DataTableColumn<AuditEventRecord>[] = [
    {
      key: "timestamp",
      header: "Timestamp",
      render: (row) => (
        <span className="font-mono text-xs text-muted-foreground">
          {new Date(row.timestamp).toLocaleString()}
        </span>
      ),
    },
    {
      key: "action",
      header: "Action",
      render: (row) => <span className="font-mono text-xs text-foreground">{row.action}</span>,
    },
    {
      key: "actor",
      header: "Actor",
      render: (row) => (
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-foreground">{row.actor_admin_id}</span>
          <Badge variant="neutral">{row.actor_role}</Badge>
        </div>
      ),
    },
    {
      key: "outcome",
      header: "Outcome",
      render: (row) => (
        <Badge
          variant={
            row.outcome === "allowed"
              ? "success"
              : row.outcome === "denied"
              ? "warning"
              : "danger"
          }
        >
          {row.outcome}
        </Badge>
      ),
    },
    {
      key: "request_id",
      header: "Request ID",
      render: (row) => (
        <span className="font-mono text-xs text-muted-foreground">{row.request_id}</span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit Logs"
        description="Live read from Stage 1 backend GET /v1/admin/audit-logs (in-memory store; requires authenticated admin with audit:read)."
        breadcrumbs={[{ label: "Overview", to: "/" }, { label: "Audit Logs" }]}
        actions={
          <Button variant="secondary" size="sm" onClick={() => void loadLogs()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </Button>
        }
      />

      <Card className="text-xs text-muted-foreground">
        Stage 1 backend stores audit events in memory (most recent 50 entries; no server-side filtering or pagination yet). Access is fail-closed until a production identity provider is configured.
      </Card>

      {loading && <TableSkeleton rows={5} cols={5} />}

      {!loading && (errorKind === "UNAUTHORIZED" || errorKind === "FORBIDDEN") && (
        <PermissionDenied
          title={errorKind === "UNAUTHORIZED" ? "Authentication Required" : "Permission Denied (403)"}
          description={
            errorMessage ??
            "Backend RBAC requires a verified administrator credential with audit:read permission."
          }
        />
      )}

      {!loading && errorMessage && errorKind !== "UNAUTHORIZED" && errorKind !== "FORBIDDEN" && (
        <ErrorState
          title="Unable to Load Audit Logs"
          description={errorMessage}
          onRetry={() => void loadLogs()}
        />
      )}

      {!loading && !errorMessage && events.length === 0 && (
        <EmptyState
          title="No Audit Events Recorded"
          description="The Stage 1 backend returned zero audit events in its current in-memory store."
          icon={<ScrollText className="h-5 w-5" />}
        />
      )}

      {!loading && !errorMessage && events.length > 0 && (
        <DataTable columns={columns} rows={events} rowKey={(r) => r.event_id} />
      )}
    </div>
  );
}
