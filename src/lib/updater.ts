import { invoke } from "@tauri-apps/api/core";
import { getActiveLocale, translate } from "./i18nMessages";
import type { UpdateChannel } from "../types";

export const DOMESTIC_UPDATE_MANIFEST = "https://fwpt.cn/downloads/arcshell/latest.json";
export const DOMESTIC_DOWNLOAD_PAGE = "https://fwpt.cn/arcshell.html";
export const PRIVACY_POLICY_URL = "https://fwpt.cn/arcshell-privacy.html";
export const TERMS_URL = "https://fwpt.cn/arcshell-terms.html";
export const GITHUB_RELEASES_API = "https://api.github.com/repos/wmsir/ArcShell/releases/latest";
export const GITHUB_RELEASES_ALL_API =
  "https://api.github.com/repos/wmsir/ArcShell/releases?per_page=10";
export const GITHUB_RELEASES_PAGE = "https://github.com/wmsir/ArcShell/releases";
export const GITHUB_ISSUES_PAGE = "https://github.com/wmsir/ArcShell/issues";
export const CURRENT_PRIVACY_CONSENT_VERSION = "2026-12-07";

const SKIPPED_VERSION_KEY = "arcshell.skippedUpdateVersion";

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  mandatoryUpgrade: boolean;
  minSupportedVersion: string | null;
  releaseUrl: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string;
  source: "fwpt" | "github";
  channel: UpdateChannel;
  assetUrl?: string;
  assetName?: string;
  assetSize?: number;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

let cachedUpdateResult: UpdateCheckResult | null = null;
const updateListeners = new Set<(res: UpdateCheckResult | null) => void>();

export function getCachedUpdateResult(): UpdateCheckResult | null {
  return cachedUpdateResult;
}

export function setCachedUpdateResult(res: UpdateCheckResult | null): void {
  cachedUpdateResult = res;
  updateListeners.forEach((cb) => cb(res));
}

export function subscribeUpdateResult(
  cb: (res: UpdateCheckResult | null) => void
): () => void {
  updateListeners.add(cb);
  return () => {
    updateListeners.delete(cb);
  };
}

