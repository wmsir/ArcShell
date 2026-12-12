export interface DiffLine {
  kind: "equal" | "add" | "remove";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffResult {
  lines: DiffLine[];
  added: number;
  removed: number;
  truncated: boolean;
}

const MAX_LCS_LINES = 1200;

/**
 * Computes a clean line-by-line diff between `original` and `modified`.
 * Uses classic LCS DP for files up to 1200 lines and falls back to linear prefix/suffix
 * comparison for very large files so the UI never freezes.
 */
export function computeLineDiff(original: string, modified: string): DiffResult {
  const a = original.replace(/\r\n/g, "\n").split("\n");
  const b = modified.replace(/\r\n/g, "\n").split("\n");

  if (original === modified) {
    return {
      lines: a.map((text, idx) => ({
        kind: "equal",
        oldLine: idx + 1,
        newLine: idx + 1,
        text,
      })),
      added: 0,
      removed: 0,
      truncated: false,
    };
  }

  // Trim shared prefix and suffix to shrink the DP window
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const lines: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    lines.push({ kind: "equal", oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  let added = 0;
  let removed = 0;
  let truncated = false;

  if (aMid.length * bMid.length > MAX_LCS_LINES * MAX_LCS_LINES) {
    truncated = true;
    for (let i = 0; i < aMid.length; i++) {
      lines.push({ kind: "remove", oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
      removed++;
    }
    for (let j = 0; j < bMid.length; j++) {
      lines.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
      added++;
    }
  } else {
    const m = aMid.length;
    const n = bMid.length;
    const dp = new Uint32Array((m + 1) * (n + 1));
    const cols = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (aMid[i] === bMid[j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * cols + j];
          const right = dp[i * cols + (j + 1)];
          dp[i * cols + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        lines.push({
          kind: "equal",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: aMid[i],
        });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        lines.push({ kind: "remove", oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
        removed++;
        i++;
      } else {
        lines.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
        added++;
        j++;
      }
    }
    while (i < m) {
      lines.push({ kind: "remove", oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
      removed++;
      i++;
    }
    while (j < n) {
      lines.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
      added++;
      j++;
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    lines.push({
      kind: "equal",
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: a[oldIdx],
    });
  }

  return { lines, added, removed, truncated };
}
