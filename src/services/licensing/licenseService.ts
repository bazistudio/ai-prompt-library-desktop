/**
 * License Service — localStorage-backed, browser/Tauri-native
 *
 * Stores and retrieves the license certificate from localStorage.
 * Verification is done offline via the Web Crypto API (see licenseVerifier.ts).
 *
 * No server, no Node.js, no fetch("/api/license") — works in the Tauri desktop build
 * where only a static Vite bundle is served (no Next.js server or sidecar is running).
 */

import { LicenseInfo, DEFAULT_FREE_LICENSE, verifyLicenseCertificate, hasEntitlement } from "./licenseVerifier";

const STORAGE_KEY = "aipl_license_certificate";

/**
 * Retrieve and verify the stored license certificate from localStorage.
 * Returns DEFAULT_FREE_LICENSE if no certificate is stored or if verification fails.
 */
export async function fetchLicenseStatus(): Promise<LicenseInfo> {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) {
      return DEFAULT_FREE_LICENSE;
    }
    const result = await verifyLicenseCertificate(stored);
    return result.info;
  } catch (err) {
    console.error("[LicenseService] fetchLicenseStatus failed:", err);
    return DEFAULT_FREE_LICENSE;
  }
}

/**
 * Activate a license by verifying the certificate and storing it in localStorage.
 */
export async function activateLicense(
  licenseKey: string
): Promise<{ success: boolean; license?: LicenseInfo; error?: string }> {
  try {
    const result = await verifyLicenseCertificate(licenseKey);

    if (!result.valid || result.info.status === "INVALID") {
      return { success: false, error: result.error || "Invalid or unverifiable license certificate." };
    }

    if (result.info.status === "EXPIRED") {
      return { success: false, error: "This commercial license key has expired." };
    }

    // Persist the raw certificate string to localStorage
    localStorage.setItem(STORAGE_KEY, licenseKey.trim());

    return { success: true, license: result.info };
  } catch (err: any) {
    return { success: false, error: err.message || "License activation failed." };
  }
}

/**
 * Deactivate the current license by removing it from localStorage.
 */
export async function deactivateLicense(): Promise<{ success: boolean; error?: string }> {
  try {
    localStorage.removeItem(STORAGE_KEY);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to deactivate license." };
  }
}

export { hasEntitlement };
