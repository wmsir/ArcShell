# ArcShell MCP 商业化架构与分阶段落地规范

> **版本**：v1.0（2026-12-07）  
> **定位**：卖的不是“让 AI 执行 SSH 命令”，而是 **「让 AI 安全、可控、可追溯地操作服务器」**。  
> **版权与运营主体**：包头市青山区精诚科创网络科技工作室（FWPT.CN）

---

## 一、核心商业定位与 MCP 的三大角色

纯 SSH MCP 执行器（如 MIT 开源项目）与本地 Agent 直接调用 `ssh` 已经免费普及。ArcShell MCP 的商业壁垒集中在四件开源工具与裸 `ssh` 做不好的事：

1. **凭据零暴露（Credential Isolation）**：AI 仅见主机别名与分组标签，密码、私钥与代理账密永不进入模型上下文。
2. **人在回路护栏（Human-in-the-Loop Guardrails）**：命令解析与风险分级，高危命令与生产主机变更前必须人工确认，写操作可回滚。
3. **防篡改全链路审计（Tamper-Evident Audit）**：记录 AI 客户端身份（`clientInfo`）、目标主机、工具参数、策略判定、审批范围与耗时，通过 SHA-256 哈希链落盘并支持 CSV/Syslog 导出（满足《网络安全法》六个月留存合规要求）。
4. **内网穿透与托管能力（Cloud Relay & Enterprise Governance）**：让云端 AI（网页版 Claude/ChatGPT、百炼、Dify/Coze）安全访问受控内网主机，并支持团队 IM 审批（企业微信/钉钉/飞书）与私有化 AI 运维网关。

在 ArcShell 商业体系中，MCP 承担三个角色：
- **获客入口**：上架官方 MCP Registry、Smithery、mcp.so 与魔搭 MCP 广场，开发者为连接服务器安装 ArcShell 后转化为日常终端用户。
- **Pro / 团队版核心卖点**：安全策略矩阵、人工审批、输出脱敏与防篡改审计。
- **防 Fork 的服务端经常性收入**：云中继（`https://mcp.fwpt.cn`）、团队审批编排与托管 AI 额度均经由服务端计量，无法通过本地改源码绕过。

---

## 二、产品分层与定价规划（待前 100 名付费用户验证）

| 版本 | 目标人群 | MCP 核心能力 | 收费模式 |
| :--- | :--- | :--- | :--- |
| **免费版** | 个人开发者 | 仅本机 MCP；只读工具不限量；执行/写操作默认每次人工确认；本地哈希链审计保留 7 天 | `¥0`（获客与口碑） |
| **Pro 版** | 个人运维/开发者 | 按主机/分组策略（允许/询问/只读/拒绝）、高危命令分级与自动批准规则、输出敏感凭据脱敏、写前自动备份回滚、多主机批量执行、审计永久留存与回放、Runbook 运维手册包 | `¥199–299 / 年` |
| **云中继（Relay）** | 使用云端 AI 的个人/小团队 | 远程 MCP 端点 `https://mcp.fwpt.cn/u/<id>` + OAuth 2.1（复用 FWPT OneID 2.0），云端 AI 安全触达本机或内网 | 每月免费额度 + 超出按量计费（Pro 含基础额度） |
| **应用内 AI 额度** | 不想自配模型密钥的用户 | 内置 AI 运维助手（生成命令、解释报错、分析日志），复用同一套 MCP 工具与安全规则 | 自带 API Key 免费；内置额度按月订阅 |
| **团队版** | 5–50 人运维团队 | 共享主机库、统一团队策略、企业微信/钉钉/飞书 IM 审批卡片（MCP Tasks）、按成员 RBAC、集中审计 | `¥49–79 / 人 / 月` |
| **企业版 / 私有化** | 中大型企业、政企 | 私有化 AI 运维网关、SSO/LDAP/堡垒机集成、SIEM 日志对接、国产信创适配与 SLA | 年费 / 按纳管主机数报价 |

---

## 三、技术架构与代码边界

### 1. 策略引擎 Trait 解耦（公开仓可编译 + 预留闭源 Pro 注入位）
- 在公开仓库 `crates/arcshell-core/src/mcp_policy.rs` 定义统一的 `McpPolicyEvaluator` Trait 与阶段 0 免费默认实现 `DefaultMcpPolicyEngine`：
  - 外部开发者直接 `cargo test` / `cargo build` 零阻碍；
  - 后续高级商业规则引擎（时间窗口、复杂 RBAC、远程策略同步等）可通过可选 Cargo feature `--features pro-policy` 在官方发布流水线中无缝替换默认实现，不破坏任何核心调用点。
- **策略判定模型**：
  - 主机级策略：`inherit` / `ask` / `allow` / `readonly` / `deny`；
  - 默认策略：`defaultPolicy = "ask"`（所有执行与写操作默认询问，只读工具默认放行除非主机设为 `deny`）；
  - 默认禁止 AI 传入裸 `host + password` 发起未保存主机 ad-hoc 直连（`allowAdhocConnect = false`）；
  - 带 `prod` / `production` / `生产` 标签或分组的主机，任何变更/执行类工具不可静默放行，强制升级为人工审批；
  - 命令解析器按 `;`、`&&`、`||`、`|`、换行拆分复合命令，递归剥离 `sudo`、`env`、`bash -c`、`sh -c`，识别 `base64 -d | sh`、`curl | bash` 等混淆与高危模式，划分为 `critical` / `high` / `medium` / `low` 四级。

