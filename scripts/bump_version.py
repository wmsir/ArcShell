#!/usr/bin/env python3
"""
Single-source version synchronization tool for ArcShell.

Keeps all 10 version files in lockstep:
  1. Cargo.toml                                                      ([workspace.package] version)
  2. crates/arcshell-ohos/Cargo.toml                                 ([package] version — excluded from workspace)
  3. src-tauri/tauri.conf.json                                       (version)
  4. src-tauri/tauri.ohos.conf.json                                  (version)
  5. package.json                                                    (version)
  6. package-lock.json                                               (version & packages[""].version)
  7. harmonyos/AppScope/app.json5                                    (versionName & versionCode)
  8. harmonyos/entry/oh-package.json5                                (version)
  9. harmonyos/entry/src/main/cpp/types/libarcshell_ohos/oh-package.json5 (version)
 10. website/index.html                                              (hero version pill)

Usage:
  python scripts/bump_version.py --check
  python scripts/bump_version.py 0.4.4
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")


def parse_semver(raw: str) -> tuple[int, int, int]:
    m = SEMVER_RE.match(raw.strip())
    if not m:
        raise ValueError(f"Expected MAJOR.MINOR.PATCH (e.g. 0.4.4), got: {raw!r}")
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


def compute_version_code(major: int, minor: int, patch: int) -> int:
    # Matches existing HarmonyOS 0.4.3 -> 4003000 monotonically:
    # 0.4.3 -> 4003000, 0.4.4 -> 4004000, 0.5.0 -> 5000000, 1.0.0 -> 100000000
    return major * 100_000_000 + minor * 1_000_000 + patch * 1_000


def read_versions() -> dict[str, str]:
    versions: dict[str, str] = {}

    cargo_text = (ROOT / "Cargo.toml").read_text(encoding="utf-8")
    m = re.search(r'(?ms)^\[workspace\.package\].*?^version\s*=\s*"([^"]+)"', cargo_text)
    versions["Cargo.toml"] = m.group(1) if m else "<missing>"

    ohos_cargo_text = (ROOT / "crates" / "arcshell-ohos" / "Cargo.toml").read_text(encoding="utf-8")
    m_ohos = re.search(r'(?ms)^\[package\].*?^version\s*=\s*"([^"]+)"', ohos_cargo_text)
    versions["crates/arcshell-ohos/Cargo.toml"] = m_ohos.group(1) if m_ohos else "<missing>"

    tauri_json = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    versions["src-tauri/tauri.conf.json"] = str(tauri_json.get("version", "<missing>"))

    tauri_ohos_json = json.loads(
        (ROOT / "src-tauri" / "tauri.ohos.conf.json").read_text(encoding="utf-8")
    )
    versions["src-tauri/tauri.ohos.conf.json"] = str(tauri_ohos_json.get("version", "<missing>"))

    pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    versions["package.json"] = str(pkg.get("version", "<missing>"))

    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    lock_top = str(lock.get("version", "<missing>"))
    lock_root = str(lock.get("packages", {}).get("", {}).get("version", "<missing>"))
    versions["package-lock.json"] = lock_top if lock_top == lock_root else f"{lock_top} / {lock_root}"

    app_json5 = (ROOT / "harmonyos" / "AppScope" / "app.json5").read_text(encoding="utf-8")
    vn = re.search(r'"versionName"\s*:\s*"([^"]+)"', app_json5)
    vc = re.search(r'"versionCode"\s*:\s*(\d+)', app_json5)
    versions["harmonyos/AppScope/app.json5"] = (
        f"{vn.group(1)} (code={vc.group(1)})" if vn and vc else "<missing>"
    )

    entry_oh = (ROOT / "harmonyos" / "entry" / "oh-package.json5").read_text(encoding="utf-8")
    ev = re.search(r'"version"\s*:\s*"([^"]+)"', entry_oh)
    versions["harmonyos/entry/oh-package.json5"] = ev.group(1) if ev else "<missing>"

    napi_oh_path = (
        ROOT
        / "harmonyos"
        / "entry"
        / "src"
        / "main"
        / "cpp"
        / "types"
        / "libarcshell_ohos"
        / "oh-package.json5"
    )
    napi_oh = napi_oh_path.read_text(encoding="utf-8")
    nv = re.search(r'"version"\s*:\s*"([^"]+)"', napi_oh)
    versions["harmonyos/.../libarcshell_ohos/oh-package.json5"] = nv.group(1) if nv else "<missing>"

    website_html = (ROOT / "website" / "index.html").read_text(encoding="utf-8")
    wv = re.search(r'<div class="pill">v(\d+\.\d+\.\d+)\s*·', website_html)
    versions["website/index.html"] = wv.group(1) if wv else "<missing>"

    return versions


def check_versions() -> int:
    versions = read_versions()
    base = versions["Cargo.toml"]
    try:
        major, minor, patch = parse_semver(base)
    except ValueError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    expected_code = compute_version_code(major, minor, patch)
    expected_harmony = f"{base} (code={expected_code})"

    ok = True
    for file_label, val in versions.items():
        expected = expected_harmony if file_label.endswith("app.json5") else base
        mark = "OK" if val == expected else "MISMATCH"
        if val != expected:
            ok = False
        print(f"[{mark:8}] {file_label:36} -> {val} (expected {expected})")

    return 0 if ok else 1


def write_versions(new_version: str) -> int:
    major, minor, patch = parse_semver(new_version)
    new_code = compute_version_code(major, minor, patch)

    # 1. Cargo.toml
    cargo_path = ROOT / "Cargo.toml"
    cargo_text = cargo_path.read_text(encoding="utf-8")
    updated_cargo, n = re.subn(
        r'(?ms)(^\[workspace\.package\].*?^version\s*=\s*")([^"]+)(")',
        rf"\g<1>{new_version}\g<3>",
        cargo_text,
        count=1,
    )
    if n != 1:
        raise RuntimeError("Failed to update [workspace.package].version in Cargo.toml")
    cargo_path.write_text(updated_cargo, encoding="utf-8", newline="\n")

    # 2. crates/arcshell-ohos/Cargo.toml (excluded from Cargo workspace)
    ohos_cargo_path = ROOT / "crates" / "arcshell-ohos" / "Cargo.toml"
    ohos_cargo_text = ohos_cargo_path.read_text(encoding="utf-8")
    updated_ohos_cargo, n = re.subn(
        r'(?ms)(^\[package\].*?^version\s*=\s*")([^"]+)(")',
        rf"\g<1>{new_version}\g<3>",
        ohos_cargo_text,
        count=1,
    )
    if n != 1:
        raise RuntimeError("Failed to update [package].version in crates/arcshell-ohos/Cargo.toml")
    ohos_cargo_path.write_text(updated_ohos_cargo, encoding="utf-8", newline="\n")

    # 2 & 3. src-tauri/tauri.conf.json & tauri.ohos.conf.json
    for rel in ("src-tauri/tauri.conf.json", "src-tauri/tauri.ohos.conf.json"):
        p = ROOT / rel
        text = p.read_text(encoding="utf-8")
        updated, n = re.subn(
            r'("version"\s*:\s*")([^"]+)(")',
            rf"\g<1>{new_version}\g<3>",
            text,
            count=1,
        )
        if n != 1:
            raise RuntimeError(f"Failed to update version in {rel}")
        p.write_text(updated, encoding="utf-8", newline="\n")

    # 4. package.json
    pkg_path = ROOT / "package.json"
    pkg_text = pkg_path.read_text(encoding="utf-8")
    updated_pkg, n = re.subn(
        r'("version"\s*:\s*")([^"]+)(")',
        rf"\g<1>{new_version}\g<3>",
        pkg_text,
        count=1,
    )
    if n != 1:
        raise RuntimeError("Failed to update version in package.json")
    pkg_path.write_text(updated_pkg, encoding="utf-8", newline="\n")

    # 5. package-lock.json
    lock_path = ROOT / "package-lock.json"
    lock_data = json.loads(lock_path.read_text(encoding="utf-8"))
    lock_data["version"] = new_version
    if "" in lock_data.get("packages", {}):
        lock_data["packages"][""]["version"] = new_version
    lock_path.write_text(
        json.dumps(lock_data, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )

    # 6. harmonyos/AppScope/app.json5
    app_path = ROOT / "harmonyos" / "AppScope" / "app.json5"
    app_text = app_path.read_text(encoding="utf-8")
    app_text, n1 = re.subn(
        r'("versionName"\s*:\s*")([^"]+)(")',
        rf"\g<1>{new_version}\g<3>",
        app_text,
        count=1,
    )
    app_text, n2 = re.subn(
        r'("versionCode"\s*:\s*)(\d+)',
        rf"\g<1>{new_code}",
        app_text,
        count=1,
    )
    if n1 != 1 or n2 != 1:
        raise RuntimeError("Failed to update versionName/versionCode in harmonyos/AppScope/app.json5")
    app_path.write_text(app_text, encoding="utf-8", newline="\n")

    # 8. harmonyos/entry/oh-package.json5
    entry_path = ROOT / "harmonyos" / "entry" / "oh-package.json5"
    entry_text = entry_path.read_text(encoding="utf-8")
    entry_text, n = re.subn(
        r'("version"\s*:\s*")([^"]+)(")',
        rf"\g<1>{new_version}\g<3>",
        entry_text,
        count=1,
    )
    if n != 1:
        raise RuntimeError("Failed to update version in harmonyos/entry/oh-package.json5")
    entry_path.write_text(entry_text, encoding="utf-8", newline="\n")

    # 9. harmonyos/entry/src/main/cpp/types/libarcshell_ohos/oh-package.json5
    napi_oh_path = (
        ROOT
        / "harmonyos"
        / "entry"
        / "src"
        / "main"
        / "cpp"
        / "types"
        / "libarcshell_ohos"
        / "oh-package.json5"
    )
    napi_oh_text = napi_oh_path.read_text(encoding="utf-8")
    napi_oh_text, n = re.subn(
        r'("version"\s*:\s*")([^"]+)(")',
        rf"\g<1>{new_version}\g<3>",
        napi_oh_text,
        count=1,
    )
    if n != 1:
        raise RuntimeError("Failed to update version in libarcshell_ohos/oh-package.json5")
    napi_oh_path.write_text(napi_oh_text, encoding="utf-8", newline="\n")

    # 10. website/index.html
    website_path = ROOT / "website" / "index.html"
    website_text = website_path.read_text(encoding="utf-8")
    website_text, n = re.subn(
        r'(<div class="pill">v)(\d+\.\d+\.\d+)(\s*·)',
        rf"\g<1>{new_version}\g<3>",
        website_text,
        count=1,
    )
    if n != 1:
        raise RuntimeError("Failed to update version pill in website/index.html")
    website_path.write_text(website_text, encoding="utf-8", newline="\n")

    print(f"Updated all 10 version files to v{new_version} (HarmonyOS versionCode={new_code}).")
    return check_versions()


def main() -> int:
    parser = argparse.ArgumentParser(description="Synchronize ArcShell version across all targets.")
    parser.add_argument("version", nargs="?", help="New semantic version (e.g. 0.4.4)")
    parser.add_argument("--check", action="store_true", help="Verify all version files are in sync")
    args = parser.parse_args()

    if args.check or not args.version:
        return check_versions()
    return write_versions(args.version)


if __name__ == "__main__":
    sys.exit(main())
