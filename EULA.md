# ArcShell 最终用户许可协议（EULA）、升级与退款政策

> **生效日期 / Effective Date**：2026 年 12 月 7 日（December 7, 2026）  
> **版权与运营主体 / Licensor & Operator**：包头市青山区精诚科创网络科技工作室（统一社会信用代码：`92150204MA7N301753`，品牌：`FWPT.CN / ArcShell`）  
> **官方网站**：https://fwpt.cn/arcshell.html ｜ **在线协议**：https://fwpt.cn/arcshell-terms.html ｜ **隐私政策**：https://fwpt.cn/arcshell-privacy.html  
> **技术支持与商务联系**：`admin@fwpt.cn`

---

## 一、授权范围、席位与版本边界（License Scope & Seats）

1. **个人非商业免费使用（PolyForm Noncommercial 1.0.0）**  
   本软件依据 [LICENSE](./LICENSE)（PolyForm Noncommercial License 1.0.0）向个人学习、学术研究、非营利机构及严格无商业目的的个人用户免费开放源码与客户端安装包。
2. **商业授权与席位定义**  
   - 任何营利性组织或个人将本软件（含桌面端、鸿蒙端及 `arcshell-mcp` CLI）用于企业运维、研发生产、商业交付、OEM/白标集成或付费服务，须事先取得书面商业授权（见 [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)）。
   - **席位定义（Seat）**：按「具名自然人用户」计费；同一合法被授权自然人可在其本人使用的多台个人工作设备（如 Windows + macOS + 鸿蒙设备）上安装使用，但不得多人共用同一席位。企业站点授权按合同约定主体范围执行。
3. **禁止行为、转让限制与合规核查**  
   - 未经书面许可，不得出租、转售、拆解绕过商业授权校验机制、向未授权第三方共享商业授权凭证，不得删除或篡改版权标识与第三方开源声明。
   - 商业单用户授权可在持有人更换硬件设备时申请换机迁移；未经版权方书面同意，不得将授权转让给其他自然人或法人主体。
   - 对企业批量席位授权客户，版权方有权在提前 15 个自然日书面通知的前提下，要求客户就年度实际在用席位数提供书面自查确认，以保障席位合规。

---

## 二、远程运维安全责任与免责上限（Operational Risk & Liability Cap）

1. **远程主机、凭据与 AI/MCP 操作安全提示**  
   - ArcShell 是本地优先的 SSH / Telnet / SFTP / 隧道与可选本地 MCP 工具。您通过终端交互、多窗格广播、SFTP 删除/覆写、远程进程终止或外部 AI 客户端（经由 MCP）执行的任何命令与文件变更均直接作用于您主动连接的目标服务器或本地目录。
   - 您应妥善保管设备访问权限、主密库、SSH 私钥、MCP Bearer Token 及备份包口令，并在对生产服务器执行批量命令或启用 MCP 写权限前自行评估风险并做好备份。
2. **按现状提供与责任上限**  
   本软件按“现状（AS IS）”提供，不附带任何明示或默示的适销性、特定用途适用性或绝对零缺陷保证。在适用法律允许的最大范围内，版权方不对因用户误操作、命令误发、目标服务器故障、凭据保管不善或不可抗力引起的间接损失、业务中断、利润损失或数据丢失承担责任。  
   对于已购商业授权用户，版权方在本协议项下承担的累计赔偿总额上限不超过该用户就当前授权周期实际向版权方支付的授权费用。

---

## 三、升级政策与更新通道（Upgrade Policy）

- **同主版本免费升级**：同一主版本号内的缺陷修复、安全补丁与常规优化对有效商业授权用户免费提供。
- **跨主版本升级**：含 1 年升级维护期的商业授权在维护期内可免费升级至新主版本；维护期满后，已购版本仍可按对应授权条款继续使用，后续跨主版本升级享受老客户续费折扣。
- **更新通道**：桌面端支持通过国内镜像站（`fwpt.cn`）与 GitHub Releases 检查稳定版（`stable`）或预览测试版（`beta`）更新提示，企业离线环境可在设置中一键关闭更新检查；鸿蒙版通过华为应用市场官方渠道分发与更新。

---

## 四、退款政策（Refund Policy）

1. **先验后买**：本软件提供完整的非商业免费评估体验及内置交互式 Demo 环境，建议采购商业授权前在目标操作系统与受管服务器环境中充分验证兼容性。
2. **14 日质量退款保障**：自商业订单付款之日起 **14 个自然日内**，若因本软件自身重大缺陷导致在官方支持的操作系统基线上无法安装、无法启动或核心 SSH/SFTP 连接功能无法运行，且经技术支持（`admin@fwpt.cn`）核实并在 **7 个工作日内** 无法提供有效修复或可行规避方案的，您可凭订单编号与付款凭证申请 **100% 全额退款**。
3. **发票处理**：已开具发票的订单在退款前须按税务规定配合办理退票或红字冲销手续。

---

## 五、隐私保护与第三方开源声明（Privacy & Third-Party Notices）

- **隐私保护**：单机模式下，您的主机配置、密钥库、已知主机指纹、命令片段与本地日志全部保存在本地设备，**零密码/私钥上传、零遥测追踪**。桌面端仅在您主动启用“自动检查更新”时请求 `fwpt.cn` 或 GitHub Releases 的公开版本元数据；故障诊断包仅在您主动点击「导出脱敏诊断包」时于本地生成，已内置敏感字段脱敏且绝不自动上传。详情见 [隐私政策](https://fwpt.cn/arcshell-privacy.html)。
- **第三方开源组件**：本软件集成的 Rust Crates 与前端 npm 开源组件版权归各自权利人所有，完整清单见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。

---

## 六、法律适用与争议解决（Governing Law）

本协议的订立、履行、解释与争议解决均适用中华人民共和国法律。如发生争议，双方应先友好协商解决；协商不成的，提交版权方所在地（内蒙古自治区包头市青山区）有管辖权的人民法院诉讼解决。

---

## English Summary

ArcShell is developed and operated by **Baotou Qingshan Jingcheng Kechuang Network Technology Studio (FWPT.CN)** (USCC: `92150204MA7N301753`).

- **License & Seats**: Personal/academic/nonprofit noncommercial use is free under [PolyForm Noncommercial License 1.0.0](./LICENSE). Commercial, enterprise, OEM, or paid service use requires a written Commercial License ([COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)). Named-user seats cover one individual across their own devices and are non-transferable without written consent.
- **Operational Risk & Liability Cap**: SSH/Telnet commands, broadcast input, SFTP edits/deletions, and optional local MCP automation directly affect your target hosts and files. You are responsible for credentials, backups, and access controls. The software is provided "AS IS"; aggregate liability for commercial licensees is capped at the fees paid for the current term.
- **Upgrades & Refunds**: Same-major updates are free; 14-day full refund applies to verified critical defects on supported OS baselines unresolved within 7 business days.
- **Privacy & Notices**: Local-first storage with zero credential upload or telemetry; desktop update checks query only public release metadata (`fwpt.cn` / GitHub Releases) and can be disabled. Privacy Policy: https://fwpt.cn/arcshell-privacy.html. Third-party notices: [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
- **Governing Law**: Laws of the People's Republic of China. Contact: `admin@fwpt.cn`.
