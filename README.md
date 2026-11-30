# ArcShell

**高颜值跨平台 SSH 终端、SFTP 传输面板与服务器实时负载监控工作台**  
Built with **Rust + Tauri 2 + React 19 + TypeScript + Tailwind CSS v4 + xterm.js**, targeting **Windows / macOS / Linux / HarmonyOS PC (鸿蒙 PC)**.

---

## 核心特性 / Key Features (v0.2.0)

- **多标签树状分屏、集群广播与会话审计 (Multi-Tab Tree Splits, Broadcast & Audit)**
  - 支持左右 / 上下任意嵌套递归分屏、拖拽调节比例、单窗格全屏最大化、输出搜索 (`Ctrl+F`)、字体缩放 (`Ctrl+=` / `Ctrl+-` / `Ctrl+0`) 与终端复制粘贴 (`Ctrl+Shift+C` / `Ctrl+Shift+V` 及可选右键快捷复制粘贴)。
  - 同一连接通过 SSH Channel 多路复用瞬间派生新终端窗格，断线支持一键 **Reconnect** 原位重连。
  - 一键开启 **集群广播模式 (Broadcast)**，键盘输入与命令片段同步发送至当前标签所有分屏。
  - **会话审计录制 (Rec)**：支持单窗格实时 ANSI 清洗录制与 `.log` 文件导出。
  - **12ms / 16KB 合并 Base64 终端 IPC**：高吞吐下（如 `cat` 大文件或实时日志）仍保持 UI 丝滑无卡顿。
- **SSH 本地端口转发隧道 (`-L` Local Port Forwarding)**
  - 基于 `russh` `direct-tcpip` 实现真实多路复用本地端口转发，支持别名管理、活跃连接数与实时 RX/TX 字节统计，会话断开自动清理监听器。
- **左侧 SFTP 目录树与高性能并发传输 (SFTP Tree & Concurrent Queue)**
  - 左侧远程目录树懒加载展开、文件名即时过滤、`cd` 一键同步终端工作目录、隐藏文件切换、权限编辑 (`chmod`)、远程文本文件在线编辑 (`Ctrl+S` 直存)。
  - **OS 原生拖拽上传 & 内部移动/下载**：从系统资源管理器/Finder 直接拖入文件或文件夹至精确节点。
  - **256KB 流式并发队列**：支持最大 3 路并发后台非阻塞传输、实时进度/速率 `MB/s` 及即时中途取消 (`Cancel`)。
- **服务器负载仪表盘 (Live Server Telemetry)**
  - 底部常驻 34px 实时监控条（CPU % + Sparkline、内存占用、磁盘 `/`、网卡 RX/TX、Load Avg、RTT 延迟），支持页面隐藏/断连自动降载暂停采样。
  - 一键展开全景负载大盘：CPU 多核条形图、60 点面积折线图、内存/Swap 分布、磁盘挂载点与可搜索的 Top 进程表（支持安全 `SIGTERM` 结束进程）。
- **命令片段与 JSON 导入导出 (Snippets & Portable Sync)**
  - 内置 Docker / Kubernetes / Systemd / Nginx / 网络排查 / 磁盘清理等运维高频片段。
  - 支持 `{{var:default}}` 动态参数模板与 **JSON 导入/导出**（合并或覆盖同步）。
- **内置交互式演示服务器 (Demo Sandbox) & 本地终端**
  - 无需真实服务器即可通过 **Demo** 按钮完整验收终端、端口转发、SFTP 目录树拖拽编辑、分屏与实时负载大盘。
  - 原生本地 PTY 终端（Windows PowerShell / macOS & Linux Shell）。
- **企业级安全加固 (Security Hardening)**
  - **凭证加密与内存清零**：密码、私钥 PEM、口令均采用本地 **AES-256-GCM** 加密存储；主密钥与敏感内存字段集成 `zeroize` 离开作用域自动清零。
  - **严格 TOFU 主机指纹校验**：默认关闭自动信任未知主机密钥 (`autoAcceptUnknownHostKey = false`)，首次连接及指纹变更均弹窗强校验，并在设置中提供 **Known Hosts** 查看与一键吊销。
  - **SFTP 防路径穿越 (Zip-Slip Guard)**：严格校验远程与本地路径，拦截 `..` / NUL / 反斜杠逃逸、禁止删除根目录 `/`、递归深度限制 (`64`) 与符号链接环路防护。
  - **原子落盘 & 严格 CSP**：配置与凭证库采用临时文件 `sync_all` + 原子重命名写入；桌面端启用严格 Content-Security-Policy。
  - 支持 `~/.ssh/config` 一键导入及 `ProxyJump` 跳板机隧道转发。

---

## 平台支持与安装包 / Supported Platforms

| 平台 (Platform) | 架构 (Arch) | 构建产物 (Artifacts) |
| :--- | :--- | :--- |
| **Windows** | `x86_64`, `aarch64` | NSIS 安装包 (`-setup.exe`), `.msi`, 便携版 `.exe` |
| **macOS** | `aarch64` (Apple Silicon), `x86_64` (Intel) | `.dmg`, `.app.tar.gz` |
| **Linux** | `x86_64`, `aarch64` | `.deb`, `.rpm`, `.AppImage` |
| **HarmonyOS PC (鸿蒙 PC)** | `aarch64` (`2in1`) | `.hap` (ArkTS + ArkWeb + `libarcshell_ohos.so` N-API Rust 核心) |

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
编译产物自动输出至 `release-local/` 目录（含 `ArcShell.exe` 与 NSIS 安装包 `ArcShell_0.2.0_x64-setup.exe`）。

### 4. GitHub Actions 自动多平台编译发布
推送语义化标签即可自动触发 Windows (x64/ARM64)、macOS (Apple Silicon/Intel)、Linux (x64/ARM64) 与鸿蒙 PC (`.hap`) 全平台编译并发布到 GitHub Releases：
```bash
git tag v0.2.0
git push origin v0.2.0
```
