# ArcShell

**高颜值跨平台 SSH / Telnet 终端、SFTP 传输面板与服务器实时负载监控工作台**  
Built with **Rust + Tauri 2 + React 19 + TypeScript + Tailwind CSS v4 + xterm.js**, targeting **Windows / macOS / Linux / HarmonyOS (鸿蒙 PC · 平板 · 手机)**.

---

## 核心特性 / Key Features (v0.4.3)

- **完整 HarmonyOS 鸿蒙全端原生深度适配 (v0.4.3)**
  - **真异步无阻塞 `bridge_runtime`**：Rust 后端任务全部在 Tokio 线程池异步执行并通过独立客户端队列回推，彻底消除首次 SSH 主机指纹校验 (`TOFU`) 弹窗死锁与高速终端输出 (`cat` 大文件) 对控制事件/UI 线程的阻塞。
  - **全端响应与触控扩展键盘**：针对鸿蒙 `2in1` / `tablet` / `phone` 适配系统安全目录与自由窗口主题同步 (`setWindowSystemBarProperties`)；窄屏设备自动切换滑出式侧栏抽屉、手势返回逐层退出及横滑触控扩展键盘 (`ESC` / `TAB` / 粘滞 `CTRL`/`ALT` / `^C` / `^D` / `^Z` / 方向键 / 粘贴)，并自动隐藏无关桌面窗口按钮。
  - **鸿蒙系统能力闭环**：接入 `DocumentViewPicker` 与沙箱暂存机制（支持 Xftp 导入上传 / 导出到系统文件、私钥与 `.xsh` 选择、配置与日志导出、`onShowFileSelector`）、`pasteboard` 剪贴板读写、`startAbility` 外链跳转与 `XftpAbility` 独立 Xftp 窗口（单窗口设备自动平滑回退标签页）。

- **企业级安全、并发与稳定性深度加固 (v0.4.2)**

- **企业级安全、并发与稳定性深度加固 (v0.4.2)**
  - **加密与密钥库加固**：修复首次初始化密钥库竞态、异常 UTF-8 路径下的敏感内存清零、`known_hosts` 域名大小写归一化、`export_ssh_config` 跳板机传递导出、本地磁盘受保护根目录/符号链接防护及 Windows 保留设备名/ADS 过滤；代理凭证严格脱敏并支持独立密文/明文配置包迁移。
  - **高并发 SSH / SFTP / Telnet / MCP 生命周期**：`Handle` 无锁并发复用、每通道超时与 10 MiB 命令输出上限、SFTP 断连一键取消传输与 `.part` 原子下载、MCP HTTP 服务关闭即时中断活跃连接及 Stdio 代理超时保护。
  - **UI 细节与跨窗口一致性**：新增 `Ctrl+/` 快捷键一览弹窗、主机列表右键菜单与二次删除确认（主机/片段/SFTP/进程终止）、Light 模式图表与焦点环 WCAG 对比度优化、IME 组合输入防护及独立 Xftp 窗口实时状态同步。

- **绿色便携配置目录 & 无缝升级迁移 (`<exe_dir>/config/`)**
  - 默认优先在可执行文件同级 `config/` 目录持久化主机配置、AES-256-GCM 密钥库、命令片段、已知指纹与全局设置（可在「设置 → 外观与终端」一键查看并打开），替换升级新版后自动兼容并无损继承旧版系统目录及早期配置。
- **独立 Xftp OS 窗口 + 全屏双栏工作区 (`/?mode=xftp`)**
  - 支持将 **Xftp 双栏文件传输** 从主窗口标签页进一步弹窗为 **独立桌面窗口**（仍与主终端窗口实时共享活跃 SSH 会话，支持顶部工具栏、Tab 右键菜单、`Alt+F` 与 `Ctrl+K` 命令面板开启），并修复窄侧栏 SFTP 目录树排版与按钮截断，全局去除浏览器无关右键菜单（保留输入框原生复制粘贴）。
- **全面配置导出与跨机迁移（OpenSSH / Xshell `.xsh` / AES-256-GCM 全量备份）**
  - 在「设置 → 备份与迁移」及标签页右键菜单中支持一键导出 **OpenSSH `~/.ssh/config`**（支持全部已保存主机或当前活跃 SSH 会话）、**Xshell `.xsh`** 会话文件，以及可选 **AES-256-GCM 口令加密（含全部密码与私钥）** 的 `.arcshell.json` 全量迁移包。
- **全新默认明亮外观 (Nordic Paper Light Mode Default)**
  - 默认以清爽通透的 **Nordic Paper** 明亮主题搭配 **Nord Light** 终端配色启动（无黑屏闪烁），并在顶栏快捷按钮及全局设置中无缝切换 **Nordic Paper / Obsidian Slate / Midnight Amber** 三套主题。
