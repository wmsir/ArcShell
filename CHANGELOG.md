# Changelog / 更新日志

All notable changes to **ArcShell** are documented in this file.  
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning.

---

## [Unreleased]

---

## [0.9.1] - 2026-12-16

### Performance
- **终端输出流控（背压）与续期加固**：xterm.js 未解析积压超过 2 MB 时暂停该面板后端读取，降到 512 KB 以下自动恢复；SSH、Telnet、串口、本地终端与鸿蒙端统一生效。`cat` 大文件时内存有上限、不再触发 xterm 约 50 MB 后丢数据，Ctrl+C 响应更快；后端 `PaneFlow::wait_resumed` 支持按续期重置 1.5 秒安全上限并在面板重连时自动释放暂停态，避免界面无响应卡住共享 SSH 连接上的其他面板、SFTP 与保活。
- **界面零无效重渲染**：34 个组件全面切换为 `useShallow` 按字段订阅状态库，SFTP 进度、监控采样、隧道统计等高频更新不再触发全部终端面板、侧栏与弹窗重渲染。
- **SFTP 传输进度合并与大目录提速**：运行中进度每 200 ms 合并写入一次状态库（完成 / 失败 / 暂停即时刷新）；文件列表选中查找由逐行 `Array.includes` 改为 `Set` O(1) 查找，万级文件目录全选不再卡顿。
- **终端数据热路径优化**：ZMODEM / trzsz 特征检测改用原生 `indexOf` 跳跃匹配；目录跟随仅解析输出块末尾 2 KB。

### Added & Upgraded
- **终端回滚缓冲设置**：设置 → 终端新增 **回滚缓冲行数**（1,000 – 100,000 行，默认 10,000），前端即时生效且后端持久化同步钳制边界；优化设置页四项终端参数响应式网格排版。
- **核心依赖与构建工具链全面升级（合并全部 14 个待合入 PR）**：
  - Rust 安全与核心依赖升级至 `aes-gcm 0.11.1`（零废弃 API、精简重复 RustCrypto 依赖树）、`sha2 0.11.3`、`base64 0.23.1`、`dirs 7.0.0`（桌面端与鸿蒙 N-API 同步对齐）及 `tauri-plugin-dialog 2.9.0`。
  - 前端升级至 `@tauri-apps/api 2.13.0`、`@tauri-apps/plugin-dialog 2.9.0`、`@tauri-apps/plugin-fs 2.8.0`、`lucide-react 1.87.0`、`@vitejs/plugin-react 6.3.1` 与 **Vite 8.4 + Rolldown + Oxc** 极速构建（`tests/core.test.mjs` 同步切换至原生 `rolldown`）。
  - GitHub Actions 升级至 `actions/checkout@v7`、`actions/upload-artifact@v7`、`actions/download-artifact@v8`。

### Fixed
- SFTP 传输期间关闭传输抽屉后不再被每次进度事件重新弹开（仅在任务开始或恢复时自动打开）。
- 清理 `App.tsx` 中未使用的 `pushTransferEvent` 订阅字段，完善 `resetPaneParserState` 重连流控状态复位。

---

## [0.9.0] - 2026-12-13

### Security
- **MCP 策略引擎与传输安全全面加固（P0）**：
  - 彻底封堵 Shell 词法拆解与审批绕过：支持拆解单 `&` 后台符、命令替换 `$(...)` / 反引号与进程替换 `<(...)` / `>(...)`；展开 `python/perl/ruby/node/php/pwsh/xargs/find -exec/awk system` 等间接解释器载荷；收紧「记住同类」前缀匹配禁止隐式元字符。
  - 将 `sftp_download` 升级为受审批管控的本地写盘工具（`risk: medium` / `destructiveHint: true`），自动拦截写入 `~/.ssh`、Shell 启动脚本与 Windows Startup 等敏感本地路径；`ssh_exec_script` 在读取本地脚本前前置策略校验；远端自动备份目录由共享 `/tmp` 迁移至私密 `$HOME/.arcshell-mcp-backups`（`0700`/`0600`）。
  - MCP HTTP 服务实现锁屏硬阻断（HTTP `423 Locked` + JSON-RPC `-32001`）、`Transfer-Encoding: chunked` 解码、按 `Mcp-Session-Id` 隔离客户端上下文及 RAII `PendingApprovalGuard` 防止取消调用泄漏待审状态；防篡改审计链将 `error` 纳入哈希计算（兼容 v1 历史日志）并按保留天数安全裁切重链。
