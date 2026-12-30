import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, Server, Shield, Database, KeyRound } from "lucide-react";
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
import { ErrorState, LoadingIndicator } from "../../components/feedback/States";

export function SystemHealthPage() {
  const apiClient = useMemo(() => createDefaultApiClient(), []);
  const [loading, setLoading] = useState(true);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchBackendHealth(apiClient);
      setHealth(res.data);
      setRequestId(res.requestId);
      setCheckedAt(new Date().toLocaleTimeString());
    } catch (err) {
      setHealth(null);
      setError(
        err instanceof AdminApiError
          ? err.message
          : "Unable to query backend health endpoint."
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const mapDepStatus = (val: string) =>
    val === "configured" ? ("ok" as const) : ("not_configured" as const);

  return (
    <div className="space-y-6">
      <PageHeader
        title="System Health"
        description="Live readiness status reported directly by Stage 1 backend GET /v1/health."
        breadcrumbs={[{ label: "Overview", to: "/" }, { label: "System Health" }]}
        actions={
          <Button variant="secondary" size="sm" onClick={() => void loadHealth()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </Button>
        }
      />

      {loading && !health && <LoadingIndicator label="Checking backend readiness..." />}

      {error && (
        <ErrorState
          title="Backend Health Unavailable"
          description={`${error} (Target: ${apiClient.baseUrl}/v1/health)`}
          onRetry={() => void loadHealth()}
        />
      )}

      {health && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              label="Backend Service"
              value={health.status.toUpperCase()}
              subtitle={`${health.service} (${health.apiVersion})`}
              icon={<Server className="h-4 w-4" />}
              badge={
                <StatusIndicator
                  status={health.status === "ok" ? "ok" : "error"}
                  label={`Env: ${health.environment}`}
                />
              }
            />
            <MetricCard
              label="Authentication Provider"
              value={health.dependencies.authProvider}
              subtitle="Fail-closed until production IdP is wired"
              icon={<Shield className="h-4 w-4" />}
              badge={
                <Badge variant={health.dependencies.authProvider === "disabled" ? "warning" : "info"}>
                  {health.dependencies.authProvider === "disabled" ? "Not configured" : "Active adapter"}
                </Badge>
              }
            />
            <MetricCard
              label="Firestore Database"
              value={health.dependencies.firestore}
              subtitle="Persistent cloud storage not provisioned"
              icon={<Database className="h-4 w-4" />}
              badge={
                <StatusIndicator
                  status={mapDepStatus(health.dependencies.firestore)}
                  label={health.dependencies.firestore}
                />
              }
            />
            <MetricCard
              label="Cloud KMS Signing"
              value={health.dependencies.kms}
              subtitle="Commercial signing key service deferred"
              icon={<KeyRound className="h-4 w-4" />}
              badge={
                <StatusIndicator
                  status={mapDepStatus(health.dependencies.kms)}
                  label={health.dependencies.kms}
                />
              }
            />
          </div>

          <Card className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Endpoint: <code className="font-mono text-foreground">{apiClient.baseUrl}/v1/health</code>
            </span>
            <span>
              Request ID: <code className="font-mono text-foreground">{requestId ?? "—"}</code>
              {checkedAt ? ` · Last checked: ${checkedAt}` : ""}
            </span>
          </Card>
        </>
      )}
    </div>
  );
}