- **全屏工作区级 Xftp 双栏文件传输管理器 (`XftpWorkspace`, `Alt+F`)**
  - **独立全屏标签工作区**：支持顶栏 `Xftp 传输`、侧栏按钮、终端窗格右上角按钮、Tab 右键菜单及 `Ctrl+K` 命令面板一键打开，左右双栏可调分栏占比，彻底告别窄侧栏小框限制。
  - **完整 Xftp 专业体验**：左侧本地计算机（盘符/桌面/下载/主目录快捷切换、`mkdir`/`rename`/`delete`、多选、面包屑+可编辑路径栏）对照右侧远程 SFTP 服务器（书签导航、在线编辑、`chmod`、打包/解压、终端 `cd`）；内置 **同步浏览 (Sync Browse)**、**目录对比 (Compare Dirs：自动识别仅本地/仅远端/较新/大小差异并一键同步差异)**、键盘导航 (`Enter`/`Backspace`/`F2`/`F5`/`Delete`/`Ctrl+A`) 与底部 **可调高传输队列 + 操作日志 Dock**。
- **内置 AI / MCP 大模型调用接口 (`Model Context Protocol`)**
  - **本地回环 Streamable HTTP MCP 服务端**（默认 `127.0.0.1:17890/mcp` + 64 位 CSPRNG Bearer Token 恒定时间鉴权）+ **独立 Stdio 桥接/无头 CLI `arcshell-mcp`**（共享 AES-256-GCM 密库与已知主机指纹库，优先复用运行中的桌面端进程及实时 UI 传输队列）。
  - **预留 15 项大模型工具 + 3 类资源**：`list_hosts` / `list_sessions` / `ssh_connect` / `ssh_disconnect` / `ssh_exec` / `ssh_exec_script`（通过 stdin 稳定流式执行多行脚本与本地脚本文件）/ `list_snippets` / `run_snippet` / `sftp_list_dir` / `sftp_read_file` / `sftp_write_file` / `sftp_upload` / `sftp_download` / `sftp_manage` / `server_telemetry`，在设置窗 **AI / MCP 接口** 标签页内一键复制 Claude Desktop / Antigravity / Cursor 客户端配置并实时审计调用日志。

- **Xshell 级多会话效率工具栏 (Compose Bar & Quick Command Bar)**
  - **撰写栏 (`ComposeBar`, `Alt+C`)**：支持多行命令草稿、目标作用域一键切换（`当前窗格` / `当前标签分屏` / `全部会话` 含高危指令二次确认防误操作）、可检索并可清空的命令历史弹层（最多 200 条去重持久化）及一键「存为片段」。
  - **快捷命令栏 (`QuickCommandBar`, `Alt+Q`)**：单行横向滚动运维胶囊，支持分类筛选（默认 `★ 收藏`）、当前/全部会话作用域切换与一键新增片段（收纳抽屉状态下亦可独立弹出变量与编辑弹窗）。
- **实时关键字高亮引擎与目录联动 (TUI-Safe Highlighting & Follow CWD)**
  - 完整保留与跨分片拼接终端 CSI/OSC/ESC 控制序列，进入 `vim`/`htop`/`top` 等备用屏幕 (`\x1b[?1049h`) 时自动暂停着色以避免 TUI 错位；内置 5 条 DevOps 默认规则，支持设置弹窗内自由增删改与一键恢复默认。
  - **终端 -> SFTP 自动目录联动 (`Follow CWD`)**：终端执行 `cd`（支持 OSC-7 与标准 POSIX 提示符）自动同步左侧 SFTP 目录树定位（可在 SFTP 顶栏开关）。
- **全套 SSH 端口转发隧道 (`-L` / `-R` / `-D` SOCKS5)**
  - 支持 **本地转发 (`-L`)**、**远程转发 (`-R` / `tcpip_forward`，支持服务端自动分配临时端口 `0`)** 与 **动态 SOCKS5 代理 (`-D`, RFC 1928)**，支持主机级 `autoTunnels` 连接/重连后自动拉起，实时展示活跃连接数与 RX/TX 流量统计。
- **用户密钥管理器与一键部署 (`Key Manager` & `ssh-copy-id`)**
  - 内置密钥生成与管理弹窗：支持生成 **Ed25519 / RSA-2048 / RSA-4096** OpenSSH 密钥对（可选口令加密与注释）、扫描 `~/.ssh` 与应用托管目录、自动展开 `~/.ssh/...` 路径并探测默认公钥、二次确认与安全边界校验删除，以及 **一键部署公钥到当前会话 (`ssh-copy-id`)**。
- **多协议、代理、Xshell 会话迁移与分组管理**
  - 原生支持 **SSH + Telnet (RFC 854/855/1073 NAWS)** 协议、**HTTP CONNECT / SOCKS5 代理**（编辑主机未改代理时保留已加密账密并支持清空）、自定义 `TERM` 类型与连接后自动执行 **启动命令 (`startupCommand`)**，并可选开启 **SSH 意外断线自动退避重连**（最多 3 次）。
  - 支持 **`.xsh` (Xshell UTF-16LE / UTF-8 INI) 多文件导入**、`~/.ssh/config` 导入、主机 JSON 导入/导出（默认脱敏）、主机克隆与 **一键连接整组**。
