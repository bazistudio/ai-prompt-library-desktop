"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Lock,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  getExtensionBridgeStatus,
  getExtensionPairingStatus,
  initializeExtensionPairing,
  registerExtensionOrigin,
  removeExtensionOrigin,
  revokeExtensionPairingToken,
  rotateExtensionPairingToken,
  startExtensionBridge,
  stopExtensionBridge,
  syncExtensionSnapshotNow,
} from "@/services/extension/extensionBridgeService";
import {
  EXTENSION_API_VERSION,
  type ExtensionBridgeStatus,
  type ExtensionPairingStatus,
  type OriginEnvironment,
} from "@/services/extension/types";

const CHROME_ORIGIN_REGEX = /^chrome-extension:\/\/[a-zA-Z0-9_-]{1,64}$/;

function sanitizeErrorMessage(err: unknown): string {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : "Operation failed.";
  // Never surface local filesystem paths or raw stack traces
  if (raw.includes(":\\") || raw.includes("/Users/") || raw.includes("C:\\")) {
    return "A local bridge configuration error occurred.";
  }
  return raw;
}

export function BrowserExtensionSettings() {
  const [bridgeStatus, setBridgeStatus] = useState<ExtensionBridgeStatus | null>(null);
  const [pairingStatus, setPairingStatus] = useState<ExtensionPairingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Ephemeral one-time token state — ONLY populated immediately after initialize/rotate,
  // NEVER persisted to localStorage/sessionStorage, cleared on dismiss or unmount.
  const [ephemeralToken, setEphemeralToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Origin registration form
  const [originInput, setOriginInput] = useState("");
  const [originEnv, setOriginEnv] = useState<OriginEnvironment>("dev");

  const refreshAll = useCallback(async () => {
    try {
      const [bStatus, pStatus] = await Promise.all([
        getExtensionBridgeStatus(),
        getExtensionPairingStatus(),
      ]);
      setBridgeStatus(bStatus);
      setPairingStatus(pStatus);
    } catch (err) {
      setFeedback({ type: "error", text: sanitizeErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    // Clear ephemeral token if user navigates away or component unmounts
    return () => {
      setEphemeralToken(null);
    };
  }, [refreshAll]);

  const handleToggleBridge = async (action: "start" | "stop") => {
    if (busyAction) return;
    setBusyAction(action);
    setFeedback(null);
    try {
      const updated =
        action === "start" ? await startExtensionBridge() : await stopExtensionBridge();
      setBridgeStatus(updated);
      if (action === "start") {
        await syncExtensionSnapshotNow();
        await refreshAll();
      }
      setFeedback({
        type: "success",
        text: action === "start" ? "Local extension bridge started." : "Local extension bridge stopped.",
      });
    } catch (err) {
      setFeedback({ type: "error", text: sanitizeErrorMessage(err) });
      await refreshAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleInitializePairing = async () => {
    if (busyAction) return;
    setBusyAction("init-pairing");
    setFeedback(null);
    setCopiedToken(false);
    try {
      const res = await initializeExtensionPairing();
      setPairingStatus(res.status);
      setEphemeralToken(res.token);
      setFeedback({
        type: "success",
        text: "Pairing initialized. Copy this one-time token now — it will not be shown again.",
      });
    } catch (err) {
      setFeedback({ type: "error", text: sanitizeErrorMessage(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRotateToken = async () => {
    if (busyAction) return;
    if (
      !confirm(
        "Rotate the pairing token? Any currently connected browser extension will immediately lose access until updated with the new token."
      )
    ) {
      return;
    }
    setBusyAction("rotate-token");
    setFeedback(null);
    setCopiedToken(false);
    try {
      const res = await rotateExtensionPairingToken();
      setPairingStatus(res.status);
      setEphemeralToken(res.token);
      setFeedback({
        type: "success",
        text: "Pairing token rotated. Copy the new one-time token now.",
      });
    } catch (err) {
      setFeedback({ type: "error", text: sanitizeErrorMessage(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRevokePairing = async () => {
    if (busyAction) return;
    if (
      !confirm(
        "Revoke the active pairing token? All connected browser extensions will immediately be disconnected."
      )
    ) {
      return;
    }
    setBusyAction("revoke-token");
    setFeedback(null);
    setEphemeralToken(null);
    try {
      const status = await revokeExtensionPairingToken();
      setPairingStatus(status);
      setFeedback({ type: "success", text: "Pairing token revoked." });
    } catch (err) {
      setFeedback({ type: "error", text: sanitizeErrorMessage(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyToken = async () => {
    if (!ephemeralToken) return;
    try {
      await navigator.clipboard.writeText(ephemeralToken);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      setFeedback({
        type: "error",
        text: "Could not copy to clipboard. Please copy the token manually.",
      });
    }
  };

  const trimmedOrigin = originInput.trim();
  const isValidOrigin = CHROME_ORIGIN_REGEX.test(trimmedOrigin);
  const isDuplicateOrigin =
    trimmedOrigin.length > 0 && (pairingStatus?.allowedOrigins ?? []).includes(trimmedOrigin);
  const canAuthorize = busyAction === null && isValidOrigin && !isDuplicateOrigin;

  const originValidationHint = (() => {
    if (!trimmedOrigin) {
      return {
        tone: "text-muted-foreground",
        text: "Enter your exact Chrome extension origin (e.g. chrome-extension://<extension-id>) to enable + Authorize.",
      };
    }
    if (!isValidOrigin) {
      return {
        tone: "text-destructive",
        text: "Invalid format. Must be chrome-extension://<extension-id> with no trailing slash, path, port, or wildcard.",
      };
    }
    if (isDuplicateOrigin) {
      return {
        tone: "text-amber-500",
        text: "This Chrome extension origin is already authorized.",
      };
    }
    return {
      tone: "text-emerald-500",
      text: `Valid Chrome extension origin — ready to authorize in ${originEnv.toUpperCase()}.`,
    };
  })();

  const handleRegisterOrigin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAuthorize) return;
    setBusyAction("register-origin");
    setFeedback(null);
    try {
      const status = await registerExtensionOrigin(trimmedOrigin, originEnv);
      setPairingStatus(status);
      setOriginInput("");
      await refreshAll();
      setFeedback({
        type: "success",
        text: `Authorized ${originEnv.toUpperCase()} extension origin and persisted configuration.`,
      });
    } catch (err) {
      setFeedback({ type: "error", text: sanitizeErrorMessage(err) });
      await refreshAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveOrigin = async (origin: string) => {
    if (busyAction) return;
    if (!confirm(`Remove authorized extension origin?\n\n${origin}`)) {
      return;
    }
    setBusyAction(`remove-${origin}`);
    setFeedback(null);
    try {
      const status = await removeExtensionOrigin(origin);
      setPairingStatus(status);
      setFeedback({ type: "success", text: "Extension origin removed." });
    } catch (err) {
      setFeedback({ type: "error", text: sanitizeErrorMessage(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const renderStateBadge = () => {
    if (pairingStatus?.originConfigError) {
      return { label: "Configuration Error", tone: "bg-destructive/15 text-destructive border-destructive/30" };
    }
    if (bridgeStatus?.isLocked) {
      return { label: "Desktop Locked", tone: "bg-amber-500/15 text-amber-500 border-amber-500/30" };
    }
    if (!bridgeStatus?.running) {
      return { label: "Bridge Stopped", tone: "bg-muted text-muted-foreground border-border" };
    }
    if (!pairingStatus?.paired) {
      return { label: "Running — Pairing Not Initialized", tone: "bg-amber-500/15 text-amber-500 border-amber-500/30" };
    }
    if ((pairingStatus.allowedOrigins?.length ?? 0) === 0) {
      return { label: "Paired — No Origin Registered", tone: "bg-amber-500/15 text-amber-500 border-amber-500/30" };
    }
    if (bridgeStatus.lastSyncedAt === null) {
      return { label: "Awaiting Initial Sync", tone: "bg-blue-500/15 text-blue-400 border-blue-500/30" };
    }
    return { label: "Running & Configured", tone: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30" };
  };

  const badge = renderStateBadge();

  if (loading) {
    return (
      <div className="p-6 text-xs text-muted-foreground">
        Loading Browser Extension settings...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <Puzzle className="h-5 w-5 text-primary" />
            <span>Browser Extension</span>
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            Connect the Prompty Chrome Browser Companion to your local desktop library over an
            authenticated localhost-only bridge.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className={`px-2.5 py-1 rounded-full text-[11px] font-medium border ${badge.tone}`}>
            {badge.label}
          </span>
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={busyAction !== null}
            aria-label="Refresh bridge status"
            className="p-1.5 rounded-md border border-border hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`px-3.5 py-2.5 rounded-lg text-xs border flex items-center justify-between gap-2 ${
            feedback.type === "error"
              ? "bg-destructive/10 text-destructive border-destructive/30"
              : "bg-emerald-500/10 text-emerald-500 border-emerald-500/30"
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss message"
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {pairingStatus?.originConfigError && (
        <div className="px-3.5 py-2.5 rounded-lg text-xs border bg-destructive/10 text-destructive border-destructive/30 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>Origin configuration error: {pairingStatus.originConfigError}</span>
        </div>
      )}

      {/* 1. Bridge Controls & Live Status */}
      <section className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Local Bridge Service</h3>
            <p className="text-xs text-muted-foreground">
              Bound strictly to <code className="font-mono">{bridgeStatus?.host ?? "127.0.0.1"}:{bridgeStatus?.port ?? 47821}</code> (API v{EXTENSION_API_VERSION})
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!bridgeStatus?.running ? (
              <button
                type="button"
                onClick={() => void handleToggleBridge("start")}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{busyAction === "start" ? "Starting..." : "Start Bridge"}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleToggleBridge("stop")}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-border bg-secondary text-foreground hover:bg-muted disabled:opacity-50 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5" />
                <span>{busyAction === "stop" ? "Stopping..." : "Stop Bridge"}</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-border/60 text-xs">
          <div>
            <div className="text-muted-foreground text-[11px]">Bridge</div>
            <div className="font-medium text-foreground mt-0.5">
              {bridgeStatus?.running ? "Running" : "Stopped"}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground text-[11px]">Lock State</div>
            <div className="font-medium text-foreground mt-0.5 flex items-center gap-1">
              {bridgeStatus?.isLocked && <Lock className="h-3 w-3 text-amber-500" />}
              <span>{bridgeStatus?.isLocked ? "Locked" : "Unlocked"}</span>
            </div>
          </div>
          <div>
            <div className="text-muted-foreground text-[11px]">Snapshot</div>
            <div className="font-medium text-foreground mt-0.5">
              {bridgeStatus?.lastSyncedAt
                ? `v${bridgeStatus.snapshotVersion} (${bridgeStatus.promptCount} prompts)`
                : "Not synced"}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground text-[11px]">Last Synced</div>
            <div className="font-medium text-foreground mt-0.5">
              {bridgeStatus?.lastSyncedAt
                ? new Date(bridgeStatus.lastSyncedAt).toLocaleTimeString()
                : "—"}
            </div>
          </div>
        </div>
      </section>

      {/* 2. Pairing Token Management */}
      <section className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
              <KeyRound className="h-4 w-4 text-primary" />
              <span>Pairing Token</span>
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Stored securely in Windows Credential Manager. Tokens are shown only once upon
              initialization or rotation.
            </p>
          </div>
          <span className="text-xs font-medium text-muted-foreground">
            {pairingStatus?.paired ? "Initialized" : "Not Initialized"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!pairingStatus?.paired ? (
            <button
              type="button"
              onClick={() => void handleInitializePairing()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{busyAction === "init-pairing" ? "Initializing..." : "Initialize Pairing"}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleRotateToken()}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-border bg-secondary text-foreground hover:bg-muted disabled:opacity-50 cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>{busyAction === "rotate-token" ? "Rotating..." : "Rotate Token"}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRevokePairing()}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-destructive/40 text-destructive hover:bg-destructive/10 disabled:opacity-50 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{busyAction === "revoke-token" ? "Revoking..." : "Revoke Pairing"}</span>
              </button>
            </>
          )}
        </div>

        {ephemeralToken && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-amber-500">
                One-Time Pairing Token (Copy Now)
              </span>
              <button
                type="button"
                onClick={() => setEphemeralToken(null)}
                className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
              >
                Dismiss
              </button>
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 text-xs font-mono bg-background/80 border border-border rounded px-2.5 py-1.5 break-all select-all">
                {ephemeralToken}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyToken()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium bg-primary text-primary-foreground hover:opacity-90 shrink-0 cursor-pointer"
              >
                {copiedToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedToken ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 3. Allowed Chrome Extension Origins */}
      <section className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            Authorized Chrome Extension Origins
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Register exact Chrome extension IDs (format:{" "}
            <code className="font-mono">chrome-extension://&lt;extension-id&gt;</code>).
          </p>
        </div>

        <form onSubmit={handleRegisterOrigin} className="space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={originInput}
              onChange={(e) => setOriginInput(e.target.value)}
              placeholder="chrome-extension://<extension-id>"
              aria-label="Chrome extension origin"
              className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-mono text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <select
              value={originEnv}
              onChange={(e) => setOriginEnv(e.target.value as OriginEnvironment)}
              aria-label="Extension environment"
              className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
            >
              <option value="dev">Dev</option>
              <option value="prod">Prod</option>
            </select>
            <button
              type="submit"
              disabled={!canAuthorize}
              title={originValidationHint.text}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{busyAction === "register-origin" ? "Authorizing..." : "Authorize"}</span>
            </button>
          </div>
          <p className={`text-[11px] ${originValidationHint.tone}`}>{originValidationHint.text}</p>
        </form>

        <div className="space-y-3 pt-2 border-t border-border/60">
          {(["dev", "prod"] as const).map((env) => {
            const list =
              env === "dev" ? pairingStatus?.devOrigins ?? [] : pairingStatus?.prodOrigins ?? [];
            return (
              <div key={env} className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {env === "dev" ? "Development Origins" : "Production Origins"} ({list.length})
                </div>
                {list.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">None registered.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {list.map((origin) => (
                      <li
                        key={origin}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/50 px-3 py-1.5 text-xs"
                      >
                        <code className="font-mono text-foreground break-all">{origin}</code>
                        <button
                          type="button"
                          onClick={() => void handleRemoveOrigin(origin)}
                          disabled={busyAction !== null}
                          aria-label={`Remove ${origin}`}
                          className="text-destructive hover:underline text-[11px] shrink-0 disabled:opacity-50 cursor-pointer"
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
