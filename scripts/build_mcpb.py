#!/usr/bin/env python3
"""
Package ArcShell Claude Desktop Extension (.mcpb v0.3 archive).

Stages `plugins/mcpb/manifest.json` + signed `arcshell-mcp` binaries into a
deterministic ZIP archive (`ArcShell-<version>.mcpb`) suitable for direct
website download & manual installation in Claude Desktop.

Usage:
  python scripts/build_mcpb.py --win path/to/arcshell-mcp.exe --darwin path/to/arcshell-mcp --output ArcShell-0.4.3.mcpb
"""

from __future__ import annotations

import argparse
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST_PATH = ROOT / "plugins" / "mcpb" / "manifest.json"
README_PATH = ROOT / "plugins" / "mcpb" / "README.md"
LICENSE_PATH = ROOT / "LICENSE"
COMMERCIAL_LICENSE_PATH = ROOT / "COMMERCIAL-LICENSE.md"


def _add_file(zf: zipfile.ZipFile, src: Path, arcname: str, executable: bool = False) -> None:
    data = src.read_bytes()
    info = zipfile.ZipInfo(arcname)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = (0o755 if executable else 0o644) << 16
    zf.writestr(info, data)


def build_mcpb(
    output_path: Path,
    win_bin: Path | None = None,
    darwin_bin: Path | None = None,
    linux_bin: Path | None = None,
) -> Path:
    if not MANIFEST_PATH.exists():
        raise FileNotFoundError(f"Missing {MANIFEST_PATH}; run generate_mcp_catalog.py first")

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    if manifest.get("manifest_version") != "0.3":
        raise ValueError(f"Unexpected manifest_version: {manifest.get('manifest_version')!r}")

    staged: list[tuple[Path, str, bool]] = []
    if win_bin:
        staged.append((win_bin, "server/arcshell-mcp.exe", True))
    if darwin_bin:
        # Directly occupy the default POSIX entry_point (`server/arcshell-mcp`) used by darwin override
        # so the universal macOS binary is stored once instead of duplicated (~10 MB saved).
        staged.append((darwin_bin, "server/arcshell-mcp", True))
    if linux_bin:
        staged.append((linux_bin, "server/arcshell-mcp-linux", True))
        if not darwin_bin:
            staged.append((linux_bin, "server/arcshell-mcp", True))

    if not staged:
        raise ValueError("Provide at least one binary via --win, --darwin, or --linux")

    for src, _, _ in staged:
        if not src.is_file():
            raise FileNotFoundError(f"Binary not found: {src}")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        _add_file(zf, MANIFEST_PATH, "manifest.json", executable=False)
        if README_PATH.exists():
            _add_file(zf, README_PATH, "README.md", executable=False)
        if LICENSE_PATH.exists():
            _add_file(zf, LICENSE_PATH, "LICENSE", executable=False)
        if COMMERCIAL_LICENSE_PATH.exists():
            _add_file(zf, COMMERCIAL_LICENSE_PATH, "COMMERCIAL-LICENSE.md", executable=False)
        for src, arcname, is_exec in staged:
            _add_file(zf, src, arcname, executable=is_exec)

    return output_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Build ArcShell .mcpb extension archive")
    parser.add_argument("--win", type=Path, help="Path to signed Windows arcshell-mcp.exe")
    parser.add_argument("--darwin", type=Path, help="Path to signed macOS arcshell-mcp binary")
    parser.add_argument("--linux", type=Path, help="Path to Linux arcshell-mcp binary")
    parser.add_argument("--output", type=Path, required=True, help="Output .mcpb path")
    args = parser.parse_args()

    try:
        out = build_mcpb(args.output, args.win, args.darwin, args.linux)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    print(f"Built MCPB archive: {out} ({out.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