- **凭据隔离、系统钥匙串与后端真实锁屏**：
  - Windows DPAPI 切换为零外部进程依赖的原生 Win32 FFI（`crypt32::CryptProtectData`），彻底消除 PowerShell 子进程弹窗与启动开销；macOS Keychain 改由 `security -i` 标准输入写入密码，杜绝 `ps` 命令行泄漏。
  - 实现 Rust 后端真实密库锁定与闲置自动锁屏校验（锁定后拦截所有敏感命令）；FWPT OneID 登录令牌改由主密库加密落盘并强制校验 OAuth `state`；脱敏导出彻底清除 `totp_secret` 与登录触发器口令；`set_app_lock_pin` / `regenerate_mcp_token` 不再向前端回传敏感明文。
  - 修复离线授权时钟回拨校验（24 小时防篡改窗口）、Windows 注册表查询隐藏控制台窗，以及 Windows 下 `local_delete` 对盘符相对路径（`C:`）与 `.`/`..` 的前置根目录保护校验。
- **隐私合规门禁与真实披露**：
  - 匿名装机统计（`fleet_telemetry`）严格受 `privacy_consent_accepted && anonymous_analytics` 双开关门控，不再采集明文计算机名（`COMPUTERNAME`/`HOSTNAME`）；更新应用内《隐私政策与信息清单 v2.2.0》与《用户协议 v1.3》完整透明披露各项可选联网能力。

### Added & Improved
- **SFTP 传输、ZMODEM、串口与 AI 运维引擎升级**：
  - SFTP 新增真正跨并发共享的 **全局令牌桶限速**、传输任务 **暂停 / 恢复**、**上传端 `.arcshell.part` 断点续传与原子重命名**、**符号链接真实目标解析** 与 **递归 `chmod`**；修复目录递归删除路径边界与非 UTF-8 远端文本编码读取。
  - 串口 Console 支持自定义 **数据位（5/6/7/8）、校验位（None/Even/Odd）、停止位（1/2）与流控（None/Software/Hardware）**；Windows 本地终端自动枚举 **已安装的 WSL 发行版（`wsl:<distro>`）**。
  - 内置 AI 运维助手新增 **原生 Anthropic Claude Messages 与 Google Gemini API 适配** 及 **实时 SSE 流式打字输出**，收紧代码块命令提取仅识别显式 Shell 标记。
  - 会话录制器（Asciicast v2）同步记录终端输入（`i`）与窗口尺寸变更（`r`），修复多字节 UTF-8 跨分片截断并对齐 64 MiB 读取上限；ZMODEM 补齐 `ZRPOS` 偏移续传与 4 GiB 溢出保护；Crontab 备份改用私密 `mktemp` 并兼容 macOS/BSD `base64 -D`；SSH 连接自动拉起已启用的持久化隧道并支持优雅退出清理。
- **工作台前端稳定性、暗色对比度与多端体验**：
  - 全面修复 25 处无效 `py-0.2` 类名与 22 处暗色模式对比度缺陷，统一输入框/按钮/徽章/滚动条视觉层次；补齐主机标签编辑、`__CLEAR__` 清除已存密码/私钥、克隆主机保留 Agent 转发/触发器/串口配置、多协议分屏/SFTP/广播保护、IME 输入法防误触与右键抽屉互斥。
  - 鸿蒙（HarmonyOS NEXT）端完整打通 **FWPT OneID 账号登录与工单反馈**，并仅在存在活跃远程会话时申请 `DATA_TRANSFER` 后台长时保活以符合华为 AGC 合规要求。
  - 版本同步脚本扩展至全仓 **9 份清单**；修复 MCP 生成器动态工具计数（20 工具）与 `.mcpb` 去除重复 10 MB 二进制；完善 Windows/macOS 签名流水线、官网商业报价统一（Pro ¥199/年 · Team ¥499/席位/年）及国内镜像多架构 `.msi` / AI 插件包同步。

---

## [0.8.0] - 2026-12-12

### Added
- **跨系统真实服务器监控采集（Linux + macOS Darwin + FreeBSD + BusyBox）与自定义告警阈值**：
  - 升级 `crates/arcshell-core/src/telemetry.rs`：补齐 **macOS（`kern.boottime` / `top` / `vm_stat` / `vm.swapusage` / `netstat -ibn`）** 与 **FreeBSD（`kern.cp_time` / `hw.physmem` / `vm.stats.vm` / `netstat -ibn`）** 真实 CPU、内存、Swap、网络吞吐、Uptime 与 TCP 连接采集，并兼容 Alpine/BusyBox `ps` 回退。
  - 「设置 → 外观与终端」新增 **CPU / 内存 / 磁盘自定义告警阈值** 与 **后台响铃提醒开关**；监控条新增 **RAM 实时迷你趋势曲线（Sparkline）**。