### 2. 三层人在回路审批（Human-in-the-Loop）
按优先级逐级回退：
1. **MCP `elicitation`（阶段 1）**：支持 MCP `2025-06-18+` 的客户端直接在对话中弹出确认或安全跳转 URL（亦可用于 OAuth 授权与额度升级）。
2. **ArcShell 桌面 / 鸿蒙原生审批弹窗（阶段 0 已落地）**：通过 `"mcp-approval-prompt"` 事件挂起异步调用（120s 超时自动拒绝，安全落于 `arcshell-mcp` 180s HTTP 读超时之内），支持 4 档批准范围：
   - `once`（仅本次）
   - `session`（本次会话免问此工具）
   - `host_30m`（本主机 30 分钟内免问非高危操作）
   - `command_pattern`（记住同类安全命令/操作模式，持久化到配置并可随时撤销）
3. **团队版 IM 审批卡片（阶段 3）**：通过 MCP Tasks 扩展承载长耗时审批，推送至企业微信/钉钉/飞书，超时自动拒绝。

### 3. 输出脱敏与防篡改哈希链审计
- **输出脱敏（默认开启）**：工具结果返回给大模型前，自动扫描并遮蔽 PEM 私钥块、Bearer Token、云厂商 AK/SK（`AKIA...` / `LTAI...`）、JWT、数据库连接串与常见密码字段，确保敏感数据不进大模型。
- **防篡改审计（`<data_dir>/mcp_audit.jsonl`）**：
  - 仅追加写入 JSONL，每条记录计算 `entryHash = SHA256(prevHash | timestamp | client | host | tool | risk | decision | summary | ok)`；
  - 记录 `clientInfo`（握手阶段捕获）、目标主机、工具、风险等级、策略判定、审批范围与耗时；
  - 支持哈希链完整性一键校验（`mcp_verify_audit_chain`）与 CSV 导出（`mcp_export_audit_csv`），免费版默认保留 7 天，Pro/企业版支持长期留存与回放。

### 4. 云中继与 FWPT OneID 2.0 集成（阶段 2）
- 本机桌面端或无头 `arcshell-mcp` 主动建立加密出向隧道连接至国内云中继节点（`https://mcp.fwpt.cn`），中继只做流式转发、零落盘；
- 鉴权遵循 MCP OAuth Resource Server 规范，发布 `/.well-known/oauth-protected-resource` 并直接指向现有 **FWPT OneID 2.0（`auth-center`）** 的 OIDC / OAuth 2.0 + PKCE + RS256 JWKS 基础设施，实现免第三方依赖的统一账号与计量闭环。

---

## 四、分阶段实施路线图

| 阶段 | 周期 | 核心交付 | 状态 |
| :--- | :--- | :--- | :--- |
| **阶段 0：安全底座** | 2–3 周 | `McpPolicyEvaluator` Trait、执行/写默认询问、按主机策略矩阵、默认禁止 ad-hoc 裸连、命令拆分与高危分级、桌面/鸿蒙 4 档审批弹窗、输出凭据脱敏、SHA-256 哈希链磁盘审计与 CSV 导出、主流国内外 AI 客户端一键配置 | 🚧 正在落地 |
| **阶段 1：Pro 本地能力与授权** | 1–2 个月 | Ed25519 离线商业授权校验、MCP `elicitation` 确认、写前自动远端备份回滚、`diagnose_host` 高层诊断工具与 Runbook MCP Prompts、审计回放、微信/支付宝与海外支付对接 | ⏳ 计划中 |
| **阶段 2：云中继与内置 AI** | 2–3 个月 | `https://mcp.fwpt.cn` 国内中继 + OneID 2.0 OAuth 2.1、`arcshell-mcp` 远程加密隧道、应用内 AI 助手（自带 Key 免费 + 额度包按月售卖） | ⏳ 计划中 |
| **阶段 3：团队/企业与生态分发** | 3–6 个月 | 共享主机库与 RBAC、企业微信/钉钉/飞书 IM 审批（MCP Tasks）、SIEM/堡垒机集成、私有化网关与信创适配、上架魔搭/Smithery/阿里云云市场 | ⏳ 计划中 |

---

## 五、关键运营指标与风险控管

- **核心漏斗指标**：MCP 启用率、周活调用量、审批弹窗通过率/拒绝率（通过率过高意味着规则过吵）、高危命令拦截次数、免费→Pro 转化率、云中继调用毛利、企业试用→签约周期。
- **风险底线**：
  - 高危命令黑名单只能做风险提示与强制升级，**无人值守场景必须坚持白名单 + 人工确认兜底**；
  - 严禁宣传“绝对安全”，在 [EULA.md](../EULA.md) 明确用户运维责任边界；
  - 云中继严格遵循国内节点部署、零数据留存、隐私政策透明披露，并为政企客户提供私有化部署选项。
