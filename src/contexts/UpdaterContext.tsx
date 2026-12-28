import React, {
  createContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
} from "react";
import { updaterService } from "@/services/updaterService";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "download-failed"
  | "check-failed"
  | "installing"
  | "error";

export interface AutoUpdaterState {
  status: UpdaterStatus;
  isTauri: boolean;
  currentVersion: string | null;
  availableVersion: string | null;
  releaseNotes: string | null;
  downloadProgress: number; // 0 to 100
  isModalOpen: boolean;
  error: string | null;
  manualMessage: string | null;
  isManualChecking: boolean;
  dismissModal: () => void;
  installNow: () => Promise<void>;
  checkForUpdatesManual: () => Promise<void>;
}

export const UpdaterContext = createContext<AutoUpdaterState | undefined>(undefined);

interface UpdaterProviderProps {
  children: React.ReactNode;
}

export function UpdaterProvider({ children }: UpdaterProviderProps) {
  const [status, setStatus] = useState<UpdaterStatus>("idle");
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [releaseNotes, setReleaseNotes] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number>(0);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [manualMessage, setManualMessage] = useState<string | null>(null);
  const [isManualChecking, setIsManualChecking] = useState<boolean>(false);

  const hasStartupCheckedRef = useRef(false);
  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const currentVersionRef = useRef<string | null>(currentVersion);

  useEffect(() => {
    currentVersionRef.current = currentVersion;
  }, [currentVersion]);

  const isTauri = useMemo(() => updaterService.isTauriRuntime(), []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Initialize version on mount from Tauri runtime (no fabricated fallback)
  useEffect(() => {
    if (!isTauri) return;
    let isMounted = true;

    updaterService.getCurrentAppVersion().then((ver) => {
      if (isMounted && ver) {
        setCurrentVersion(ver);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [isTauri]);

  const executeUpdateCheck = useCallback(async (isManual: boolean = false) => {
    if (!isTauri) {
      if (isManual && isMountedRef.current) {
        setIsModalOpen(true);
        setStatus("check-failed");
        setError("Updates are only available in the installed desktop application.");
        setManualMessage("Updates are only available in the installed desktop application.");
      }
      return;
    }

    const requestId = ++requestSeqRef.current;

    if (isMountedRef.current) {
      if (isManual) {
        setIsModalOpen(true);
        setIsManualChecking(true);
        setManualMessage("Checking for updates from GitHub Releases...");
      }
      setError(null);
      setStatus("checking");
    }

    try {
      const result = await updaterService.checkForUpdate();

      if (!isMountedRef.current || requestSeqRef.current !== requestId) {
        return;
      }

      if (result.outcome === "STALE") {
        return;
      }

      if (result.outcome === "CHECK_FAILED") {
        setStatus("check-failed");
        setError(result.message);
        setIsManualChecking(false);
        if (isManual) {
          setManualMessage(result.message);
        }
        return;
      }

      if (result.currentVersion) {
        setCurrentVersion(result.currentVersion);
      }

      if (result.outcome === "UP_TO_DATE") {
        const versionLabel = result.currentVersion ?? currentVersionRef.current;
        setStatus("up-to-date");
        setError(null);
        setIsManualChecking(false);
        if (isManual) {
          setManualMessage(
            versionLabel
              ? `Your application is already up to date (v${versionLabel}).`
              : "Your application is already up to date."
          );
        }
        return;
      }

      // UPDATE_AVAILABLE
      const nextVersion = result.version;
      setStatus("available");
      setAvailableVersion(nextVersion);
      setReleaseNotes(result.body ?? null);
      if (isManual) {
        setManualMessage(`New update available: v${nextVersion}. Starting background download...`);
      }

      // Begin background download with percentage progress
      setStatus("downloading");
      setDownloadProgress(10); // Start at 10%
      const downloadResult = await updaterService.downloadUpdate((downloaded, total) => {
        if (!isMountedRef.current || requestSeqRef.current !== requestId) {
          return;
        }
        if (total && total > 0) {
          const rawPct = Math.round((downloaded / total) * 100);
          const pct = Math.max(10, Math.min(100, rawPct));
          setDownloadProgress(pct);
        }
      });

      if (!isMountedRef.current || requestSeqRef.current !== requestId) {
        return;
      }

      setIsManualChecking(false);

      if (downloadResult.outcome === "DOWNLOADED") {
        setStatus("downloaded");
        setDownloadProgress(100);
        setError(null);
        setIsModalOpen(true);
        setManualMessage(`Update v${nextVersion} downloaded. Installing and restarting...`);

        // Automatically install and relaunch once download & signature verification succeed
        try {
          setStatus("installing");
          await updaterService.installAndRelaunch();
        } catch (installErr) {
          if (!isMountedRef.current || requestSeqRef.current !== requestId) {
            return;
          }
          const installMsg =
            installErr instanceof Error ? installErr.message : "Failed to install update";
          setStatus("error");
          setError(installMsg);
          setManualMessage(`Auto-install failed: ${installMsg}`);
        }
      } else {
        setStatus("download-failed");
        setError(downloadResult.message);
        if (isManual) {
          setManualMessage(`Download failed: ${downloadResult.message}`);
        }
      }
    } catch (err) {
      if (!isMountedRef.current || requestSeqRef.current !== requestId) {
        return;
      }
      setIsManualChecking(false);
      setStatus("check-failed");
      const msg = err instanceof Error ? err.message : "Update check failed";
      setError(msg);
      if (isManual) {
        setManualMessage(`Error checking for updates: ${msg}`);
      }
    }
  }, [isTauri]);

  // Startup silent update check (runs once 2.5s after startup; StrictMode-safe)
  useEffect(() => {
    if (!isTauri || hasStartupCheckedRef.current) return;

    const timer = setTimeout(() => {
      if (hasStartupCheckedRef.current) return;
      hasStartupCheckedRef.current = true;
      executeUpdateCheck(false);
    }, 2500);

    return () => clearTimeout(timer);
  }, [isTauri, executeUpdateCheck]);

  // Listen to native desktop menu events and window events (Help -> Check for Updates)
  useEffect(() => {
    let isCancelled = false;

    const handleCustomCheck = () => {
      executeUpdateCheck(true);
    };

    window.addEventListener("app:check-for-updates", handleCustomCheck);

    let unlisten: (() => void) | undefined;
    if (isTauri) {
      import("@tauri-apps/api/event")
        .then(({ listen }) => {
          if (isCancelled) return;
          return listen("trigger-check-updates", () => {
            executeUpdateCheck(true);
          }).then((unsub) => {
            if (isCancelled) {
              unsub();
            } else {
              unlisten = unsub;
            }
          });
        })
        .catch((err) => {
          console.warn("[Updater] Failed to register Tauri update event listener:", err);
        });
    }

    return () => {
      isCancelled = true;
      window.removeEventListener("app:check-for-updates", handleCustomCheck);
      if (unlisten) unlisten();
    };
  }, [isTauri, executeUpdateCheck]);

  const checkForUpdatesManual = useCallback(async () => {
    await executeUpdateCheck(true);
  }, [executeUpdateCheck]);

  const dismissModal = useCallback(() => {
    setIsModalOpen(false);
  }, []);

  const installNow = useCallback(async () => {
    if (!isTauri) return;
    try {
      setStatus("installing");
      await updaterService.installAndRelaunch();
    } catch (err) {
      if (!isMountedRef.current) return;
      setStatus("error");
      setError(err instanceof Error ? err.message : "Failed to install update");
    }
  }, [isTauri]);

  const value = useMemo<AutoUpdaterState>(
    () => ({
      status,
      isTauri,
      currentVersion,
      availableVersion,
      releaseNotes,
      downloadProgress,
      isModalOpen,
      error,
      manualMessage,
      isManualChecking,
      dismissModal,
      installNow,
      checkForUpdatesManual,
    }),
    [
      status,
      isTauri,
      currentVersion,
      availableVersion,
      releaseNotes,
      downloadProgress,
      isModalOpen,
      error,
      manualMessage,
      isManualChecking,
      dismissModal,
      installNow,
      checkForUpdatesManual,
    ]
  );

  return (
    <UpdaterContext.Provider value={value}>
      {children}
    </UpdaterContext.Provider>
  );
}