- **OpenSSH 用户证书（`-cert.pub`）CA 认证支持**：
  - 在 `crates/arcshell-core/src/ssh.rs` 支持自动识别私钥同级 `<key>-cert.pub`（及 `.pem`/`.key` 对应的 `<stem>-cert.pub`）OpenSSH 短期 CA 证书（兼容 HashiCorp Vault SSH CA / Teleport / step-ca），优先调用 `authenticate_openssh_cert` 并在被拒时无缝回退至标准公钥认证。
- **终端高级正则查找计数 & 后台标签响铃提醒（BEL `\x07`）**：
  - 终端内联查找栏（`Ctrl+F`）新增 **区分大小写 (`Aa`)**、**全词匹配 (`\b`)**、**正则表达式 (`.*`)** 切换按钮、高亮装饰与实时匹配计数（如 `3/18`）。
  - 订阅 `term.onBell`：当后台标签页耗时构建/备份任务触发响铃时，标签栏自动跳动铃铛图标并弹出节流提醒（切回该标签自动清除）。
- **SFTP 文件完整性校验（SHA-256 / MD5）与一键实时日志追踪（`tail -f`）**：
  - SFTP 远端右键菜单新增「**校验和 (SHA-256 / MD5)**」弹窗（兼容 Linux / macOS / BSD，支持一键复制与粘贴预期哈希实时比对）及「**实时追踪日志 (`tail -n 100 -f`)**」直跳终端追踪。
- **主机侧边栏标签筛选芯片 & 多选批量操作栏**：
  - 自动聚合所有主机 `#标签` 统计芯片，点击即过滤并支持一键对筛选标签下全部 SSH 主机发起批量执行；新增多选模式（勾选多台主机一键批量执行命令、批量 TCP 测速或批量导出 `~/.ssh/config`）。
- **20 工具安全 MCP 升级 + 全工作台中英双语国际化（`zh-CN / en-US`）**：
  - 新增只读 MCP 工具 **`crontab_list`**（20 工具单一数据源，自动同步 88 份文档与插件产物）。
  - 扩展 `src/lib/i18nMessages.ts`（60+ 双语词条，100% 键 parity 单元测试保障），全面接入 `ActivityRail`、`StatusBar`、`TitleBar`、`SettingsModal` 与 `TerminalStage`。

---

## [0.7.0] - 2026-12-12

### Added
- **端到端零知识加密云同步（WebDAV / 自托管 E2EE）**：
  - 新增 `crates/arcshell-core/src/sync.rs` 与「设置 → 云同步 (E2EE)」面板，内置 **坚果云 / Nextcloud / 群晖 NAS / Alist / 自定义 WebDAV** 预设，支持 Basic Auth 与 Bearer Token。
  - 所有主机库、密码/私钥/TOTP、命令片段、KnownHosts 与工作区均在本地使用专属同步口令经 **Argon2id + AES-256-GCM (`pwenc:v2:`)** 加密后再上传，云端零明文泄露；支持一键连通性测试、加密推送、拉取合并与跨设备不同主密库无缝解密恢复。
- **工作区快照 & 常用端口转发预设**：
  - 主机侧边栏与命令面板（`Ctrl+K`）新增 **工作区快照（Workspace Profiles）**：一键保存当前打开的多台主机与 SFTP 组合，下次一键并发恢复整个排障/值班环境。
  - SSH 隧道面板（`TunnelsPanel`）新增 **MySQL / Redis / PostgreSQL / SOCKS5 / 远程穿透 `-R`** 一键端口转发预设。
- **远程可视化 Crontab 定时任务管理器**：
  - 在 `crates/arcshell-core/src/ops.rs` 与 `TelemetryPanel` 新增第五个运维面板「**定时任务 (Cron)**」：支持结构化读取、中文白话翻译执行周期（如 `0 3 * * *` → 每天 03:00、`*/5 * * * *` → 每 5 分钟）、一键启用/暂停（保留 `# ARCSHELL_DISABLED:` 注释）、终端立即试跑、删除与快捷预设新增，写入前自动备份至 `/tmp/.arcshell-crontab.bak` 并通过 Base64 管道防注入原子安装。
- **全屏专注模式（Zen Mode `Alt+Z`）+ 4 套经典终端配色 + SFTP 差异同步增强**：
  - 新增 **Dracula / One Dark Pro / Gruvbox Dark / Solarized Dark** 共 8 套高频终端配色方案。
  - 新增 **专注模式（`Alt+Z` / 状态栏快捷按钮）**：一键折叠左右侧栏、快捷栏、编排栏与监控栏，终端独占全屏视野；状态栏同步新增「云同步」快捷直达。
  - SFTP 双栏目录对比模式将 `diff-size` 大小变更文件纳入一键「上传差异」队列，防止时间戳偏移导致漏同步。
