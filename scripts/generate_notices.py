#!/usr/bin/env python3
"""
Generate THIRD-PARTY-NOTICES.md from Cargo.lock and package-lock.json.

Usage:
  python scripts/generate_notices.py
"""
from __future__ import annotations

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def parse_cargo_lock(path: pathlib.Path) -> list[tuple[str, str, str]]:
    text = path.read_text(encoding="utf-8")
    blocks = re.split(r"\n(?=\[\[package\]\])", text)
    items: list[tuple[str, str, str]] = []
    seen: set[tuple[str, str]] = set()
    for block in blocks:
        if "[[package]]" not in block:
            continue
        name_m = re.search(r'^name\s*=\s*"([^"]+)"', block, re.M)
        ver_m = re.search(r'^version\s*=\s*"([^"]+)"', block, re.M)
        src_m = re.search(r'^source\s*=\s*"([^"]+)"', block, re.M)
        if not name_m or not ver_m:
            continue
        name, ver = name_m.group(1), ver_m.group(1)
        if not src_m:
            continue
        key = (name, ver)
        if key in seen:
            continue
        seen.add(key)
        items.append((name, ver, f"https://crates.io/crates/{name}/{ver}"))
    items.sort(key=lambda x: (x[0].lower(), x[1]))
    return items


def parse_npm_lock(path: pathlib.Path) -> list[tuple[str, str, str]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    packages = data.get("packages", {})
    items: list[tuple[str, str, str]] = []
    seen: set[tuple[str, str]] = set()
    for pkg_path, meta in packages.items():
        if not pkg_path or not isinstance(meta, dict):
            continue
        name = meta.get("name")
        if not name:
            parts = pkg_path.split("node_modules/")
            name = parts[-1] if parts else pkg_path
        ver = str(meta.get("version", "")).strip()
        lic = meta.get("license", "See package repository")
        if isinstance(lic, dict):
            lic = lic.get("type", "See package repository")
        elif isinstance(lic, list):
            lic = " / ".join(str(x) for x in lic)
        lic = str(lic).strip() or "See package repository"
        if not name or not ver:
            continue
        key = (name, ver)
        if key in seen:
            continue
        seen.add(key)
        items.append((name, ver, lic))
    items.sort(key=lambda x: (x[0].lower(), x[1]))
    return items


def main() -> int:
    cargo_lock = ROOT / "Cargo.lock"
    npm_lock = ROOT / "package-lock.json"
    out_file = ROOT / "THIRD-PARTY-NOTICES.md"

    rust_crates = parse_cargo_lock(cargo_lock) if cargo_lock.is_file() else []
    npm_pkgs = parse_npm_lock(npm_lock) if npm_lock.is_file() else []

    lines: list[str] = [
        "# 第三方开源软件声明 / Third-Party Open-Source Notices",
        "",
        "> 本文件由 `scripts/generate_notices.py` 基于项目真实锁文件（`Cargo.lock` 与 `package-lock.json`）自动生成。",
        "> **ArcShell**（包头市青山区精诚科创网络科技工作室 · FWPT.CN）感谢下列所有开源项目作者与维护者的杰出贡献。",
        "> 所有第三方组件的著作权归其各自权利人所有，并继续遵循其原始开源许可（主要为 MIT、Apache-2.0、BSD-2-Clause、BSD-3-Clause、ISC、MPL-2.0、OpenSSL 与 Unicode-3.0）。",
        "",
        "## 一、核心框架与关键依赖声明 / Key Open-Source Foundations",
        "",
        "| 组件 / Component | 用途 / Purpose | 开源协议 / License | 项目地址 / URL |",
        "| :--- | :--- | :--- | :--- |",
        "| **Tauri v2** | 跨平台轻量级桌面应用宿主框架 | MIT / Apache-2.0 | https://tauri.app |",
        "| **russh & russh-sftp** | 纯 Rust 异步 SSHv2 与 SFTP 协议栈 | Apache-2.0 | https://crates.io/crates/russh |",
        "| **xterm.js (`@xterm/xterm`)** | 高性能终端仿真渲染引擎 | MIT | https://xtermjs.org |",
        "| **React 19 & Zustand** | 工作台前端 UI 与状态管理 | MIT | https://react.dev |",
        "| **Tailwind CSS v4 & Lucide** | 界面样式与矢量图标集 | MIT / ISC | https://tailwindcss.com |",
        "| **Tokio** | Rust 异步多线程运行时 | MIT | https://tokio.rs |",
        "| **portable-pty** | 跨平台本地终端 PTY 引擎 | MIT | https://crates.io/crates/portable-pty |",
        "| **aes-gcm / sha2 / ring / zeroize** | 加密存储、校验与敏感内存清零 | MIT / Apache-2.0 / ISC | https://crates.io/crates/aes-gcm |",
        "",
        f"## 二、前端 npm 依赖清单 ({len(npm_pkgs)} packages from `package-lock.json`)",
        "",
        "| Package | Version | License |",
        "| :--- | :--- | :--- |",
    ]
    for name, ver, lic in npm_pkgs:
        lines.append(f"| `{name}` | `{ver}` | {lic} |")

    lines.extend(
        [
            "",
            f"## 三、Rust Crates 依赖清单 ({len(rust_crates)} crates from `Cargo.lock`)",
            "",
            "> 每个 crate 的完整许可证文本与版权声明均可在其对应的 crates.io 页面及源码包中查阅；如您需离线完整许可包，请联系 `admin@fwpt.cn` 获取或使用 `cargo-about` 从本仓生成。",
            "",
            "| Crate | Version | Registry |",
            "| :--- | :--- | :--- |",
        ]
    )
    for name, ver, url in rust_crates:
        lines.append(f"| `{name}` | `{ver}` | {url} |")

    lines.append("")
    out_file.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print(f"Generated {out_file} ({len(npm_pkgs)} npm packages, {len(rust_crates)} Rust crates)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
