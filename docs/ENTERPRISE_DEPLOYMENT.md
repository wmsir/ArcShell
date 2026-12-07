# ArcShell 企业内网与批量部署指南

> 适用对象：企业 IT 运维管理员、安全团队、内网/离线机房部署负责人  
> 版权与商业授权支持：包头市青山区精诚科创网络科技工作室（FWPT.CN）｜`admin@fwpt.cn` ｜ https://fwpt.cn/arcshell.html

---

## 一、Windows 静默安装与批量分发（MSI / NSIS / GPO / SCCM）

### 1. 企业 MSI 安装包（推荐用于 AD GPO / SCCM / Intune）
ArcShell Release 产物中包含标准 Windows Installer `.msi` 安装包，支持全静默安装与全机器部署：

```powershell
# 全机器静默安装（写入 Program Files，所有用户可用，不弹出交互窗口，不自动重启）
msiexec /i "ArcShell_0.4.3_x64_en-US.msi" /qn ALLUSERS=1 /norestart /l*v "%TEMP%\arcshell-install.log"

# 静默卸载
msiexec /x "ArcShell_0.4.3_x64_en-US.msi" /qn /norestart
```

- 安装版的数据目录固定落在各用户独立的系统 AppData 目录（`%APPDATA%\cn.fwpt.arcshell\`），不会污染安装目录，升级或卸载时不会丢失已保存的主机与密库。
- 首次启动升级时，若检测到旧版本 `%APPDATA%\com.arcshell.workbench\`，会自动无损迁移至 `%APPDATA%\cn.fwpt.arcshell\`。

### 2. Windows NSIS 安装包（双模式）
`ArcShell_<version>_x64-setup.exe` 开启 `installMode: "both"`，支持交互式选择「仅当前用户 / 所有用户」或命令行静默安装：

```powershell
# 静默安装给所有用户（需管理员权限）
.\ArcShell_0.4.3_x64-setup.exe /S /allusers

# 静默安装给当前用户
.\ArcShell_0.4.3_x64-setup.exe /S /currentuser
```

---

## 二、纯离线 / 物理隔离内网的 WebView2 Runtime 准备

Windows 11 默认已预装 Microsoft Edge WebView2 Runtime；对于未预装 WebView2 的 **Windows 10 / Windows Server 2019/2022 离线内网终端**，提供两种方案：

1. **方案 A（推荐）**：通过 GPO/SCCM 先静默部署微软官方 **Evergreen Standalone Installer (x64)**：
   ```powershell
   .\MicrosoftEdgeWebView2RuntimeInstallerX64.exe /silent /install
   ```
   随后正常分发 ArcShell `.msi` 或 `-setup.exe`。
2. **方案 B（单包离线安装器）**：在 GitHub Actions (`workflow_dispatch`) 勾选 `include_offline_installer`，或使用仓库内置覆盖配置 `src-tauri/tauri.enterprise-offline.conf.json` 生成自带完整离线 WebView2 安装器的单包。

---

## 三、绿色便携模式与内网零外联配置

1. **绿色便携分发**：
   - 使用文件名包含 `portable` 的单文件包（如 `ArcShell-0.4.3-windows-x64-portable.exe`），或在 `ArcShell.exe` 同目录放置空文件 `.arcshell-portable`。
   - 所有配置与本地日志将自动保存在可执行文件旁 `config/` 目录，不写入 `%APPDATA%`。
   - 兼容升级：若同目录已存在旧版 `config/`（含 `.vault.key`、`hosts.json` 或 `settings.json`），将自动沿用便携目录。
2. **完全禁用版本检查外联（物理隔离机房推荐）**：
   - 在首次启动隐私提示中关闭「桌面端自动检查更新」，或在 `settings.json` 中预设：
     ```json
     {
       "checkUpdates": false,
       "privacyConsentAccepted": true,
       "privacyConsentVersion": "2026-12-07"
     }
     ```
   - 关闭后，除用户主动发起的 SSH/Telnet/SFTP 目标连接外，ArcShell **零任何外网请求**。

---

## 四、多平台兼容性与国产信创说明

| 平台 | 官方支持基线 | 备注 |
| :--- | :--- | :--- |
| **Windows** | Windows 10 1809+ / Windows 11 (`x64` / `arm64`) | 需 WebView2 Runtime |
| **macOS** | macOS 11.0 (Big Sur)+ (`arm64` / `x64`) | 未签名社区版首次打开需 `xattr -cr /Applications/ArcShell.app` |
| **Linux** | Ubuntu 22.04+ / Debian 12+ (`x64` / `arm64`) | 需 `glibc >= 2.35` 与 `libwebkit2gtk-4.1` |
| **HarmonyOS** | HarmonyOS 5 / NEXT (API 15+) (`arm64`) | 支持 PC (2in1) / 平板 / 手机 |
| **国产信创** | 统信 UOS / 银河麒麟（新内核版） | 存量 UOS 20 / 麒麟 V10（旧 `glibc`/`webkit2gtk-4.0`）及龙芯 `LoongArch64`、鲲鹏/飞腾互认证属于企业定制交付项，请联系 `admin@fwpt.cn` |

---

## 五、本地诊断日志与故障排查

- 所有本地日志与崩溃记录存放在 `<data_dir>/logs/`（`arcshell.log`、`arcshell.log.1` 与 `crash-*.log`），自动脱敏密码、私钥 PEM、Bearer Token 与代理凭据。
- 可在应用右上角「关于与诊断」弹窗点击 **导出脱敏诊断包**，人工核查后发送至 `admin@fwpt.cn` 协助排查。

> **商业授权提示**：将 ArcShell 及 `arcshell-mcp` CLI 用于企业内部运维/研发生产、批量分发或商业交付，须事先取得书面商业授权，详见 [COMMERCIAL-LICENSE.md](../COMMERCIAL-LICENSE.md)。
