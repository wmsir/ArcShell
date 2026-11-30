# ArcShell

**高颜值跨平台 SSH 终端、SFTP 传输面板与服务器实时负载监控工作台**  
Built with **Rust + Tauri 2 + React 19 + TypeScript + Tailwind CSS v4 + xterm.js**, targeting **Windows / macOS / Linux / HarmonyOS PC (鸿蒙 PC)**.

---

## 核心特性 / Key Features

- **多标签树状分屏与集群广播 (Multi-Tab Tree Splits & Broadcast)**
  - 支持左右 / 上下任意嵌套递归分屏、拖拽调节比例、单窗格全屏最大化、输出搜索 (`Ctrl+F`)。
  - 同一连接通过 SSH Channel 多路复用瞬间派生新终端窗格，无需重复认证。
  - 一键开启 **集群广播模式 (Broadcast)**，键盘输入与命令片段同步发送至当前标签所有分屏。
- **左侧 SFTP 目录树与双向拖拽传输 (SFTP Tree & Drag-and-Drop)**
  - 左侧远程目录树懒加载展开、面包屑/路径跳转、隐藏文件切换、权限编辑 (`chmod`)、远程文本文件在线编辑 (`Ctrl+S` 直存)。
  - **OS 原生拖拽上传**：从系统资源管理器/Finder 直接拖入文件或文件夹到左侧 SFTP 目录树精确文件夹节点。
  - **拖拽移动与下载**：树节点支持内部拖拽移动，也可拖至下载区或双栏本地文件面板直接流式下载。
  - 内置实时传输队列（进度条、速率 `MB/s`、中途取消）。
- **服务器负载仪表盘 (Live Server Telemetry)**
  - 底部常驻 34px 实时监控条（CPU % + Sparkline、内存占用、磁盘 `/`、网卡 RX/TX、Load Avg、RTT 延迟）。
  - 一键展开全景负载大盘：CPU 多核条形图、60 点面积折线图、内存/Swap 分布、磁盘挂载点与可搜索的 Top 进程表（支持安全 `SIGTERM` 结束进程）。
- **命令片段一键发送 (Snippets & Variables)**
  - 内置 Docker / Kubernetes / Systemd / Nginx / 网络排查 / 磁盘清理等运维高频片段。
  - 支持 `{{var:default}}` 动态参数模板，点击即填即发，支持一键单发或集群广播。
- **内置交互式演示服务器 (Demo Sandbox) & 本地终端**
  - 无需真实服务器即可通过 **Demo** 按钮完整验收终端、SFTP 目录树拖拽编辑、分屏与实时负载大盘。
  - 原生本地 PTY 终端（Windows PowerShell / macOS & Linux Shell）。
- **凭证安全与跳板机 (Security & Bastion)**
  - 密码、私钥 PEM、口令均采用本地 **AES-256-GCM** 加密存储。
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
编译产物自动输出至 `release-local/` 目录（含 `ArcShell.exe` 与 NSIS 安装包 `ArcShell_0.1.0_x64-setup.exe`）。

### 4. GitHub Actions 自动多平台编译发布
推送语义化标签即可自动触发 Windows (x64/ARM64)、macOS (Apple Silicon/Intel)、Linux (x64/ARM64) 与鸿蒙 PC (`.hap`) 全平台编译并发布到 GitHub Releases：
```bash
git tag v0.1.0
git push origin v0.1.0
```