export function getSkippedUpdateVersion(): string {
  try {
    return (globalThis.localStorage?.getItem(SKIPPED_VERSION_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setSkippedUpdateVersion(version: string): void {
  try {
    const clean = normalizeVersion(version);
    if (clean) {
      globalThis.localStorage?.setItem(SKIPPED_VERSION_KEY, clean);
    } else {
      globalThis.localStorage?.removeItem(SKIPPED_VERSION_KEY);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function formatAssetSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^[vV]/, "");
}

export function parseSemver(raw: string): ParsedSemver | null {
  const clean = normalizeVersion(raw).split("+")[0] ?? "";
  const [core, ...preParts] = clean.split("-");
  const nums = core.split(".");
  if (nums.length < 2 || nums.length > 3) return null;
  const major = Number(nums[0]);
  const minor = Number(nums[1]);
  const patch = nums.length === 3 ? Number(nums[2]) : 0;
  if (![major, minor, patch].every((n) => Number.isInteger(n) && n >= 0)) return null;
  const preStr = preParts.join("-").trim();
  const pre = preStr ? preStr.split(".").filter(Boolean) : [];
  return { major, minor, patch, pre };
}

/**
 * Returns > 0 if `a` is newer than `b`, 0 if equal, < 0 if older.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return normalizeVersion(a).localeCompare(normalizeVersion(b), undefined, { numeric: true });
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const sa = pa.pre[i];
    const sb = pb.pre[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const na = /^\d+$/.test(sa) ? Number(sa) : null;
    const nb = /^\d+$/.test(sb) ? Number(sb) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
    } else if (na !== null) {
      return -1;
    } else if (nb !== null) {
      return 1;
    } else if (sa !== sb) {
      return sa < sb ? -1 : 1;
    }
  }
  return 0;
}

export function sanitizeReleaseUrl(
  raw: unknown,
  fallback: string = DOMESTIC_DOWNLOAD_PAGE
): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (
      trimmed.startsWith("https://fwpt.cn/") ||
      trimmed === "https://fwpt.cn" ||
      trimmed.startsWith("https://github.com/wmsir/ArcShell/")
    ) {
      return trimmed;
    }
  }
  return fallback;
}

export interface DomesticManifestPayload {
  version?: string;
  betaVersion?: string;
  minSupportedVersion?: string;
  releaseUrl?: string;
  betaReleaseUrl?: string;
  releaseName?: string;
  notes?: string;
  publishedAt?: string;
}

export function parseDomesticManifest(
  data: DomesticManifestPayload,
  currentVersion: string,
  channel: UpdateChannel = "stable"
): UpdateCheckResult | null {
  const rawVer =
    channel === "beta" &&
    data.betaVersion &&
    compareSemver(data.betaVersion, data.version || "0.0.0") >= 0
      ? data.betaVersion
      : data.version;
  const latestVersion = normalizeVersion(rawVer || "");
  if (!latestVersion) return null;
  const currentNorm = normalizeVersion(currentVersion);
  const minSupported = data.minSupportedVersion
    ? normalizeVersion(data.minSupportedVersion)
    : null;
  const mandatoryUpgrade = Boolean(
    minSupported && compareSemver(minSupported, currentNorm) > 0
  );
  const rawUrl =
    channel === "beta" && data.betaReleaseUrl ? data.betaReleaseUrl : data.releaseUrl;
  return {
    currentVersion: currentNorm,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, currentNorm) > 0 || mandatoryUpgrade,
    mandatoryUpgrade,
    minSupportedVersion: minSupported,
    releaseUrl: sanitizeReleaseUrl(rawUrl, DOMESTIC_DOWNLOAD_PAGE),
    releaseName: (data.releaseName || `v${latestVersion}`).trim(),
    releaseNotes: (data.notes || "").trim(),
    publishedAt: (data.publishedAt || "").trim(),
    source: "fwpt",
    channel,
  };
}

export interface GithubReleasePayload {
  tag_name?: string;
  name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
}

export function parseGithubRelease(
  data: GithubReleasePayload,
  currentVersion: string,
  channel: UpdateChannel = "stable"
): UpdateCheckResult | null {
  const latestVersion = normalizeVersion(data.tag_name || data.name || "");
  if (!latestVersion) return null;
  const currentNorm = normalizeVersion(currentVersion);
  return {
    currentVersion: currentNorm,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, currentNorm) > 0,
    mandatoryUpgrade: false,
    minSupportedVersion: null,
    releaseUrl: sanitizeReleaseUrl(data.html_url, GITHUB_RELEASES_PAGE),
    releaseName: (data.name || `v${latestVersion}`).trim(),
    releaseNotes: (data.body || "").trim(),
    publishedAt: (data.published_at || "").trim(),
    source: "github",
    channel,
  };
}

function appendCacheBuster(url: string): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}t=${Math.floor(Date.now() / 1000)}`;
}

export function localizeUpdaterError(err: unknown, locale?: string | null): string {
  const loc = locale ?? getActiveLocale();
  const raw = (err instanceof Error ? err.message : String(err ?? "")).trim();
  if (!raw || raw === "UPDATE_ERR_GENERIC") {
    return translate("updater.err.generic", loc);
  }
  if (raw === "UPDATE_ERR_RATE_LIMITED") {
    return translate("updater.err.rateLimited", loc);
  }
  if (raw === "UPDATE_ERR_NETWORK") {
    return translate("updater.err.network", loc);
  }
  if (raw === "UPDATE_ERR_INVALID_PAYLOAD" || raw === "Invalid release payload") {
    return translate("updater.err.invalidPayload", loc);
  }
  if (raw.startsWith("UPDATE_ERR_HTTP:")) {
    const code = raw.slice("UPDATE_ERR_HTTP:".length).trim() || "500";
    return translate("updater.err.httpStatus", loc, { code });
  }
  if (raw.startsWith("UPDATE_ERR_READ:")) {
    const error = raw.slice("UPDATE_ERR_READ:".length).trim() || "unknown";
    return translate("updater.err.readFailed", loc, { error });
  }
  return raw;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: controller.signal,
    });
    if (resp.status === 403 || resp.status === 429) {
      throw new Error("UPDATE_ERR_RATE_LIMITED");
    }
    if (!resp.ok) {
      throw new Error(`UPDATE_ERR_HTTP:${resp.status}`);
    }
    try {
      return (await resp.json()) as T;
    } catch (parseErr) {
      const detail = parseErr instanceof Error ? parseErr.message : String(parseErr);
      throw new Error(`UPDATE_ERR_READ:${detail}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("UPDATE_ERR_")) {
      throw err;
    }
    throw new Error("UPDATE_ERR_NETWORK");
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function isTauriDesktop(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

/**
 * Checks for updates via native Rust backend in Tauri desktop (immune to WebView CORS/CSP
 * and capable of matching exact platform/arch/portable installers), falling back to
 * cache-busted JS fetch against fwpt.cn in browser preview or Node test environments.
 */
export async function checkForUpdates(
  currentVersion: string,
  channel: UpdateChannel = "stable",
  timeoutMs = 8000
): Promise<UpdateCheckResult> {
  if (isTauriDesktop()) {
    const nativeRes = await invoke<UpdateCheckResult>("check_for_update", { channel });
    const normalized: UpdateCheckResult = {
      ...nativeRes,
      releaseUrl: sanitizeReleaseUrl(nativeRes.releaseUrl, DOMESTIC_DOWNLOAD_PAGE),
      assetUrl: nativeRes.assetUrl
        ? sanitizeReleaseUrl(nativeRes.assetUrl, "")
        : "",
      source: nativeRes.source === "github" ? "github" : "fwpt",
      channel: nativeRes.channel === "beta" ? "beta" : "stable",
    };
    setCachedUpdateResult(normalized);
    return normalized;
  }

  // Primary authoritative manifest on fwpt.cn (with cache-busting timestamp)
  const manifest = await fetchJsonWithTimeout<DomesticManifestPayload>(
    appendCacheBuster(DOMESTIC_UPDATE_MANIFEST),
    { Accept: "application/json" },
    Math.min(timeoutMs, 6000)
  );
  const domesticResult = parseDomesticManifest(manifest, currentVersion, channel);
  if (domesticResult) {
    setCachedUpdateResult(domesticResult);
    return domesticResult;
  }

  throw new Error("UPDATE_ERR_INVALID_PAYLOAD");
}