- **MCP 单一数据源工具目录升级（17 → 19 工具）**：
  - 新增 **`docker_inspect`**（只读容器状态、端口与 CPU/内存统计）与 **`systemd_list`**（只读服务列表与 `failed_only` 异常过滤），全套 5 个 AI 插件包（Claude Code / DeepSeek Harness / WorkBuddy / `.mcpb` / 通用模板）与文档同步由单一数据源自动生成。

---

## [0.6.0] - 2026-12-12

### Added
- **应用内 AI 运维助手（BYOK 全模型安全代理）**：
  - 新增 `crates/arcshell-core/src/ai.rs` 与右侧抽屉 `AiAssistantPanel`（快捷键 `Ctrl+I`），内置一键模型预设：**DeepSeek / 通义千问 DashScope / 智谱 GLM / Kimi Moonshot / OpenAI / Ollama 本地模型 / 自定义 OpenAI 兼容端点**。
  - API Key 经系统钥匙串与 AES-256-GCM 加密存储于 Rust 密库，永不明文落盘或暴露给前端；由纯 Rust `reqwest + rustls(ring)` 发起请求（全平台零 CORS、完整兼容鸿蒙 arm64）。
  - 支持「生成命令 / 诊断报错 / 自由问答」三模式与一键抓取当前终端最近输出，发送前强制调用脱敏引擎剔除密码、私钥、AK/SK、JWT 与 `.env` 密钥；自动提取代码块并进行四级安全风险评级，支持一键执行（高危二次确认）、填入编排栏、存为命令片段。
- **多机批量执行 & 集群巡检台**：
  - 新增 `crates/arcshell-core/src/batch.rs` 与 `BatchExecModal`（快捷键 `Ctrl+Shift+B`），支持按分组/标签多选主机并发执行巡检命令（并发数 1–20、单机超时可控）。
  - 优先复用已建立的活跃 SSH 会话，离线主机自动按密库/跳板机建连执行并释放；实时推送每台主机进度（`batch-exec-progress`），支持高危命令二次确认、按状态筛选、展开单机 stdout/stderr 与一键导出 **Markdown / CSV 巡检报告**。
- **SSH 登录自动交互触发器（Expect / Send）、SSH Agent 转发与 ECDSA 密钥**：
  - 新增 Rust 后端 `TriggerRuntime`（`crates/arcshell-core/src/trigger.rs`），自动剥离 ANSI 转义序列并支持子串/ReDoS 安全正则匹配、`once`/冷却防死循环，以及在密库层直接展开 `{{password}}` / `{{totp}}` / `{{username}}` / `{{host}}`；主机配置新增「自动 `sudo` 输密 / 华为 H3C 关分页 / `--More--` 翻页 / Cisco `enable`」一键模板。
  - 实现端到端 **SSH Agent 转发（`ssh -A`）**（Unix `SSH_AUTH_SOCK` 与 Windows `\\.\pipe\openssh-ssh-agent` 双向转发，跳板机免放私钥直接拉取 Git 或二次 SSH），同步支持 OpenSSH `ssh_config` `ForwardAgent yes` 导入导出。
  - 密钥管理器（`KeyManagerModal` & `keygen.rs`）新增 **ECDSA NIST P-256** 与 **ECDSA NIST P-384** 密钥对生成。
- **多竞品配置迁移 & 主机 TCP 批量探活**：
  - 主机侧边栏支持从 **MobaXterm（`.mxtsessions`）**、**FinalShell（`*_connect_config.json`）** 与 **Termius / 通用 CSV** 一键导入主机，新增「最近连接」快捷过滤与「TCP 批量探活」毫秒 RTT 延迟徽章（绿色在线 / 琥珀高延迟 / 红色离线）。
- **Docker 容器 & Systemd 服务可视化面板 + 监控阈值告警**：
  - 新增 `crates/arcshell-core/src/ops.rs`，在 `TelemetryPanel` 负载仪表盘扩展为「**进程 | 端口 | Docker | 服务**」四视图：容器支持一键启动/停止/重启/实时日志/进入交互终端（`docker exec -it`）；Systemd 服务支持一键仅看异常（`failed`）、重启/启停/追踪 `journalctl` 日志。
  - 顶部实时监控条增加 **CPU ≥ 85% / RAM ≥ 90% / 磁盘 ≥ 90%** 脉冲告警徽章。
- **SFTP 远端查找、路径书签与在线编辑器保存前 Diff 对比**：
  - SFTP 目录树新增按主机持久化的 **远程目录收藏书签** 与 **远程递归查找（`find` 按文件名 / `grep -rnI` 按文件内容）**，点击匹配行直达在线编辑器。
  - 在线文件编辑器 `FileEditorModal` 新增 **「保存前 Diff 对比」** 视图（纯前端 LCS 行级对比 `src/lib/diff.ts`，高亮 `+`/`-` 变更统计并支持「仅看变更行」），修改线上配置更安心。
