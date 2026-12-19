import { getActiveLocale, translate } from "./i18nMessages";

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

/**
 * Translates structured `[LIC_ERR_*]` backend license verification errors (and legacy
 * Chinese backend error messages) into the active UI locale across all 17 languages.
 */
export function localizeLicenseError(err: unknown, locale?: string | null): string {
  const loc = locale ?? getActiveLocale();
  const raw = (err instanceof Error ? err.message : String(err ?? "")).trim();
  if (!raw) return translate("license.err.invalidFormat", loc);

  const localWrap = raw.match(/^\[LIC_ERR_LOCAL_FILE_INVALID\]\s*([\s\S]*)$/);
  if (localWrap) {
    const inner = localizeLicenseError(localWrap[1], loc);
    return translate("license.err.localFileInvalid", loc, { detail: inner });
  }
  const legacyLocalWrap = raw.match(/^本地授权文件校验未通过[:：]\s*([\s\S]*)$/);
  if (legacyLocalWrap) {
    const inner = localizeLicenseError(legacyLocalWrap[1], loc);
    return translate("license.err.localFileInvalid", loc, { detail: inner });
  }

  if (raw.includes("[LIC_ERR_MISSING_PAYLOAD]") || raw.includes("缺少载荷段")) {
    return translate("license.err.missingPayload", loc);
  }
  if (raw.includes("[LIC_ERR_MISSING_SIG]") || raw.includes("缺少 Ed25519 签名段")) {
    return translate("license.err.missingSignature", loc);
  }
  if (raw.includes("[LIC_ERR_INVALID_FORMAT]") || raw.includes("授权码格式无效")) {
    return translate("license.err.invalidFormat", loc);
  }
  if (raw.includes("[LIC_ERR_SIG_DECODE]") || raw.includes("Base64URL 解码失败")) {
    return translate("license.err.sigDecode", loc);
  }
  if (raw.includes("[LIC_ERR_SIG_LENGTH]") || raw.includes("签名长度错误")) {
    return translate("license.err.sigLength", loc);
  }
  if (raw.includes("[LIC_ERR_SIG_INVALID]") || raw.includes("签名校验失败")) {
    return translate("license.err.sigInvalid", loc);
  }
  if (raw.includes("[LIC_ERR_PAYLOAD_DECODE]") || raw.includes("载荷解码失败")) {
    return translate("license.err.payloadDecode", loc);
  }
  if (raw.includes("[LIC_ERR_PAYLOAD_JSON]") || raw.includes("JSON 解析失败")) {
    return translate("license.err.payloadJson", loc);
  }
  if (raw.includes("[LIC_ERR_MISSING_FIELDS]") || raw.includes("缺少授权编号")) {
    return translate("license.err.missingFields", loc);
  }
  const revokedCode =
    raw.match(/\[LIC_ERR_REVOKED:([^\]]+)\]/) || raw.match(/授权编号\s*(\S+)\s*已被吊销/);
  if (revokedCode) {
    return translate("license.err.revoked", loc, { id: revokedCode[1].trim() });
  }
  const editionCode =
    raw.match(/\[LIC_ERR_UNKNOWN_EDITION:([^\]]+)\]/) || raw.match(/未知商业授权版本[:：]\s*'([^']*)'/);
  if (editionCode) {
    return translate("license.err.unknownEdition", loc, { edition: editionCode[1].trim() });
  }
  const fpCode =
    raw.match(/\[LIC_ERR_MACHINE_MISMATCH:([^|\]]+)\|([^\]]+)\]/) ||
    raw.match(/该授权仅限设备\s*(\S+)[，,]\s*当前设备为\s*(\S+)/);
  if (fpCode) {
    return translate("license.err.machineMismatch", loc, {
      expected: fpCode[1].trim(),
      actual: fpCode[2].trim(),
    });
  }
  if (raw.includes("[LIC_ERR_CLOCK_SKEW]") || raw.includes("系统时间异常")) {
    return translate("license.err.clockSkew", loc);
  }
  if (raw.includes("[LIC_ERR_EXPIRED]") || raw.includes("已到期")) {
    return translate("license.err.expired", loc);
  }
  if (raw.includes("[LIC_ERR_PUBKEY_CONFIG]") || raw.includes("授权公钥配置异常")) {
    return translate("license.err.pubkeyConfig", loc);
  }
  return raw;
}
