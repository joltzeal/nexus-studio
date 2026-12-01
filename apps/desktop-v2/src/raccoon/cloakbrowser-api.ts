import type { BrowserConnection } from "@nexus/contracts/browser";
import { parseCloakLocalSessions, parseCloakSeats } from "./cloakbrowser-contract";
import {
  isKernelVersion,
  nativeApi,
  type CloakKernelRelease,
  type CloakKernelStatus,
  type CloakLicenseStatus,
} from "./api";

export type { CloakKernelRelease, CloakKernelStatus, CloakLicenseStatus };

export type CloakReleaseChannel = "stable" | "preview";

export interface CloakFontDiagnostics {
  hostOs: "macos" | "windows" | "linux";
  windowsInstalled: number;
  windowsTotal: number;
  windowsMissing: string[];
  macosInstalled: number;
  macosTotal: number;
  macosMissing: string[];
}

export interface CloakFreeClaimPoll {
  status: "pending" | "already_held" | "activated";
  license: CloakLicenseStatus | null;
}

export function cloakLicenseApi() {
  return {
    get: () => nativeApi.call("license_status") as Promise<CloakLicenseStatus>,
    save: (key: string) => nativeApi.call("license_set", { key }) as Promise<CloakLicenseStatus>,
    remove: () => nativeApi.call("license_remove") as Promise<void>,
    seats: async () => parseCloakSeats(await nativeApi.call("license_seats")),
    localSessions: async () => parseCloakLocalSessions(await nativeApi.call("browser_cloakbrowser_sessions")),
    claimStart: () => nativeApi.call("license_claim_start") as Promise<{ url: string }>,
    claimPoll: () => nativeApi.call("license_claim_poll") as Promise<CloakFreeClaimPoll>,
  };
}

export function cloakKernelApi() {
  return {
    status: (refresh = false) => nativeApi.call("kernel_status", { refresh }) as Promise<CloakKernelStatus>,
    checkLatest: (channel: CloakReleaseChannel = "stable") =>
      nativeApi.call("kernel_check_latest", { channel }) as Promise<CloakKernelRelease>,
    download: (version?: string | null, channel: CloakReleaseChannel = "stable") => {
      if (version != null && !isKernelVersion(version)) throw new Error("请输入由 4–5 段数字组成的完整包版本，最多 48 个字符。");
      return (
        version == null
          ? nativeApi.call("kernel_download", { channel })
          : nativeApi.call("kernel_download", { version, channel })
      ) as Promise<string>;
    },
    remove: (version: string) => {
      if (!isKernelVersion(version)) throw new Error("内核版本无效");
      return nativeApi.call("kernel_delete", { version }) as Promise<void>;
    },
    fontDiagnostics: () => nativeApi.call("cloakbrowser_font_diagnostics") as Promise<CloakFontDiagnostics>,
  };
}

export function setCloakBrowserEnabled(enabled: boolean): Promise<BrowserConnection> {
  return nativeApi.call("browser_managed_cloakbrowser_set", { enabled }) as Promise<BrowserConnection>;
}