- **多标签树状分屏、终端防护与快捷键体系**
  - 支持左右/上下任意嵌套递归分屏、拖拽调节比例、单窗格全屏最大化、输出搜索 (`Ctrl+F`)、选中自动复制 (`Copy on Select`)、**多行粘贴安全确认弹窗**、**锁定终端输入 (`Alt+L`)**、清屏清空缓冲 (`term.clear()`) 与终端重置 (`term.reset()`)。
  - 标签右键菜单：`复制会话`、`重新连接`、`重命名标签`、`切换全标签广播`、`关闭其他/右侧/全部标签`。
  - 全局快捷键：`Ctrl+K` 命令面板（支持上下键选择与回车执行）、`Alt+1..9` 切换标签、`Alt+N` / `Ctrl+Shift+T` 新建主机、`Ctrl+Tab` / `Ctrl+Shift+Tab` 轮切标签、`Alt+C` 撰写栏、`Alt+Q` 快捷命令栏、`Alt+L` 锁定输入。
- **左侧 SFTP 目录树与高性能并发传输**
  - 懒加载目录树（支持符号链接目录目标识别、掉线自动重建 SFTP 通道、Windows/POSIX 双栏本地上级路径解析）、OS 原生拖拽上传、256KB 流式 3 路并发队列、在线编辑 (`Ctrl+S`、未保存退出提醒与 `Tab` 缩进)、`chmod`、`复制远端路径` 与 **`打包 .tar.gz` / `解压归档`**（严格 POSIX 单引号转义）。
- **服务器负载仪表盘 & 监听端口排查 (Live Telemetry & Ports)**
  - 底部 34px 常驻监控条 + 全景大盘（CPU 多核、内存/Swap、磁盘、网卡 RX/TX、Top 进程 `SIGTERM`），新增 **监听端口 (`Ports`)** 标签页（`ss`/`netstat` 自动解析）与一键排障指令。
- **企业级安全与可靠性加固 (Security & Reliability)**
  - **AES-256-GCM + `zeroize`**：密码、私钥 PEM、口令与代理 URL 加密落盘并在释放时内存清零。
  - **严格 TOFU 与并发弹窗队列**：支持多主机并发连接时的指纹校验队列（`待确认 1 / N`）及握手超时自动清理；本地 PTY 关闭/退出时自动回收子进程，桌面端启用严格 CSP 与原子落盘。

---

## 平台支持与安装包 / Supported Platforms

| 平台 (Platform) | 架构 (Arch) | 构建产物 (Artifacts) |
| :--- | :--- | :--- |
| **Windows** | `x86_64`, `aarch64` | NSIS 安装包 (`-setup.exe`), `.msi`, 便携版 `.exe` |
| **macOS** | `aarch64` (Apple Silicon), `x86_64` (Intel) | `.dmg`, `.app.tar.gz` |
| **Linux** | `x86_64`, `aarch64` | `.deb`, `.rpm`, `.AppImage` |
| **HarmonyOS (鸿蒙 PC / 平板 / 手机)** | `aarch64` (`2in1` / `tablet` / `default`) | `.hap` (ArkTS + ArkWeb + `libarcshell_ohos.so` N-API Rust 核心) |

---

## 本地开发与打包 / Local Development & Build

### 1. 环境要求
- **Node.js** >= 20
- **Rust** >= 1.89 (`rustc`, `cargo`)
- Linux 需安装：`libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`

### 2. 开发调试
```bash
npm install
npm run tauri dev
```

### 3. 本地编译与打包 (Windows)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-local.ps1
```
编译产物自动输出至 `release-local/` 目录（含 `ArcShell.exe`、`arcshell-mcp.exe` 与 NSIS 安装包 `ArcShell_0.4.3_x64-setup.exe`）。

### 4. GitHub Actions 自动多平台编译发布
推送语义化标签即可自动触发 Windows (x64/ARM64)、macOS (Apple Silicon/Intel)、Linux (x64/ARM64) 全平台包、`arcshell-mcp` CLI 可执行文件与鸿蒙全端 (`.hap`) 编译并发布到 GitHub Releases：
```bash
git tag v0.4.3
git push origin v0.4.3
```

---

## 📄 开源协议与商业授权 / License

> Required Notice: Copyright (c) 2026 FWPT.CN (wmsir) (https://fwpt.cn)

本项目采用 **「源码可见 · 禁止商用 + 商业授权 / 收益分成」** 双协议模式：

- **非商业使用**：源码基于 [PolyForm Noncommercial License 1.0.0](./LICENSE) 开放，允许个人学习、研究与非商业自用，**严禁任何未经授权的商业使用、商用分发、SaaS 托管或广告/内购/订阅变现**。
- **商业授权与分成合作**：如需商用部署、二次开发变现或游戏/产品联运，请先查阅 [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md) 并联系版权方 **FWPT.CN (wmsir)** 取得书面商业授权或签署收益分成合作协议（邮箱：`admin@fwpt.cn` ｜ 官网：https://fwpt.cn）。