- **终端智能效率打磨**：
  - 新增 **终端选中文本浮动快捷操作条**（复制 / AI 解释 / 页内查找 / 存为片段，可在设置页自由开关）及右键「AI 诊断当前输出」。
  - 命令行编排栏 `ComposeBar` 新增 **实时智能补全下拉**（融合历史命令 + 命令片段 + 常用 Linux 运维指令，`Tab` 一键补全）。

---

## [0.5.0] - 2026-12-10

### Added
- **商业授权闭环与多端分发就绪（Milestone 1）**：
  - 生成并嵌入正式官方 Ed25519 商业授权公钥（私钥隔离保存于仓库外部），升级 `arcshell-core::license` 支持跨平台硬件设备指纹（Windows `MachineGuid` / macOS `IOPlatformUUID` / Linux `/etc/machine-id` 并向后兼容旧指纹）、订单号（`orderId`）与离线吊销清单。
  - 新增零依赖自动发码 Webhook 服务端 `scripts/license_webhook_server.py`（支持通用 HMAC-SHA256 / 爱发电 / 面包多回调、幂等落盘与可选 SMTP 自动发信），以及桌面端温和的商业授权徽章提示与超过 20 台主机一次性商用提醒。
  - 全部桌面安装包通过 `src-tauri/tauri.sidecar.conf.json` 内置 `arcshell-mcp` sidecar 二进制；合并 macOS 双架构打包为单任务并自动合成 `lipo` Universal `arcshell-mcp` 供 `.mcpb` 扩展使用；新增 `scripts/generate_update_manifest.py` 自动随 Release 输出 `latest.json` 更新清单，CI 新增 `npm audit` 与 `cargo audit` 安全检查。
- **企业级安全 P0 三件套（Milestone 2）**：
  - 凭据密库主密钥升级为操作系统级保护（Windows DPAPI、macOS Keychain、Linux Secret Service），自动无损迁移历史明文 `.vault.key` 并在「设置 → 安全与密钥」实时展示保护状态。
  - 加密配置备份升级为 **Argon2id（`pwenc:v2:`）** 抗暴力破解密钥派生，完整向下兼容 `pwenc:v1:` 历史备份解密。
  - 完整支持 **交互式 2FA / OTP / JumpServer / PAM** 登录（彻底修复旧版把密码回填到验证码提示的缺陷，支持 `partial_success` 密钥/密码 + 二次验证串联、RFC 6238 加密 TOTP 自动填充、`AuthPromptModal` 弹窗）与 **工作台 Argon2id 解锁口令 + 闲置自动锁屏**（`LockScreenModal`）。
  - 新增 **SSH Agent 认证**（支持 Unix `SSH_AUTH_SOCK`、Windows OpenSSH Agent、1Password / Bitwarden Agent 与 Pageant，兼容 OpenSSH 证书）与 **旧设备 SSH 算法兼容开关**（按主机启用 `diffie-hellman-group14-sha1` / `aes*-cbc` / `hmac-sha1` 适配老旧交换机与系统）。
- **国内运维与网工专属工具包（Milestone 3）**：
  - 全链路 **GBK / GB18030 / Big5 / UTF-8** 终端双向编解码（前端流式解码 + 终端标题栏实时切换 + Rust `encoding_rs` 编码输入 + SFTP 远程文本自动回退 GB18030 解码）。
  - 新增 **原生串口 Console**（`crates/arcshell-core/src/serial.rs`，基于 `serial2` 支持 Windows `COM*`、Linux `/dev/ttyUSB*`、macOS `/dev/cu.*` 一键枚举与 9600–921600 波特率直连）。
  - 新增纯 Rust **ZMODEM (`rz`/`sz`) 传输引擎与 `trzsz` 协议识别**（支持 CRC-16/CRC-32、ZDLE 转义、`sz` 自动接收落盘与 `rz` 本地文件选择器直发及 `5x CAN` 安全中断）。
  - Windows / Unix 本地终端支持选择 **PowerShell 7 / Windows PowerShell / CMD / WSL / Git Bash / Zsh / Bash / Fish**。
