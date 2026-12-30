import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Download,
  KeyRound,
  MonitorSmartphone,
  RefreshCw,
  Server,
  Shield,
  Users,
} from "lucide-react";
import { createDefaultApiClient } from "../../services/api-client";
import { fetchBackendHealth } from "../../services/health-api";
import { AdminApiError, type HealthData } from "../../types/api";
import {
  Badge,
  Button,
  Card,
  MetricCard,
  PageHeader,
  StatusIndicator,
} from "../../components/ui/primitives";

export function OverviewPage() {
  const apiClient = useMemo(() => createDefaultApiClient(), []);
  const [healthLoading, setHealthLoading] = useState(true);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setHealthLoading(true);
    setHealthError(null);
    try {
      const res = await fetchBackendHealth(apiClient);
      setHealth(res.data);
    } catch (err) {
      setHealth(null);
      setHealthError(
        err instanceof AdminApiError ? err.message : "Backend health endpoint unreachable."
      );
    } finally {
      setHealthLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Admin Overview"
        description="Operational shell connected to Stage 1 backend health. Unavailable capabilities are honestly marked as not implemented."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadHealth()}
            disabled={healthLoading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${healthLoading ? "animate-spin" : ""}`} />
            <span>Refresh Status</span>
          </Button>
        }
      />

      {/* Live Stage 1 Backend Readiness Summary */}
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-semibold text-foreground">Stage 1 Backend Readiness</h2>
            <Badge variant="accent">Live</Badge>
          </div>
          <Link to="/health" className="text-xs font-medium text-accent hover:underline">
            View System Health →
          </Link>
        </div>

        {healthLoading && !health && (
          <StatusIndicator status="loading" label="Querying GET /v1/health..." />
        )}

        {healthError && (
          <StatusIndicator status="error" label={`Unavailable: ${healthError}`} />
        )}

        {health && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs">
            <div className="rounded-lg border border-border bg-background/50 p-3 space-y-1">
              <div className="text-muted-foreground">API Service</div>
              <StatusIndicator
                status={health.status === "ok" ? "ok" : "error"}
                label={`${health.status} (${health.apiVersion})`}
              />
            </div>
            <div className="rounded-lg border border-border bg-background/50 p-3 space-y-1">
              <div className="text-muted-foreground">Auth Adapter</div>
              <StatusIndicator
                status={health.dependencies.authProvider === "disabled" ? "not_configured" : "ok"}
                label={health.dependencies.authProvider}
              />
            </div>
            <div className="rounded-lg border border-border bg-background/50 p-3 space-y-1">
              <div className="text-muted-foreground">Firestore</div>
              <StatusIndicator
                status={health.dependencies.firestore === "configured" ? "ok" : "not_configured"}
                label={health.dependencies.firestore}
              />
            </div>
            <div className="rounded-lg border border-border bg-background/50 p-3 space-y-1">
              <div className="text-muted-foreground">Cloud KMS</div>
              <StatusIndicator
                status={health.dependencies.kms === "configured" ? "ok" : "not_configured"}
                label={health.dependencies.kms}
              />
            </div>
          </div>
        )}
      </Card>

      {/* Honest Planned Capability Metric Cards (No Fake Zeroes) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="Registered Customers"
          value="Not available yet"
          subtitle="Requires Stage 2C customer backend endpoints"
          icon={<Users className="h-4 w-4" />}
          badge={<Badge variant="neutral">Planned</Badge>}
        />
        <MetricCard
          label="Issued Licenses"
          value="Not available yet"
          subtitle="Separate Personal/Friends & Commercial channels"
          icon={<KeyRound className="h-4 w-4" />}
          badge={<Badge variant="neutral">Planned</Badge>}
        />
        <MetricCard
          label="Active Devices"
          value="Not available yet"
          subtitle="Requires Stage 2E activation endpoints"
          icon={<MonitorSmartphone className="h-4 w-4" />}
          badge={<Badge variant="neutral">Planned</Badge>}
        />
        <MetricCard
          label="Downloads & Telemetry"
          value="Not available yet"
          subtitle="Backend capability not implemented"
          icon={<Download className="h-4 w-4" />}
          badge={<Badge variant="neutral">Planned</Badge>}
        />
      </div>

      {/* Audit Logs Callout */}
      <Card className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Shield className="h-5 w-5 text-accent shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">Administrative Audit Activity</h3>
            <p className="text-xs text-muted-foreground">
              Live audit log inspection is wired to Stage 1 <code className="font-mono">GET /v1/admin/audit-logs</code> (in-memory store, fail-closed until production IdP is configured).
            </p>
          </div>
        </div>
        <Link to="/audit-logs" className="shrink-0">
          <Button variant="secondary" size="sm">
            Open Audit Logs
          </Button>
        </Link>
      </Card>
    </div>
  );
}
