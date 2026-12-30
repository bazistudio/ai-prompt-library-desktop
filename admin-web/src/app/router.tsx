import { Routes, Route } from "react-router-dom";
import { AdminShell } from "../components/layout/AdminShell";
import { OverviewPage } from "../features/overview/OverviewPage";
import { SystemHealthPage } from "../features/system-health/SystemHealthPage";
import { AuditLogsPage } from "../features/audit-logs/AuditLogsPage";
import { LoginPage } from "../features/auth/LoginPage";
import { PersonalLicensesPage } from "../features/personal-licenses/PersonalLicensesPage";
import { NotFoundPage, PlannedFeaturePage } from "../components/feedback/PlannedFeaturePage";

export function AdminRouter() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />

      <Route element={<AdminShell />}>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/health" element={<SystemHealthPage />} />
        <Route path="/audit-logs" element={<AuditLogsPage />} />
        <Route path="/personal-licenses" element={<PersonalLicensesPage />} />

        <Route
          path="/customers"
          element={
            <PlannedFeaturePage
              title="Customers"
              description="Customer directory, profiles, and account management."
              stageLabel="Planned — Stage 2C"
            />
          }
        />
        <Route
          path="/licenses"
          element={
            <PlannedFeaturePage
              title="Commercial Licenses"
              description="Commercial customer license issuance, status, and revocation."
              stageLabel="Planned — Stage 2D"
            />
          }
        />
        <Route
          path="/activations"
          element={
            <PlannedFeaturePage
              title="Devices & Activations"
              description="Privacy-preserving device activation directory and single-device enforcement."
              stageLabel="Planned — Stage 2E"
            />
          }
        />
        <Route
          path="/activity"
          element={
            <PlannedFeaturePage
              title="Downloads & Activity"
              description="Separated download requests, first-launch, and activation funnel visibility."
              stageLabel="Planned — Stage 4"
            />
          }
        />
        <Route
          path="/releases"
          element={
            <PlannedFeaturePage
              title="App Versions & Releases"
              description="GitHub release catalog and Prompty desktop version adoption."
              stageLabel="Planned — Stage 4"
            />
          }
        />
        <Route
          path="/subscriptions"
          element={
            <PlannedFeaturePage
              title="Orders & Subscriptions"
              description="Commercial order and subscription records (payment gateway & pricing policy deferred)."
              isDeferred
            />
          }
        />
        <Route
          path="/reports"
          element={
            <PlannedFeaturePage
              title="Reports"
              description="Operational, licensing, and security reports with date filters and exports."
              stageLabel="Planned — Stage 6"
            />
          }
        />
        <Route
          path="/admins"
          element={
            <PlannedFeaturePage
              title="Admin Users"
              description="Administrator allowlist, RBAC role assignments, and account status."
              stageLabel="Planned — Stage 2H"
            />
          }
        />
        <Route
          path="/settings"
          element={
            <PlannedFeaturePage
              title="Settings"
              description="Administrative console and backend configuration settings."
              stageLabel="Planned — Stage 2H"
            />
          }
        />

        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
