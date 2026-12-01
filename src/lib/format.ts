export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const k = 1024;
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const val = bytes / Math.pow(k, i);
  return `${val.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

export function formatKb(kb: number, decimals = 1): string {
  return formatBytes(kb * 1024, decimals);
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "0 B/s";
  return `${formatBytes(bps, 1)}/s`;
}

export function formatUptime(sec: number): string {
  if (!sec || sec <= 0) return "0m";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatDateShort(tsSec: number): string {
  if (!tsSec) return "-";
  const d = new Date(tsSec * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

export function extractTemplateVariables(command: string): Array<{ key: string; defaultValue: string }> {
  const regex = /\{\{([a-zA-Z0-9_.-]+)(?::([^}]*))?\}\}/g;
  const seen = new Set<string>();
  const vars: Array<{ key: string; defaultValue: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(command)) !== null) {
    const key = match[1];
    if (!seen.has(key)) {
      seen.add(key);
      vars.push({ key, defaultValue: match[2] ?? "" });
    }
  }
  return vars;
}

export function applyTemplateVariables(command: string, values: Record<string, string>): string {
  return command.replace(/\{\{([a-zA-Z0-9_.-]+)(?::([^}]*))?\}\}/g, (_full, key, defVal) => {
    const v = values[key];
    return v !== undefined && v !== "" ? v : (defVal ?? "");
  });
}

export function joinPosix(base: string, name: string): string {
  if (!base || base === "/") return `/${name.replace(/^\/+/, "")}`;
  return `${base.replace(/\/+$/, "")}/${name.replace(/^\/+/, "")}`;
}

export function parentPosix(path: string): string {
  const clean = path.replace(/\/+$/, "");
  if (!clean || clean === "/") return "/";
  const idx = clean.lastIndexOf("/");
  if (idx <= 0) return "/";
  return clean.slice(0, idx);
}

export function parentLocalPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "/" || /^[A-Za-z]:[/\\]?$/.test(trimmed)) {
    if (/^[A-Za-z]:/.test(trimmed)) {
      return `${trimmed.slice(0, 2)}\\`;
    }
    return trimmed === "/" ? "/" : "";
  }

  // Windows path with drive letter (C:\foo\bar or C:/foo/bar)
  if (/^[A-Za-z]:/.test(trimmed)) {
    const clean = trimmed.replace(/[/\\]+$/, "");
    const idx = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
    if (idx <= 2) {
      return `${clean.slice(0, 2)}\\`;
    }
    return clean.slice(0, idx);
  }

  return parentPosix(trimmed);
}