- **Asciicast v2 会话录像回放、SFTP Pro 与 17 工具 MCP Pro（Milestone 4）**：
  - 新增持久化 **Asciicast v2 (`.cast`) 磁盘会话录制器**（自动脱敏密码与云厂商密钥，支持全会话自动录制与手动 `Rec` 落盘）及内置 **xterm.js 倍速进度条回放器**（`SessionReplayModal`，支持 1x–8x 播放、拖动跳转与 `.cast` 导出）。
  - SFTP 引擎支持 **`.arcshell.part` 断点续传**（基于 `AsyncSeek` 偏移续传）及可配置并发数（1–16）、分块大小（64–1024 KB）与限速（KB/s）。
  - MCP 单一数据源扩展至 **17 个工具**：新增一键只读综合健康诊断工具 **`diagnose_host`** 与 **`sftp_rollback`**；`sftp_write_file` 与 `sftp_manage` 删除/重命名前自动生成 `/tmp/.arcshell-mcp-backups/` 快照；补充环境变量密钥脱敏、MCP `2025-06-18` `elicitation` 能力协商、`/.well-known/oauth-protected-resource` OAuth 2.1 元数据及 `arcshell-mcp --relay-url` 云中继入口。
- **体验打磨、国际化、鸿蒙保活与官网落地页（Milestone 5）**：
  - 新增中英双语 i18n（`zh-CN` / `en-US`）、首次启动引导弹窗（`OnboardingModal`）、可选匿名统计开关（默认关闭）与中英文等宽对齐字体栈。
  - macOS 桌面端启用原生 Overlay 红绿灯标题栏并自适应左侧留白；HarmonyOS 端声明 `ohos.permission.KEEP_BACKGROUND_RUNNING` 与 `dataTransfer` 后台长时任务保活，切后台不断开 SSH。
  - 新增响应式静态官方落地页与在线演示入口 `website/index.html`。

---

## [0.4.4] - 2026-12-08

### Added
- **Ed25519 离线商业授权与收费许可闭环（`PolyForm Noncommercial 1.0.0` + 商用付费授权）**：
  - 新增 `arcshell-core::license` 模块（基于 `ring` Ed25519 离线验签、稳定本机设备指纹 `AS-XXXX-...`、席位/有效期/设备绑定校验及 `license.lic` 安全持久化）与离线签发工具 `scripts/issue_license.py`（支持 `keygen`/`sign`/`verify` 及发布构建期 `ARCSHELL_LICENSE_PUBKEY_B64` 注入）。
  - 「关于与诊断」弹窗（`AboutModal`）全面接入实时授权状态展示、本机设备指纹一键复制、粘贴授权码 / 导入 `.lic` 文件离线激活与移除功能；`COMMERCIAL-LICENSE.md` 及全部 5 套官方 AI 插件包统一附带 `LICENSE` 与商业授权付费条款，并由 GitHub Release 自动打包发布 `dsh-arcshell-*.tgz`、`ArcShell-WorkBuddy-Plugin-*.zip`、`ArcShell-ClaudeCode-Plugin-*.zip`、`ArcShell-*.mcpb` 与通用模板包。
- **多宿主 AI 插件包（DeepSeek Harness、腾讯 WorkBuddy、Claude Code、`.mcpb` 与通用模板）及 `arcshell-mcp` 智能桥接**：
  - 升级 `arcshell-mcp`：支持桌面端未运行/未初始化时无状态响应 `initialize` / `server/discover` / `tools/list` / `prompts/*`，并在工具调用时返回带官网下载链接的 `[ARCSHELL_DESKTOP_NOT_RUNNING]` 友好提示；支持桌面端后启动或重启时动态重连并重放 `clientInfo`，新增 `--require-desktop` 与 `--check-desktop` 诊断参数。
  - 新增 **DeepSeek Harness 插件**（`plugins/dsh/`）：Cordis 插件 `dsh-arcshell` 通过内置 `@deepseek-ai/dsh-mcp-client` 挂载本地 `arcshell-mcp`（stdio），内置跨平台二进制探测、声明式 `cordis.patch.yml` 与 `dsh-market` Format 1 索引 `dsh-market-index.json`。
  - 新增 **腾讯 WorkBuddy 插件与技能包**（`plugins/workbuddy/`）：提供 Stdio/HTTP 自定义连接器配置、基于工具行为标注自动生成的 `mcp__arcshell__*` 推荐权限矩阵、`arcshell-ops` 技能包以及零依赖一键安装/卸载脚本 `install.mjs`（安全合并 `~/.workbuddy-ai/mcp.json` 并自动备份）。
  - 同步生成 **Claude Code 插件**（`plugins/claude-code/`，含 `.claude-plugin/plugin.json`、`.mcp.json`、Skill 与 `/arcshell:hosts` / `/arcshell:diagnose` 斜杠命令）、**Claude Desktop `.mcpb` v0.3 扩展清单**（`plugins/mcpb/` + `scripts/build_mcpb.py`）及 **通用配置模板**（`plugins/generic/`）；ArcShell 设置页一键配置新增 **DeepSeek Harness (DSH)** 与 **WorkBuddy（腾讯）** 预设。
  - 所有 66 份产物全部由 `scripts/generate_mcp_catalog.py` 从同一份 YAML 单一数据源生成，并纳入 CI `--check` 零漂移校验与 `tests/plugins.test.mjs` 自动化测试。
