import React, { useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import {
  Activity,
  BarChart3,
  CreditCard,
  Download,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  Menu,
  MonitorSmartphone,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Settings,
  Shield,
  Tag,
  UserCog,
  Users,
  X,
} from "lucide-react";
import { ADMIN_NAV_ITEMS, type NavItemConfig } from "../navigation/navConfig";
import { useAuth } from "../../app/providers/AuthProvider";
import { Avatar, Badge, EnvironmentBadge, IconButton } from "../ui/primitives";

const NAV_ICONS: Record<string, React.ReactNode> = {
  "/": <LayoutDashboard className="h-4 w-4 shrink-0" />,
  "/customers": <Users className="h-4 w-4 shrink-0" />,
  "/personal-licenses": <KeyRound className="h-4 w-4 shrink-0" />,
  "/licenses": <Shield className="h-4 w-4 shrink-0" />,
  "/activations": <MonitorSmartphone className="h-4 w-4 shrink-0" />,
  "/activity": <Download className="h-4 w-4 shrink-0" />,
  "/releases": <Tag className="h-4 w-4 shrink-0" />,
  "/subscriptions": <CreditCard className="h-4 w-4 shrink-0" />,
  "/reports": <BarChart3 className="h-4 w-4 shrink-0" />,
  "/admins": <UserCog className="h-4 w-4 shrink-0" />,
  "/audit-logs": <ScrollText className="h-4 w-4 shrink-0" />,
  "/health": <HeartPulse className="h-4 w-4 shrink-0" />,
  "/settings": <Settings className="h-4 w-4 shrink-0" />,
};

const GROUPS: NavItemConfig["group"][] = [
  "Operations",
  "Licensing",
  "Telemetry & Commercial",
  "Administration",
];

export function AdminShell() {
  const { pathname } = useLocation();
  const auth = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const envLabel =
    (import.meta.env.VITE_ADMIN_ENV_LABEL as string | undefined) || "Local Development";

  const renderNav = (onSelect?: () => void) => (
    <nav aria-label="Admin Navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
      {GROUPS.map((group) => {
        const items = ADMIN_NAV_ITEMS.filter((item) => item.group === group);
        return (
          <div key={group} className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                {group}
              </div>
            )}
            {items.map((item) => {
              const active = pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={onSelect}
                  title={collapsed ? item.label : undefined}
                  className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {NAV_ICONS[item.to] ?? <Activity className="h-4 w-4 shrink-0" />}
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {!collapsed && item.stageBadge && item.stageBadge !== "Live" && (
                    <span className="rounded bg-muted/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {item.stageBadge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden md:flex flex-col border-r border-border bg-card transition-all duration-200 ${
          collapsed ? "w-16" : "w-64"
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-border px-3">
          {!collapsed && (
            <Link to="/" className="flex items-center gap-2.5 font-bold text-sm tracking-tight">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-accent">
                <Shield className="h-4 w-4" />
              </span>
              <span>Prompty Admin</span>
            </Link>
          )}
          <IconButton
            label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => setCollapsed((c) => !c)}
            className="h-8 w-8"
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </IconButton>
        </div>
        {renderNav()}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 flex w-72 flex-col border-r border-border bg-card">
            <div className="flex h-14 items-center justify-between border-b border-border px-4">
              <span className="font-bold text-sm">Prompty Admin</span>
              <IconButton label="Close menu" onClick={() => setMobileOpen(false)}>
                <X className="h-4 w-4" />
              </IconButton>
            </div>
            {renderNav(() => setMobileOpen(false))}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex flex-1 flex-col min-w-0">
        <header className="flex h-14 items-center justify-between gap-3 border-b border-border bg-card/60 px-4 sm:px-6 backdrop-blur-sm">
          <div className="flex items-center gap-3">
            <IconButton
              label="Open navigation menu"
              onClick={() => setMobileOpen(true)}
              className="md:hidden"
            >
              <Menu className="h-4 w-4" />
            </IconButton>
            <EnvironmentBadge label={envLabel} />
          </div>

          <div className="flex items-center gap-3">
            <Link to="/login">
              <Badge variant={auth.status === "authenticated" ? "success" : "warning"}>
                {auth.status === "authenticated"
                  ? `${auth.principal?.role}`
                  : "Auth Not Configured"}
              </Badge>
            </Link>
            <Avatar initials={auth.principal?.email?.slice(0, 2) ?? "AD"} />
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-5 sm:p-8">
          <div className="mx-auto max-w-6xl">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
