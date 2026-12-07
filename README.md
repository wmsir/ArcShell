# ArcShell

**高颜值跨平台 SSH / Telnet 终端、SFTP 双栏文件传输与服务器实时负载监控工作台**  
Built with **Rust + Tauri 2 + React 19 + TypeScript + Tailwind CSS v4 + xterm.js**, targeting **Windows / macOS / Linux / HarmonyOS (鸿蒙 PC · 平板 · 手机)**.

> 版权与运营主体：**包头市青山区精诚科创网络科技工作室（FWPT.CN）** ｜ 官网：https://fwpt.cn/arcshell.html ｜ 隐私政策：https://fwpt.cn/arcshell-privacy.html ｜ 许可协议：[EULA.md](./EULA.md) / [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)

---

## 核心特性 / Key Features (v0.4.4)

- **安全可控的 AI / MCP 运维引擎与多宿主官方插件包 (v0.4.4)**
  - **零凭据暴露 + 交互式审批 + SHA-256 审计链**：升级 MCP 协议至默认 `2025-06-18`（兼容 `2024-11-05` ~ `2026-07-28` 与 `server/discover`），15 个工具完整附带安全行为标注与中文短标题；执行/写操作默认触发桌面端交互式审批弹窗（120s 超时自动拒绝、`prod` 生产主机与高危命令强制单次确认），输出自动脱敏云厂商 AK/SK、JWT 与数据库连接串，全量调用持久化至防篡改 SHA-256 哈希链审计日志 `mcp_audit.jsonl`。
  - **开箱即用多宿主插件包（[`plugins/`](./plugins/README.md)）**：全部从同一份 YAML 单一数据源自动生成，共享本地 `arcshell-mcp` 安全内核——覆盖 **DeepSeek Harness (`dsh-arcshell` + `dsh-market` Format 1 索引)**、**腾讯 WorkBuddy（自定义连接器 + `arcshell-ops` 技能包 + 一键安装脚本）**、**Claude Code 插件**、**Claude Desktop `.mcpb` 扩展包** 及 **Cursor / Trae / 通义灵码 / CodeBuddy / Cline** 通用预设；另附 [`docs/mcp-reference.md`](./docs/mcp-reference.md)、[`docs/llms.txt`](./docs/llms.txt) 与跨平台 Agent Skill。
  - **Ed25519 离线商业授权机制**：内置基于 `ring` Ed25519 的离线商业授权验证与本机设备指纹展示（「关于与诊断 → 商业授权与离线激活」），支持 Pro / Team / Enterprise 站点离线授权文件导入及签发工具 `scripts/issue_license.py`。

- **完整 HarmonyOS 鸿蒙全端原生深度适配 (v0.4.3)**
  - **真异步无阻塞 `bridge_runtime`**：Rust 后端任务全部在 Tokio 线程池异步执行并通过独立客户端队列回推，彻底消除首次 SSH 主机指纹校验 (`TOFU`) 弹窗死锁与高速终端输出 (`cat` 大文件) 对控制事件/UI 线程的阻塞。
  - **全端响应与触控扩展键盘**：针对鸿蒙 `2in1` / `tablet` / `phone` 适配系统安全目录与自由窗口主题同步 (`setWindowSystemBarProperties`)；窄屏设备自动切换滑出式侧栏抽屉、手势返回逐层退出及横滑触控扩展键盘 (`ESC` / `TAB` / 粘滞 `CTRL`/`ALT` / `^C` / `^D` / `^Z` / 方向键 / 粘贴)，并自动隐藏无关桌面窗口按钮。
  - **鸿蒙系统能力闭环**：接入 `DocumentViewPicker` 与沙箱暂存机制（支持 SFTP 导入上传 / 导出到系统文件、私钥与 `.xsh` 选择、配置与诊断导出、`onShowFileSelector`）、`pasteboard` 剪贴板读写、`startAbility` 外链跳转与 `SftpAbility` 独立 SFTP 双栏窗口（单窗口设备自动平滑回退标签页）。

- **企业级安全、并发与稳定性深度加固 (v0.4.2)**
  - **加密与密钥库加固**：修复首次初始化密钥库竞态、异常 UTF-8 路径下的敏感内存清零、`known_hosts` 域名大小写归一化、`export_ssh_config` 跳板机传递导出、本地磁盘受保护根目录/符号链接防护及 Windows 保留设备名/ADS 过滤；代理凭证严格脱敏并支持独立密文/明文配置包迁移。
  - **高并发 SSH / SFTP / Telnet / MCP 生命周期**：`Handle` 无锁并发复用、每通道超时与 10 MiB 命令输出上限、SFTP 断连一键取消传输与 `.part` 原子下载、MCP HTTP 服务关闭即时中断活跃连接及 Stdio 代理超时保护。
  - **UI 细节与跨窗口一致性**：新增 `Ctrl+/` 快捷键一览弹窗、主机列表右键菜单与二次删除确认（主机/片段/SFTP/进程终止）、Light 模式图表与焦点环 WCAG 对比度优化、IME 组合输入防护及独立 SFTP 窗口实时状态同步。

