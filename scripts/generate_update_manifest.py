#!/usr/bin/env python3
"""
Generate ArcShell latest.json update manifest from release-assets/.

Compatible with src/lib/updater.ts and domestic CDN mirrors (fwpt.cn + GitHub Releases).
Zero third-party dependencies.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def detect_platform_key(name: str) -> str | None:
    low = name.lower()
    if low.endswith("-setup.exe") or low.endswith("_x64-setup.exe"):
        if "arm64" in low or "aarch64" in low:
            return "windows-aarch64"
        return "windows-x86_64"
    if low.endswith(".dmg"):
        if "aarch64" in low or "arm64" in low:
            return "darwin-aarch64"
        if "x64" in low or "x86_64" in low:
            return "darwin-x86_64"
    if low.endswith(".appimage") or low.endswith(".deb"):
        if "arm64" in low or "aarch64" in low:
            return "linux-aarch64"
        return "linux-x86_64"
    if low.endswith(".hap"):
        return "harmonyos-aarch64"
    return None


def is_distributable_asset(name: str) -> bool:
    low = name.lower()
    return low.endswith(
        (
            "-setup.exe",
            "-portable.exe",
            ".msi",
            ".dmg",
            ".deb",
            ".rpm",
            ".appimage",
            ".hap",
            ".mcpb",
            ".zip",
            ".tgz",
        )
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate ArcShell latest.json update manifest")
    parser.add_argument("--version", required=True, help="Release version (e.g. 0.5.0)")
    parser.add_argument("--assets-dir", required=True, help="Directory with final release assets")
    parser.add_argument("--output", required=True, help="Output path for latest.json")
    parser.add_argument("--channel", default="stable", choices=["stable", "beta"])
    parser.add_argument("--min-supported", default="0.4.0")
    parser.add_argument(
        "--base-url",
        default="",
        help="Base download URL prefix (defaults to GitHub Release tag download URL)",
    )
    parser.add_argument("--notes", default="")
    args = parser.parse_args()

    version = args.version.lstrip("v")
    assets_dir = Path(args.assets_dir)
    base_url = (
        args.base_url.rstrip("/")
        if args.base_url
        else f"https://github.com/wmsir/ArcShell/releases/download/v{version}"
    )

    platforms: dict[str, dict[str, object]] = {}
    assets: list[dict[str, object]] = []
    if assets_dir.is_dir():
        for f in sorted(assets_dir.iterdir()):
            if not f.is_file():
                continue
            digest = sha256_file(f) if (detect_platform_key(f.name) or is_distributable_asset(f.name)) else ""
            size = f.stat().st_size
            url = f"{base_url}/{f.name}"
            pkey = detect_platform_key(f.name)
            if pkey and pkey not in platforms:
                platforms[pkey] = {
                    "file": f.name,
                    "url": url,
                    "sha256": digest,
                    "size": size,
                }
            if is_distributable_asset(f.name):
                assets.append(
                    {
                        "name": f.name,
                        "size": size,
                        "sha256": digest,
                        "browser_download_url": url,
                    }
                )

    published_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    release_url = f"https://github.com/wmsir/ArcShell/releases/tag/v{version}"
    notes = args.notes or f"ArcShell v{version} multi-platform release."
    manifest = {
        "version": version,
        "tag": f"v{version}",
        "tag_name": f"v{version}",
        "channel": args.channel,
        "minSupportedVersion": args.min_supported,
        "publishedAt": published_at,
        "published_at": published_at,
        "releaseName": f"ArcShell v{version}",
        "name": f"ArcShell v{version}",
        "releaseUrl": release_url,
        "html_url": release_url,
        "notes": notes,
        "body": notes,
        "platforms": platforms,
        "assets": assets,
    }

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote update manifest to {out_path} ({len(platforms)} platforms, {len(assets)} assets)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