- **双受众单一数据源 MCP 使用手册、协议升级与人机界面集成**：
  - 建立 `docs/mcp/server.yaml` + `docs/mcp/tools/*.yaml`（15 个工具）单一数据源与零依赖生成器/CI 门禁 `scripts/generate_mcp_catalog.py`（支持 `--check` 漂移检测与参数完整性、风险/标注一致性、凭据隔离及长度预算校验），一键同步生成 39 份产物：Rust `mcp_catalog.json`、前端 `mcpCatalog.ts`、人类中英文参考文档（`docs/mcp-reference.md`、`docs/mcp/security-model.md`、`docs/mcp/{zh,en}/tools/*.md`）、面向搜索/配置 Agent 的 `docs/llms.txt` / `docs/llms-full.txt` 以及跨平台 Agent Skill 包 `skills/arcshell-ops/`。
  - 升级 `arcshell-core::mcp` 协议版本协商至默认 `2025-06-18`（向下兼容 `2024-11-05` / `2025-03-26`，向前支持 `2025-11-25` / `2026-07-28`）；在 `initialize.instructions` 与 `server/discover` 双通道输出精简安全操作指南；`tools/list` 全面补充 `title` 与 `annotations`（`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`）并从 Agent Schema 剥离 `ssh_connect` 的明文凭据参数。
  - 新增 `prompts/list` 与 `prompts/get`（内置 4 套只读排障 Runbook：CPU 飙高、磁盘告急、Systemd 服务异常、监听端口审计）；`tools/call` 同时返回文本 `content` 与 MCP `structuredContent`、自动注入 `hostLabel` 及 10 MiB 截断缩小指引，并统一使用 `[ERROR_CODE]` + 下一步恢复提示结构化报错。
  - 桌面/鸿蒙 UI 接入生成的人类中文目录：`McpApprovalModal` 首屏优先展示白话风险摘要并支持原始命令明细折叠/展开；`SettingsModal` 展示带中文标题、只读/变更标注、风险徽章与文档直达链接的 15 工具目录以及审计日志中文人话摘要。
- **AI / MCP 阶段 0 安全底座与商业化架构**：
  - 新增可插拔策略评估边界 `McpPolicyEvaluator` Trait 与免费默认引擎 `DefaultMcpPolicyEngine`（`crates/arcshell-core/src/mcp_policy.rs`），预留可选私有 `pro-policy` 扩展点；同步沉淀完整商业化与路线图 RFC（`docs/MCP_COMMERCIALIZATION.md`）。
  - 执行/写操作默认切换为「每次人工审批（`defaultPolicy = "ask"`）」，支持按主机细粒度策略（继承默认 / 每次询问 / 仅只读 / 允许非高危 / 禁止访问），默认禁止 AI 临时裸连未保存主机（`allowAdhocConnect = false`），`prod`/生产标签主机变更始终强制人工确认。
  - 内置 Shell 复合命令拆分解析器（`;`/`&&`/`||`/`|`、`sudo`/`bash -c`/`eval` 展开与 `base64 | sh`/`curl | bash`/SQL `DROP`/`rm -rf`/`iptables -F` 四级风险分级）与桌面/鸿蒙交互式审批弹窗 `McpApprovalModal`（支持 120s 超时自动拒绝与 4 档批准范围：仅本次 / 本次会话 / 本主机 30 分钟 / 记住同类规则）。
  - 返回给大模型的命令/文件输出默认自动脱敏云厂商 AK/SK、JWT、数据库连接串、PEM 私钥与 Bearer Token；MCP 审计升级为持久化追加落盘的 SHA-256 哈希链 `mcp_audit.jsonl`（记录 `clientInfo`、目标主机、风险等级、判定与审批范围），支持链完整性校验与 CSV 导出。
  - 「设置 → AI / MCP 接口」新增安全护栏面板、按主机授权矩阵、已记住规则撤销与 Trae / 通义灵码 / CodeBuddy / Cline / Cursor / Claude Desktop 一键接入配置预设。
