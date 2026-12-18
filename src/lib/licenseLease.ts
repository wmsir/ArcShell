export const ONLINE_LICENSE_STORAGE_KEY = "arcshell_online_license_v1";
export const LICENSE_LEASE_LAST_CHECK_KEY = "arcshell_license_lease_checked_at_v1";
export const LICENSE_VERIFY_ENDPOINT = "https://fwpt.cn/api/v1/inquiry/license/verify";
export const LICENSE_LEASE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const LICENSE_LEASE_ERROR_BACKOFF_MS = 60 * 60 * 1000;

export interface StoredOnlineLicense {
  licenseCode: string;
  deviceId: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LeaseVerifyOutcome {
  status: "skipped" | "offline" | "valid" | "unchanged" | "revoked";
  reason?: string;
}

export interface VerifyOnlineLicenseLeaseOptions {
  force?: boolean;
  timeoutMs?: number;
  intervalMs?: number;
  now?: number;
  storage?: StorageLike | null;
  fetchFn?: typeof fetch;
  endpoint?: string;
  ignoreNavigatorOnline?: boolean;
  onRevoked?: (reason: string) => Promise<void> | void;
}

function resolveStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) return override;
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function readStoredOnlineLicense(storage?: StorageLike | null): StoredOnlineLicense | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(ONLINE_LICENSE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOnlineLicense> | null;
    const licenseCode = typeof parsed?.licenseCode === "string" ? parsed.licenseCode.trim() : "";
    const deviceId = typeof parsed?.deviceId === "string" ? parsed.deviceId.trim() : "";
    if (!licenseCode) return null;
    return { licenseCode, deviceId };
  } catch {
    return null;
  }
}

export function writeStoredOnlineLicense(
  data: StoredOnlineLicense,
  storage?: StorageLike | null,
  now = Date.now()
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(
      ONLINE_LICENSE_STORAGE_KEY,
      JSON.stringify({ licenseCode: data.licenseCode, deviceId: data.deviceId })
    );
    store.setItem(LICENSE_LEASE_LAST_CHECK_KEY, String(now));
  } catch {
    // Ignore storage failures in restricted WebViews
  }
}

export function clearStoredOnlineLicense(storage?: StorageLike | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.removeItem(ONLINE_LICENSE_STORAGE_KEY);
    store.removeItem(LICENSE_LEASE_LAST_CHECK_KEY);
  } catch {
    // Ignore storage failures
  }
}

export function markLicenseLeaseChecked(now = Date.now(), storage?: StorageLike | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(LICENSE_LEASE_LAST_CHECK_KEY, String(now));
  } catch {
    // Ignore storage failures
  }
}

export function isLicenseLeaseCheckDue(
  now = Date.now(),
  intervalMs = LICENSE_LEASE_CHECK_INTERVAL_MS,
  storage?: StorageLike | null
): boolean {
  const store = resolveStorage(storage);
  if (!store) return true;
  try {
    const raw = store.getItem(LICENSE_LEASE_LAST_CHECK_KEY);
    if (!raw) return true;
    const last = Number(raw);
    if (!Number.isFinite(last) || last <= 0) return true;
    return now - last >= intervalMs;
  } catch {
    return true;
  }
}

/**
 * Lightweight background periodic lease verification for online-activated keys (AS- / FWP-).
 * - Throttled to once per 24h by default.
 * - Silent on network offline / timeout / non-200 responses so offline use is never disrupted.
 * - ONLY clears/revokes local license state when server explicitly responds with `revoked: true`.
 */
export async function verifyOnlineLicenseLease(
  options: VerifyOnlineLicenseLeaseOptions = {}
): Promise<LeaseVerifyOutcome> {
  const store = resolveStorage(options.storage);
  const saved = readStoredOnlineLicense(store);
  if (!saved) {
    return { status: "skipped", reason: "no_online_license" };
  }

  const now = options.now ?? Date.now();
  const intervalMs = options.intervalMs ?? LICENSE_LEASE_CHECK_INTERVAL_MS;
  if (!options.force && !isLicenseLeaseCheckDue(now, intervalMs, store)) {
    return { status: "skipped", reason: "throttled" };
  }

  if (
    !options.ignoreNavigatorOnline &&
    typeof navigator !== "undefined" &&
    navigator.onLine === false
  ) {
    return { status: "offline", reason: "navigator_offline" };
  }

  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { status: "offline", reason: "no_fetch" };
  }

  const timeoutMs = options.timeoutMs ?? 6000;
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetchImpl(options.endpoint ?? LICENSE_VERIFY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appKey: "arcshell",
        licenseCode: saved.licenseCode,
        deviceId: saved.deviceId,
      }),
      cache: "no-store",
      signal: controller.signal,
    });

    if (!resp.ok) {
      return { status: "offline", reason: `http_${resp.status}` };
    }

    const json = (await resp.json().catch(() => null)) as {
      code?: string;
      message?: string;
      data?: {
        valid?: boolean;
        revoked?: boolean;
        expired?: boolean;
        reason?: string;
        licenseId?: string;
      };
    } | null;

    if (!json || json.code !== "00000" || !json.data) {
      return { status: "offline", reason: "invalid_response" };
    }

    if (json.data.revoked === true) {
      clearStoredOnlineLicense(store);
      await options.onRevoked?.(json.data.reason || "");
      return { status: "revoked", reason: json.data.reason || "" };
    }

    markLicenseLeaseChecked(now, store);
    return {
      status: json.data.valid === true ? "valid" : "unchanged",
      reason: json.data.reason,
    };
  } catch {
    return { status: "offline", reason: "network_error" };
  } finally {
    globalThis.clearTimeout(timer);
  }
}
