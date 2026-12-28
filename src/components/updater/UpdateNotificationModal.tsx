import React from "react";
import { Sparkles, ArrowRight, X, RefreshCw, CheckCircle2, CheckCircle, AlertCircle } from "lucide-react";
import { AutoUpdaterState } from "@/hooks/useAutoUpdater";

interface UpdateNotificationModalProps {
  updater: AutoUpdaterState;
}

export const UpdateNotificationModal: React.FC<UpdateNotificationModalProps> = ({ updater }) => {
  if (!updater.isModalOpen) {
    return null;
  }

  const isInstalling = updater.status === "installing";
  const isChecking = updater.status === "checking" || updater.isManualChecking;
  const isDownloading = updater.status === "downloading";
  const isUpToDate = updater.status === "up-to-date" && !updater.availableVersion;
  const isDownloaded = updater.status === "downloaded" && !!updater.availableVersion;
  const isError =
    updater.status === "check-failed" ||
    updater.status === "download-failed" ||
    updater.status === "error";
  const versionDisplay = updater.currentVersion ? `v${updater.currentVersion}` : "Unknown";

  return (
    <div
      className="fixed bottom-6 right-6 z-50 max-w-md w-full p-5 rounded-2xl bg-card/95 backdrop-blur-xl border border-primary/30 shadow-2xl shadow-primary/10 text-foreground animate-in slide-in-from-bottom-5 duration-300 select-none"
      role="dialog"
      aria-labelledby="update-modal-title"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary flex-shrink-0">
            {isChecking || isDownloading || isInstalling ? (
              <RefreshCw className="h-5 w-5 animate-spin" />
            ) : isError ? (
              <AlertCircle className="h-5 w-5 text-amber-500" />
            ) : isUpToDate ? (
              <CheckCircle className="h-5 w-5 text-emerald-500" />
            ) : (
              <Sparkles className="h-5 w-5" />
            )}
          </div>
          <div>
            <h3 id="update-modal-title" className="text-sm font-bold tracking-tight text-foreground">
              {isChecking
                ? "Checking for Updates..."
                : isDownloading
                ? `Downloading Update (${updater.downloadProgress}%)...`
                : isInstalling
                ? "Installing Update & Restarting..."
                : isError
                ? updater.status === "download-failed"
                  ? "Update Download Failed"
                  : "Update Check Failed"
                : isUpToDate
                ? "You're Up to Date"
                : isDownloaded
                ? "Update Ready to Install"
                : "Software Updater"}
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {updater.manualMessage ||
                (isChecking
                  ? "Contacting GitHub Releases repository..."
                  : isDownloading
                  ? `Downloading v${updater.availableVersion} in the background.`
                  : isError
                  ? updater.error || "Unable to complete update operation."
                  : isUpToDate
                  ? updater.currentVersion
                    ? `AI Prompt Library v${updater.currentVersion} is the latest version.`
                    : "AI Prompt Library is the latest version."
                  : isDownloaded
                  ? `AI Prompt Library v${updater.availableVersion} is downloaded and verified.`
                  : `Currently installed version: ${versionDisplay}`)}
            </p>
          </div>
        </div>

        <button
          onClick={updater.dismissModal}
          disabled={isInstalling}
          className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors disabled:opacity-50 cursor-pointer"
          title="Close"
          aria-label="Close notification"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Version Comparison Card (when update is available or downloaded) */}
      {updater.availableVersion && (
        <div className="mt-4 p-3 rounded-xl bg-muted/40 border border-border/60 flex items-center justify-between text-xs">
          <div className="flex flex-col">
            <span className="text-[10px] text-muted-foreground uppercase font-semibold tracking-wider">Installed</span>
            <span className="font-mono font-medium text-foreground">{versionDisplay}</span>
          </div>
          <div className="flex items-center text-primary px-2">
            <ArrowRight className="h-4 w-4" />
          </div>
          <div className="flex flex-col items-end">
            <span className="text-[10px] text-primary uppercase font-semibold tracking-wider">New Ready</span>
            <span className="font-mono font-bold text-primary">v{updater.availableVersion}</span>
          </div>
        </div>
      )}

      {/* Live Download Progress Bar */}
      {isDownloading && (
        <div className="mt-3 space-y-1">
          <div className="flex justify-between text-[10px] text-muted-foreground font-medium">
            <span className="text-primary font-semibold">Downloading package...</span>
            <span className="font-mono">{updater.downloadProgress}%</span>
          </div>
          <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
            <div
              className="h-full bg-primary rounded-full transition-all duration-300"
              style={{ width: `${updater.downloadProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Download Complete Indicator */}
      {isDownloaded && (
        <div className="mt-3 space-y-1">
          <div className="flex justify-between text-[10px] text-muted-foreground font-medium">
            <span className="flex items-center gap-1 text-emerald-500 font-semibold">
              <CheckCircle2 className="h-3 w-3" /> Download Complete
            </span>
            <span>100%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
            <div className="h-full bg-emerald-500 rounded-full transition-all duration-300 w-full" />
          </div>
        </div>
      )}

      {/* Release Notes snippet if available */}
      {updater.releaseNotes && isDownloaded && (
        <div className="mt-3 max-h-24 overflow-y-auto rounded-lg bg-background/50 border border-border/40 p-2.5 text-[11px] text-muted-foreground font-mono leading-relaxed select-text">
          <div className="whitespace-pre-wrap">{updater.releaseNotes}</div>
        </div>
      )}

      {/* Action Buttons */}
      <div className="mt-4 flex items-center justify-end gap-2.5">
        {isError && (
          <>
            <button
              type="button"
              onClick={updater.dismissModal}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-border bg-background hover:bg-muted text-foreground transition-all cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => updater.checkForUpdatesManual()}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 transition-all cursor-pointer shadow-sm"
            >
              Try Again
            </button>
          </>
        )}

        {isUpToDate && (
          <button
            type="button"
            onClick={updater.dismissModal}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 transition-all cursor-pointer shadow-sm"
          >
            OK
          </button>
        )}

        {isDownloaded && (
          <>
            <button
              type="button"
              onClick={updater.dismissModal}
              disabled={isInstalling}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-border bg-background hover:bg-muted text-foreground transition-all cursor-pointer disabled:opacity-50"
              title="Install on Next Launch"
            >
              Install on Next Launch
            </button>

            <button
              type="button"
              onClick={() => updater.installNow()}
              disabled={isInstalling}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs transition-all shadow-md shadow-primary/20 cursor-pointer disabled:opacity-75"
            >
              {isInstalling ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  <span>Installing...</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Install Now</span>
                </>
              )}
            </button>
          </>
        )}
      </div>
    </div>
  );
};


