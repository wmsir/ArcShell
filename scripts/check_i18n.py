#!/usr/bin/env python3
"""ArcShell 17-Locale i18n & NSIS Installer Compliance Validator.

Checks:
1. All 17 canonical locale JSON files exist under --locales-dir.
2. 100% recursive key parity, array-length parity, and non-empty strings vs en.json.
3. 100% placeholder parity ({var} / {{var}}) across all 17 locales.
4. Zero CJK Han character leaks in non-Chinese/non-Japanese locales.
5. Optional --tauri-conf validation: displayLanguageSelector=true, English first
   (fallback), all 18 NSIS language IDs (17 locales + pt-BR/pt-PT), and custom
   language files for Hindi and Indonesian.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

CANONICAL_LOCALES = [
    "en",
    "zh-CN",
    "zh-TW",
    "de",
    "ja",
    "hi",
    "fr",
    "ru",
    "it",
    "pt",
    "ko",
    "es",
    "tr",
    "id",
    "nl",
    "ar",
    "vi",
]

HAN_ALLOWED_LOCALES = {"zh-CN", "zh-TW", "ja"}

REQUIRED_NSIS_LANGS = [
    "English",
    "SimpChinese",
    "TradChinese",
    "German",
    "Japanese",
    "Hindi",
    "French",
    "Russian",
    "Italian",
    "PortugueseBR",
    "Portuguese",
    "Korean",
    "Spanish",
    "Turkish",
    "Indonesian",
    "Dutch",
    "Arabic",
    "Vietnamese",
]

PLACEHOLDER_RE = re.compile(r"\{\{[a-zA-Z0-9_.]+\}\}|\{[a-zA-Z0-9_.]+\}")
HAN_RE = re.compile(r"[\u3400-\u9fff]")


def flatten(obj, prefix=""):
    out = {}
    if isinstance(obj, dict):
        for k, v in obj.items():
            key = f"{prefix}.{k}" if prefix else str(k)
            out.update(flatten(v, key))
    elif isinstance(obj, list):
        out[f"{prefix}.__len__"] = len(obj)
        for i, v in enumerate(obj):
            out.update(flatten(v, f"{prefix}[{i}]"))
    else:
        out[prefix] = obj
    return out


def extract_placeholders(val):
    if not isinstance(val, str):
        return []
    return sorted(PLACEHOLDER_RE.findall(val))


def validate_locales(locales_dir: Path) -> list[str]:
    errors: list[str] = []
    if not locales_dir.is_dir():
        return [f"Locales directory not found: {locales_dir}"]

    data = {}
    for loc in CANONICAL_LOCALES:
        p = locales_dir / f"{loc}.json"
        if not p.is_file():
            errors.append(f"Missing locale file: {p}")
            continue
        try:
            data[loc] = json.loads(p.read_text(encoding="utf-8"))
        except Exception as e:
            errors.append(f"Invalid JSON in {p}: {e}")

    if "en" not in data:
        return errors

    en_flat = flatten(data["en"])
    en_keys = set(en_flat.keys())

    for loc in CANONICAL_LOCALES:
        if loc not in data:
            continue
        flat = flatten(data[loc])
        keys = set(flat.keys())
        missing = sorted(en_keys - keys)
        extra = sorted(keys - en_keys)
        if missing:
            errors.append(f"[{loc}] Missing {len(missing)} keys (first 10): {missing[:10]}")
        if extra:
            errors.append(f"[{loc}] Extra {len(extra)} keys (first 10): {extra[:10]}")

        for k in sorted(en_keys & keys):
            en_v = en_flat[k]
            v = flat[k]
            if k.endswith(".__len__"):
                if en_v != v:
                    errors.append(f"[{loc}] Array length mismatch at {k}: expected {en_v}, got {v}")
                continue
            if isinstance(en_v, str):
                if not isinstance(v, str) or not v.strip():
                    errors.append(f"[{loc}] Empty or non-string value at {k}")
                    continue
                en_ph = extract_placeholders(en_v)
                loc_ph = extract_placeholders(v)
                if en_ph != loc_ph:
                    errors.append(
                        f"[{loc}] Placeholder mismatch at {k}: expected {en_ph}, got {loc_ph}"
                    )
                if loc not in HAN_ALLOWED_LOCALES and HAN_RE.search(v):
                    errors.append(f"[{loc}] Unexpected CJK Han character in value at {k}: {v!r}")
    return errors


def validate_tauri_conf(conf_path: Path) -> list[str]:
    errors: list[str] = []
    if not conf_path.is_file():
        return [f"tauri.conf.json not found: {conf_path}"]
    conf = json.loads(conf_path.read_text(encoding="utf-8"))
    nsis = conf.get("bundle", {}).get("windows", {}).get("nsis", {})
    if not nsis.get("displayLanguageSelector", False):
        errors.append(f"{conf_path}: nsis.displayLanguageSelector must be true")
    langs = nsis.get("languages", [])
    if not langs or langs[0] != "English":
        errors.append(f"{conf_path}: nsis.languages must start with 'English' as fallback")
    missing_langs = [l for l in REQUIRED_NSIS_LANGS if l not in langs]
    if missing_langs:
        errors.append(f"{conf_path}: missing NSIS languages: {missing_langs}")
    custom = nsis.get("customLanguageFiles", {})
    for req in ("Hindi", "Indonesian"):
        rel = custom.get(req)
        if not rel:
            errors.append(f"{conf_path}: missing customLanguageFiles.{req}")
        else:
            fp = (conf_path.parent / rel).resolve()
            if not fp.is_file():
                errors.append(f"{conf_path}: customLanguageFiles.{req} target not found: {fp}")
    hooks = nsis.get("installerHooks")
    if not hooks:
        errors.append(f"{conf_path}: missing nsis.installerHooks for InstallLocale handoff")
    else:
        hp = (conf_path.parent / hooks).resolve()
        if not hp.is_file():
            errors.append(f"{conf_path}: installerHooks target not found: {hp}")
        elif "InstallLocale" not in hp.read_text(encoding="utf-8", errors="ignore"):
            errors.append(f"{conf_path}: installerHooks does not write InstallLocale registry value")
    return errors


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--locales-dir",
        default=str(root / "src" / "i18n" / "locales"),
        help="Path to locales/*.json directory",
    )
    ap.add_argument("--tauri-conf", help="Optional path to src-tauri/tauri.conf.json")
    args = ap.parse_args()

    errors = validate_locales(Path(args.locales_dir))
    if args.tauri_conf:
        errors.extend(validate_tauri_conf(Path(args.tauri_conf)))

    if errors:
        print(f"FAIL ({len(errors)} issues):")
        for e in errors:
            print("  -", e)
        return 1
    en_count = len(
        [
            k
            for k in flatten(
                json.loads((Path(args.locales_dir) / "en.json").read_text(encoding="utf-8"))
            )
            if not k.endswith(".__len__")
        ]
    )
    print(
        f"OK: 17/17 locales validated ({en_count} keys each, 100% key, placeholder & non-CJK hygiene parity)"
        + (f" + NSIS 17-lang verified ({args.tauri_conf})" if args.tauri_conf else "")
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
