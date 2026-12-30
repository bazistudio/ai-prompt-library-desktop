# Prompty Admin Web Dashboard (`admin-web/`)

Standalone web-based administrative console for Prompty. Completely isolated from the Prompty Tauri desktop installer.

## Stage 2B Scope
- Prompty dark-first design system (`#0B0620` background, `#130A2D` card, `#1A016F` primary, `#C5FFE5` accent, `#30234D` border, `Inter` + `Geist Mono`).
- Collapsible desktop-first responsive shell, topbar, and grouped sidebar navigation.
- Provider-neutral, fail-closed `AuthProvider` contract (no hardcoded credentials, no localStorage bearer tokens, no mock login bypass).
- Live Stage 1 backend integrations:
  - `GET /v1/health` (System Health & Overview status)
  - `GET /v1/admin/audit-logs` (Audit Logs — requires valid backend admin authorization)
  - `GET /v1/admin/me` (Session principal verification contract when an IdP credential is supplied)
- Planned feature placeholders for upcoming stages, including the locked **Personal & Friends Licenses** policy (1 activated computer per license, custom validity, separate from commercial licensing).

## Local Commands (from repository root)
```powershell
# TypeScript check
.\node_modules\.bin\tsc.cmd --project admin-web/tsconfig.json --noEmit

# Automated tests
node --test admin-web/tests/*.test.ts

# Production build
.\node_modules\.bin\vite.cmd build --config admin-web/vite.config.ts

# Dev server (http://127.0.0.1:5174)
.\node_modules\.bin\vite.cmd --config admin-web/vite.config.ts --port 5174 --strictPort
```