- **安装版 AppData 规范存储 & 绿色便携模式无缝迁移**
  - 安装版统一将数据存储于系统标准应用目录（`cn.fwpt.arcshell`，自动无损迁移旧版 `com.arcshell.workbench` 历史配置）；绿色便携版（文件名含 `portable`、同目录放置 `.arcshell-portable` 标记或已存在 `<exe_dir>/config/`）自动持久化于可执行文件旁 `config/` 目录。
- **独立 SFTP OS 窗口 + 全屏双栏文件传输工作区 (`SftpWorkspace`, `Alt+F`, `/?mode=sftp`)**
  - 支持将 **SFTP 双栏文件传输** 从主窗口标签页进一步弹出为 **独立桌面窗口**（仍与主终端窗口实时共享活跃 SSH 会话，支持顶部工具栏、Tab 右键菜单、`Alt+F` 与 `Ctrl+K` 命令面板开启）。
  - 左侧本地计算机（盘符/桌面/下载/主目录快捷切换、`mkdir`/`rename`/`delete`、多选、面包屑+可编辑路径栏）对照右侧远程 SFTP 服务器（书签导航、在线编辑、`chmod`、打包/解压、终端 `cd`）；内置 **同步浏览 (Sync Browse)**、**目录对比 (Compare Dirs：自动识别仅本地/仅远端/较新/大小差异并一键同步差异)**、键盘导航 (`Enter`/`Backspace`/`F2`/`F5`/`Delete`/`Ctrl+A`) 与底部 **可调高传输队列 + 操作日志 Dock**。
- **全面配置导出与跨机迁移（OpenSSH / `.xsh` / AES-256-GCM 全量备份）**
  - 在「设置 → 备份与迁移」及标签页右键菜单中支持一键导出 **OpenSSH `~/.ssh/config`**（支持全部已保存主机或当前活跃 SSH 会话）、兼容 **`.xsh` (INI) 会话文件**，以及可选 **AES-256-GCM 口令加密（含全部密码与私钥）** 的 `.arcshell.json` 全量迁移包。
- **本地滚动诊断日志、崩溃捕获与脱敏诊断包**
  - 内置 `arcshell-core::diagnostics` 滚动日志（2 MiB 自动轮转）与全局 `panic` 崩溃报告落盘，自动脱敏密码、私钥 PEM、Bearer Token 与代理凭据；在「关于与诊断」弹窗一键导出纯文本脱敏诊断包或检查国内镜像 (`fwpt.cn`) / GitHub Releases 更新。
- **全新默认明亮外观 (Nordic Paper Light Mode Default)**
  - 默认以清爽通透的 **Nordic Paper** 明亮主题搭配 **Nord Light** 终端配色启动（无黑屏闪烁），并在顶栏快捷按钮及全局设置中无缝切换 **Nordic Paper / Obsidian Slate / Midnight Amber** 三套主题。
- **内置 AI / MCP 大模型调用接口 (`Model Context Protocol`)**
  - **本地回环 Streamable HTTP MCP 服务端**（默认 `127.0.0.1:17890/mcp` + 64 位 CSPRNG Bearer Token 恒定时间鉴权）+ **独立 Stdio 桥接/无头 CLI `arcshell-mcp`**（共享 AES-256-GCM 密库与已知主机指纹库，优先复用运行中的桌面端进程及实时 UI 传输队列）。
  - **预留 15 项大模型工具 + 3 类资源**：`list_hosts` / `list_sessions` / `ssh_connect` / `ssh_disconnect` / `ssh_exec` / `ssh_exec_script` / `list_snippets` / `run_snippet` / `sftp_list_dir` / `sftp_read_file` / `sftp_write_file` / `sftp_upload` / `sftp_download` / `sftp_manage` / `server_telemetry`，在设置窗 **AI / MCP 接口** 标签页内一键复制客户端配置并实时审计调用日志。
- **多会话效率工具栏 (Compose Bar & Quick Command Bar)**
  - **撰写栏 (`ComposeBar`, `Alt+C`)**：支持多行命令草稿、目标作用域一键切换（`当前窗格` / `当前标签分屏` / `全部会话` 含高危指令二次确认防误操作）、可检索并可清空的命令历史弹层（最多 200 条去重持久化）及一键「存为片段」。
  - **快捷命令栏 (`QuickCommandBar`, `Alt+Q`)**：单行横向滚动运维胶囊，支持分类筛选（默认 `★ 收藏`）、当前/全部会话作用域切换与一键新增片段。
- **实时关键字高亮引擎与目录联动 (TUI-Safe Highlighting & Follow CWD)**
  - 完整保留与跨分片拼接终端 CSI/OSC/ESC 控制序列，进入 `vim`/`htop`/`top` 等备用屏幕 (`\x1b[?1049h`) 时自动暂停着色以避免 TUI 错位；内置 5 条 DevOps 默认规则，支持设置弹窗内自由增删改与一键恢复默认。
  - **终端 -> SFTP 自动目录联动 (`Follow CWD`)**：终端执行 `cd`（支持 OSC-7 与标准 POSIX 提示符）自动同步左侧 SFTP 目录树定位。
