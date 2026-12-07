# Security Policy / 安全策略与漏洞披露

> **维护主体**：包头市青山区精诚科创网络科技工作室（FWPT.CN）  
> **安全响应邮箱**：`admin@fwpt.cn`

## 支持的安全修复版本 / Supported Versions

| 版本线 / Version | 安全更新支持状态 / Supported |
| :--- | :--- |
| `0.4.x` (当前最新主线) | ✅ 支持（优先响应与发版） |
| `< 0.4.0` | ❌ 不再维护，请升级至最新版本 |

## 如何报告安全漏洞 / Reporting a Vulnerability

**请勿通过公开 GitHub Issue、Pull Request 或社区论坛披露尚未修复的安全漏洞。**

请将漏洞详情发送至 **`admin@fwpt.cn`**（邮件标题建议包含 `[ArcShell Security]`），并在报告中尽可能提供：

1. 受影响的 ArcShell 版本号、操作系统/架构（Windows / macOS / Linux / HarmonyOS）；
2. 漏洞类型（如凭据泄露、SSH/TOFU 绕过、MCP 权限越权、路径穿越、命令注入等）与复现步骤；
3. 最小复现 PoC 或脱敏诊断日志（请勿附带真实生产服务器密码或私钥）；
4. 您建议的缓解措施或修复思路（如有）。

## 响应时间承诺 / Response Timeline

- **首次确认**：收到有效报告后 **2 个工作日内** 回复确认。
- **评估与定级**：**5 个工作日内** 完成复现与 CVSS 严重级别评估，并与报告人沟通修复时间表。
- **修复与发布**：
  - 严重/高危漏洞（如凭据明文泄露、远程代码执行、TOFU 校验绕过）：优先推出紧急安全补丁版本并更新 `CHANGELOG.md` 与 `fwpt.cn` / GitHub Releases。
  - 中/低危漏洞：纳入下一常规版本发布。
- **协调披露**：在官方补丁发布并给用户合理升级窗口后，经双方同意公开致谢（如需匿名请提前说明）。

## 安全工程基线 / Security Engineering Practices

- 本地敏感凭据（密码、私钥 PEM、私钥口令、代理账密）均使用 AES-256-GCM 加密存储并结合 `zeroize` 内存清零；
- SSH 首次连接默认强制严格 TOFU 主机指纹校验，拒绝静默接受变更指纹；
- 诊断日志与导出报告内置敏感信息脱敏（自动过滤 Bearer Token、PEM 私钥块、口令与代理 URL 凭据）；
- CI 集成 `cargo-deny` 依赖合规审计、`cargo clippy -D warnings` 静态检查与 Dependabot 依赖安全更新提醒。