- **商业化与合规基线**：重写面向终端/运维软件的 Open-Core + 云/企业服务授权文档（`COMMERCIAL-LICENSE.md`、`EULA.md`、`EULA.txt`、`CLA.md`、`CONTRIBUTING.md`、`SECURITY.md`）、自动生成第三方开源声明 `THIRD-PARTY-NOTICES.md` 与 `deny.toml` 许可证门禁，新增 `docs/ENTERPRISE_DEPLOYMENT.md` 企业内网与信创部署指南及 GitHub Issue/Dependabot 模板。
- **本地滚动诊断日志与崩溃捕获**：新增 `arcshell-core::diagnostics` 模块（2 MiB 自动轮转 `arcshell.log`、接入全局 `log` 后端、内置敏感凭据自动脱敏与全局 `panic` 崩溃报告落盘，并将 release 剖面调整为 `panic = "unwind"`），提供桌面与鸿蒙一键导出脱敏诊断包与打开日志目录。
- **关于页、国内优先更新检查与首次启动隐私弹窗**：新增「关于与诊断」弹窗（展示版本、运行模式、授权说明、国内镜像 `fwpt.cn` + GitHub Releases 双源 `stable`/`beta` 更新检测及脱敏诊断导出）与首次启动隐私协议/用户协议同意弹窗。
- **工程与发版流水线升级**：新增 `scripts/bump_version.py`（7 端版本一键同步，修复 `tauri.ohos.conf.json` 版本滞后）、`scripts/extract_changelog.py`、`scripts/generate_notices.py`、前端单元测试套件 (`npm test`)、三平台 CI（Ubuntu / Windows / macOS + HarmonyOS）与支持 prerelease 自动识别及条件签名钩子的多平台 Release 流水线。

### Changed
- **去除第三方商标风险与统一包名**：全栈移除 `Xftp` / `Xshell` 竞品商标称谓（重构为 `SftpWorkspace`、`SftpAbility`、`SftpPage`、`open_sftp_window` 与「SFTP 双栏文件传输」工作区）；桌面端 Tauri identifier 与鸿蒙 `bundleName` 统一迁移至 `cn.fwpt.arcshell`（完整保留 `com.arcshell.workbench` 历史配置无损自动迁移）。
- **安装版与便携版数据目录隔离**：NSIS 安装模式升级为 `both`（支持当前用户/所有用户并附带 `EULA.txt`），安装版默认将配置固定存放于系统标准 AppData 目录；绿色便携版（文件名含 `portable`、存在 `.arcshell-portable` 标记或已存在历史 `<exe_dir>/config/`）继续使用程序旁 `config/` 目录。

---

## [0.4.3] - 2026-12-06

### Added
- **完整 HarmonyOS 鸿蒙全端原生深度适配**：真异步无阻塞 `bridge_runtime`、`DocumentViewPicker` 沙箱暂存机制、`pasteboard` 剪贴板读写、`startAbility` 外链跳转、独立 SFTP 双栏窗口（单窗口设备自动回退标签页）、窄屏滑出抽屉、手势返回与触控虚拟扩展键盘。

---

## [0.4.2] - 2026-12-04

### Security & Stability
- 修复首次初始化密钥库竞态、异常 UTF-8 路径敏感内存清零、`known_hosts` 域名大小写归一化、`export_ssh_config` 跳板机传递导出、本地磁盘受保护根目录与符号链接防护；代理凭据严格脱敏。
- 高并发 SSH / SFTP / Telnet / MCP 生命周期加固：无锁 `Handle` 复用、10 MiB 命令输出上限、SFTP 断连一键取消传输与 `.part` 原子下载、MCP HTTP 服务即时中断活跃连接。
- 新增 `Ctrl+/` 快捷键一览弹窗、主机列表右键菜单与二次删除确认、Light 模式 WCAG 对比度与 IME 组合输入防护。

---

## [0.4.1] - 2026-12-02

### Added
- 独立桌面双栏 SFTP 窗口，与主终端窗口实时共享活跃 SSH 会话。
- 全面配置导出与跨机迁移：OpenSSH `~/.ssh/config`、`.xsh` 会话文件与可选 AES-256-GCM 加密 `.arcshell.json` 全量迁移包。

---

## [0.4.0] - 2026-11-29

### Added
- 默认切换为 Nordic Paper 明亮外观与 Nord Light 终端配色。
- 新增全屏双栏 SFTP 文件传输工作区（同步浏览、目录对比、键盘导航与传输队列 Dock）。
- 内置 AI / MCP 大模型接口（本地回环 Streamable HTTP 服务端 + `arcshell-mcp` Stdio CLI，提供 15 项工具与调用审计）。

---

## [0.3.0] - 2026-11-20

### Added
- 新增多会话效率工具栏（命令行编排栏 `ComposeBar` 与快捷命令栏 `QuickCommandBar`）、TUI 安全关键字高亮引擎、终端 `cd` 联动 SFTP (`Follow CWD`)、SSH 端口转发隧道 (`-L`/`-R`/`-D`) 与用户密钥管理器 (`ssh-copy-id`)。
