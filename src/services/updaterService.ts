import { isTauri } from "@tauri-apps/api/core";
import { check, Update, DownloadEvent } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";

export const DEFAULT_CHECK_TIMEOUT_MS = 60_000;

export type UpdateCheckResult =
  | {
      outcome: "UPDATE_AVAILABLE";
      currentVersion: string | null;
      version: string;
      body?: string;
      date?: string;
    }
  | {
      outcome: "UP_TO_DATE";
      currentVersion: string | null;
    }
  | {
      outcome: "CHECK_FAILED";
      reason: "timeout" | "not_tauri" | "error";
      message: string;
    }
  | {
      outcome: "STALE";
    };

export type UpdateDownloadResult =
  | {
      outcome: "DOWNLOADED";
    }
  | {
      outcome: "DOWNLOAD_FAILED";
      message: string;
    };

export type DownloadProgressCallback = (downloadedBytes: number, totalBytes: number | null) => void;

function sanitizeErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  return fallback;
}

class UpdaterService {
  private activeUpdate: Update | null = null;
  private activeCheckPromise: Promise<UpdateCheckResult> | null = null;
  private checkGeneration = 0;
  private isDownloading = false;

  /**
   * Safe check for whether the current environment is running inside Tauri Desktop
   */
  public isTauriRuntime(): boolean {
    if (typeof window === "undefined") return false;
    try {
      return isTauri();
    } catch {
      return false;
    }
  }

  /**
   * Retrieves the currently installed application version from Tauri runtime.
   * Returns null when running outside Tauri or when runtime version resolution fails.
   */
  public async getCurrentAppVersion(): Promise<string | null> {
    if (!this.isTauriRuntime()) {
      return null;
    }
    try {
      const version = await getVersion();
      return version && version.trim().length > 0 ? version.trim() : null;
    } catch (err) {
      console.warn(
        "[Updater] Failed to resolve current app version:",
        sanitizeErrorMessage(err, "Unknown version error")
      );
      return null;
    }
  }

  /**
   * Checks for available updates from GitHub Releases manifest.
   *
   * Concurrency & timeout guarantees:
   * - Concurrent callers coalesce onto the in-flight check promise.
   * - Timeout timers are always cleared when the check settles or times out.
   * - NOTE: @tauri-apps/plugin-updater's check() does not accept an AbortSignal,
   *   so a timed-out underlying network request cannot be cancelled at the OS layer.
   *   Instead, a monotonic generation token (`checkGeneration`) invalidates expired
   *   requests so late completions cannot mutate `activeUpdate` or corrupt newer checks.
   */
  public checkForUpdate(options?: { timeoutMs?: number }): Promise<UpdateCheckResult> {
    if (!this.isTauriRuntime()) {
      return Promise.resolve({
        outcome: "CHECK_FAILED",
        reason: "not_tauri",
        message: "Updates are only available in the installed desktop application.",
      });
    }

    if (this.activeCheckPromise) {
      return this.activeCheckPromise;
    }

    const timeoutMs = options?.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
    const requestId = ++this.checkGeneration;

    const runCheck = async (): Promise<UpdateCheckResult> => {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;

      const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
        timeoutId = setTimeout(() => {
          resolve({ timedOut: true });
        }, timeoutMs);
      });

      const checkPromise = check()
        .then((update) => ({ timedOut: false as const, update }))
        .catch((err) => ({ timedOut: false as const, error: err }));

      try {
        const raceResult = await Promise.race([checkPromise, timeoutPromise]);

        if (raceResult.timedOut) {
          // Invalidate this generation so late resolution of checkPromise is ignored
          if (this.checkGeneration === requestId) {
            this.checkGeneration += 1;
            this.activeCheckPromise = null;
          }
          return {
            outcome: "CHECK_FAILED",
            reason: "timeout",
            message: "Update check timed out. Please try again later.",
          };
        }

        // Ignore late completion if a timeout or newer request superseded this one
        if (this.checkGeneration !== requestId) {
          return { outcome: "STALE" };
        }

        this.activeCheckPromise = null;

        if ("error" in raceResult) {
          const message = sanitizeErrorMessage(
            raceResult.error,
            "Unable to check for updates."
          );
          console.warn("[Updater] Update check failed:", message);
          return {
            outcome: "CHECK_FAILED",
            reason: "error",
            message,
          };
        }

        const update = raceResult.update;
        const resolvedCurrentVersion = await this.getCurrentAppVersion();

        // Re-check generation after async version lookup
        if (this.checkGeneration !== requestId) {
          return { outcome: "STALE" };
        }

        if (!update || !update.version) {
          this.activeUpdate = null;
          return {
            outcome: "UP_TO_DATE",
            currentVersion: resolvedCurrentVersion,
          };
        }

        this.activeUpdate = update;
        return {
          outcome: "UPDATE_AVAILABLE",
          currentVersion: update.currentVersion || resolvedCurrentVersion,
          version: update.version,
          body: update.body ?? undefined,
          date: update.date ?? undefined,
        };
      } finally {
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
        }
        if (this.checkGeneration === requestId) {
          this.activeCheckPromise = null;
        }
      }
    };

    const promise = runCheck();
    this.activeCheckPromise = promise;
    return promise;
  }

  /**
   * Downloads the update package in the background.
   * Preserves `activeUpdate` on failure so a subsequent retry can succeed.
   */
  public async downloadUpdate(
    onProgress?: DownloadProgressCallback
  ): Promise<UpdateDownloadResult> {
    if (!this.isTauriRuntime()) {
      return {
        outcome: "DOWNLOAD_FAILED",
        message: "Updates are only available in the installed desktop application.",
      };
    }

    if (!this.activeUpdate) {
      return {
        outcome: "DOWNLOAD_FAILED",
        message: "No update package is available to download.",
      };
    }

    if (this.isDownloading) {
      return {
        outcome: "DOWNLOAD_FAILED",
        message: "An update download is already in progress.",
      };
    }

    this.isDownloading = true;
    try {
      let downloaded = 0;
      let total: number | null = null;

      await this.activeUpdate.download((event: DownloadEvent) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
          downloaded = 0;
          if (onProgress) onProgress(downloaded, total);
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (onProgress) onProgress(downloaded, total);
        } else if (event.event === "Finished") {
          if (onProgress) onProgress(downloaded, total);
        }
      });

      return { outcome: "DOWNLOADED" };
    } catch (err) {
      const message = sanitizeErrorMessage(err, "Failed to download update package.");
      console.warn("[Updater] Background download failed:", message);
      return {
        outcome: "DOWNLOAD_FAILED",
        message,
      };
    } finally {
      this.isDownloading = false;
    }
  }

  /**
   * Installs the downloaded update and relaunches the application
   */
  public async installAndRelaunch(): Promise<void> {
    if (!this.isTauriRuntime() || !this.activeUpdate) {
      return;
    }

    try {
      await this.activeUpdate.install();
      await relaunch();
    } catch (err) {
      console.error("[Updater] Failed to install update and relaunch:", err);
      throw err;
    }
  }
}

export const updaterService = new UpdaterService();
