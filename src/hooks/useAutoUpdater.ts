import { useContext } from "react";
import {
  UpdaterContext,
  type UpdaterStatus,
  type AutoUpdaterState,
} from "@/contexts/UpdaterContext";

export type { UpdaterStatus, AutoUpdaterState };

export function useAutoUpdater(): AutoUpdaterState {
  const context = useContext(UpdaterContext);
  if (!context) {
    throw new Error("useAutoUpdater must be used within an UpdaterProvider");
  }
  return context;
}
