export interface NavItemConfig {
  label: string;
  to: string;
  group: "Operations" | "Licensing" | "Telemetry & Commercial" | "Administration";
  stageBadge?: "Live" | "Planned" | "Deferred";
}

export const ADMIN_NAV_ITEMS: readonly NavItemConfig[] = [
  { label: "Overview", to: "/", group: "Operations", stageBadge: "Live" },
  { label: "Customers", to: "/customers", group: "Operations", stageBadge: "Planned" },

  { label: "Personal & Friends Licenses", to: "/personal-licenses", group: "Licensing", stageBadge: "Planned" },
  { label: "Commercial Licenses", to: "/licenses", group: "Licensing", stageBadge: "Planned" },
  { label: "Devices & Activations", to: "/activations", group: "Licensing", stageBadge: "Planned" },

  { label: "Downloads & Activity", to: "/activity", group: "Telemetry & Commercial", stageBadge: "Planned" },
  { label: "App Versions & Releases", to: "/releases", group: "Telemetry & Commercial", stageBadge: "Planned" },
  { label: "Orders & Subscriptions", to: "/subscriptions", group: "Telemetry & Commercial", stageBadge: "Deferred" },
  { label: "Reports", to: "/reports", group: "Telemetry & Commercial", stageBadge: "Planned" },

  { label: "Admin Users", to: "/admins", group: "Administration", stageBadge: "Planned" },
  { label: "Audit Logs", to: "/audit-logs", group: "Administration", stageBadge: "Live" },
  { label: "System Health", to: "/health", group: "Administration", stageBadge: "Live" },
  { label: "Settings", to: "/settings", group: "Administration", stageBadge: "Planned" },
];
