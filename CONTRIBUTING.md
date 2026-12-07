# Contributing to ArcShell / 参与贡献指南

感谢关注 **ArcShell**！在提交 Issue 或 Pull Request 之前，请先花 2 分钟阅读以下规范。

## 1. 贡献者许可协议（CLA）
ArcShell 采用 **PolyForm Noncommercial 1.0.0 + 商业授权** 双协议模式。所有外部代码与文档贡献者须先阅读并同意 [CLA.md](./CLA.md)，并在首次 PR 描述中包含：
```text
I have read and agree to the ArcShell Contributor License Agreement (CLA.md).
```

## 2. 第三方依赖合规（严禁引入传染性 Copyleft 许可）
- Rust 依赖与前端 npm 依赖仅允许使用宽松或弱著佐权许可（如 `MIT`、`Apache-2.0`、`BSD-2-Clause`、`BSD-3-Clause`、`ISC`、`MPL-2.0`、`Zlib`、`Unicode-3.0`）。
- 严禁引入 `GPL` / `AGPL` / `LGPL` 依赖（CI 通过 `deny.toml` 自动拦截）。
- 增删依赖后，请运行 `python scripts/generate_notices.py` 更新 `THIRD-PARTY-NOTICES.md`。

## 3. 提交前本地检查
```bash
# 版本号一致性检查
python scripts/bump_version.py --check

# 前端单元测试与类型检查
npm test
npx tsc --noEmit

# Rust 单元测试与 Clippy 严格检查
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

## 4. 安全漏洞报告
如发现安全隐患，请勿通过公开 Issue 披露，请按 [SECURITY.md](./SECURITY.md) 指引私密报告至 `admin@fwpt.cn`。