- **全套 SSH 端口转发隧道 (`-L` / `-R` / `-D` SOCKS5) 与密钥管理器**
  - 支持本地转发 (`-L`)、远程转发 (`-R`) 与动态 SOCKS5 代理 (`-D`) 及主机级 `autoTunnels`；内置 Ed25519 / RSA 密钥生成与一键 `ssh-copy-id` 部署。
- **多协议、代理、会话迁移与分组管理**
  - 原生支持 **SSH + Telnet (RFC 854/855/1073 NAWS)** 协议、**HTTP CONNECT / SOCKS5 代理**、自定义 `TERM` 类型、启动命令与断线自动重连；支持导入 **`.xsh` (UTF-16LE / UTF-8 INI)**、`~/.ssh/config` 与脱敏主机 JSON。
- **服务器负载仪表盘 & 监听端口排查 (Live Telemetry & Ports)**
  - 底部 34px 常驻监控条 + 全景大盘（CPU 多核、内存/Swap、磁盘、网卡 RX/TX、Top 进程 `SIGTERM` 与 `Ports` 监听端口视图）。

---

## 平台支持与兼容性基线 / Supported Platforms

| 平台 (Platform) | 最低系统要求 / 基线 | 架构 (Arch) | 构建产物 (Artifacts) |
| :--- | :--- | :--- | :--- |
| **Windows** | Windows 10 (1809+) / Windows 11（需 WebView2 Runtime） | `x86_64`, `aarch64` | NSIS (`-setup.exe`), `.msi`, 便携版 `-portable.exe`, `arcshell-mcp.exe` |
| **macOS** | macOS 11.0 (Big Sur) 及以上 | `aarch64` (Apple Silicon), `x86_64` (Intel) | `.dmg`, `.app.tar.gz`, `arcshell-mcp` |
| **Linux** | Ubuntu 22.04+ / Debian 12+ (`glibc >= 2.35`, `libwebkit2gtk-4.1`) | `x86_64`, `aarch64` | `.deb`, `.rpm`, `.AppImage`, `arcshell-mcp` |
| **HarmonyOS** | HarmonyOS 5 / NEXT (API 15+) PC · 平板 · 手机 | `aarch64` (`2in1` / `tablet` / `default`) | `.hap` (ArkTS + ArkWeb + `libarcshell_ohos.so`) |

> 企业内网静默部署（MSI/NSIS/GPO/SCCM）、离线 WebView2 打包与国产信创发行版说明见 [docs/ENTERPRISE_DEPLOYMENT.md](./docs/ENTERPRISE_DEPLOYMENT.md)。

---

## 本地开发与校验 / Local Development & Verification

### 1. 环境要求
- **Node.js** >= 20
- **Rust** >= 1.89 (`rustc`, `cargo`)
- **Python** >= 3.10（用于版本同步与第三方开源声明生成）
- Linux 需安装：`libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`

### 2. 开发调试与校验
```bash
npm install
npm test
npx tsc --noEmit
python scripts/bump_version.py --check
cargo test --workspace
```

### 3. 版本号统一递增与发布
```bash
python scripts/bump_version.py 0.4.4
python scripts/generate_notices.py
# 更新 CHANGELOG.md 后推送标签触发全平台 CI/Release（带 -beta/-rc 标签自动标记为 prerelease）
git tag v0.4.4
git push origin v0.4.4
```

---

## 商业模式、开源协议与合规 / Licensing & Compliance

> Required Notice: Copyright (c) 2026 包头市青山区精诚科创网络科技工作室 (FWPT.CN) (https://fwpt.cn/arcshell.html)

本项目采用 **Open-Core + 云/企业服务（源码可见 · 非商用免费 + 商业授权）** 模式：

- **个人非商业免费**：桌面与鸿蒙单机核心源码及插件包基于 [PolyForm Noncommercial License 1.0.0](./LICENSE) 公开可见，仅限个人学习、学术研究与严格无商业目的的个人自用。
- **商业使用必须付费授权**：企业内部运维/研发使用、商业项目交付、公司团队使用（含通过 DeepSeek Harness / WorkBuddy / Claude Code 等 AI 宿主调用 ArcShell MCP 插件）、商业分发、离线 Ed25519 授权及后续云同步/企业服务均**须向版权方付费购买商业授权**（参考报价：个人商业 Pro ¥199/年、团队版 ¥499/席位/年、企业离线站点按需报价），详见 [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md) 与 [EULA.md](./EULA.md)，采购联系 `admin@fwpt.cn`。
- **外部贡献**：提交 PR 前请先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [CLA.md](./CLA.md)。
- **安全漏洞披露**：请勿公开披露未修复漏洞，详见 [SECURITY.md](./SECURITY.md) 并联系 `admin@fwpt.cn`。
- **第三方开源声明**：完整依赖与许可清单见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
- **商标声明**：本文档及软件导入/导出功能中提及的第三方文件格式或软件名称（如 OpenSSH、`.xsh` / Xshell 等）其商标及知识产权归各自权利人所有，仅用于客观说明会话文件格式兼容与迁移能力，不代表任何关联或背书。
