import { useAppStore } from "../store/useAppStore";

export type LocaleId = "zh-CN" | "en-US";

const MESSAGES = {
  "zh-CN": {
    "app.title": "ArcShell 工作台",
    "nav.hosts": "服务器列表",
    "nav.sftp": "SFTP 文件",
    "nav.dualSftp": "SFTP 双栏",
    "nav.tunnels": "端口转发",
    "nav.snippets": "命令片段",
    "nav.settings": "全局设置",
    "nav.about": "关于与授权",
    "nav.shortcuts": "快捷键一览",
    "nav.newHost": "新建服务器",
    "nav.localTerminal": "本地终端",
    "nav.commandPalette": "命令面板",
    "license.noncommercial": "非商业版",
    "settings.language": "界面语言 (Language)",
    "settings.analytics": "匿名使用统计（默认关闭，仅在同意后统计脱敏功能使用率以改进产品）",
    "onboarding.title": "欢迎使用 ArcShell 现代运维工作台",
    "onboarding.subtitle": "支持 SSH / Telnet / 串口、GBK/GB18030、ZMODEM、双栏 SFTP、Asciicast 审计回放与安全可控的 AI MCP 协议",
    "onboarding.importSsh": "一键导入 ~/.ssh/config",
    "onboarding.importXsh": "批量导入 Xshell (.xsh)",
    "onboarding.newHost": "新建第一台服务器",
    "onboarding.setupMcp": "配置 AI / MCP 插件",
    "onboarding.skip": "直接进入工作台",
  },
  "en-US": {
    "app.title": "ArcShell Workbench",
    "nav.hosts": "Hosts",
    "nav.sftp": "SFTP Files",
    "nav.dualSftp": "Dual SFTP",
    "nav.tunnels": "Port Tunnels",
    "nav.snippets": "Snippets",
    "nav.settings": "Settings",
    "nav.about": "About & License",
    "nav.shortcuts": "Keyboard Shortcuts",
    "nav.newHost": "New Host",
    "nav.localTerminal": "Local Shell",
    "nav.commandPalette": "Command Palette",
    "license.noncommercial": "Non-Commercial",
    "settings.language": "Interface Language",
    "settings.analytics": "Opt-in anonymous usage metrics (off by default; zero credentials or hostnames collected)",
    "onboarding.title": "Welcome to ArcShell Workbench",
    "onboarding.subtitle": "SSH, Telnet, Serial Console, GBK/GB18030, ZMODEM, Dual-Pane SFTP, Asciicast Replay & Policy-Guarded AI MCP",
    "onboarding.importSsh": "Import ~/.ssh/config",
    "onboarding.importXsh": "Import Xshell (.xsh)",
    "onboarding.newHost": "Add Your First Server",
    "onboarding.setupMcp": "Configure AI / MCP Plugins",
    "onboarding.skip": "Start Exploring",
  },
} as const;

export type MessageKey = keyof (typeof MESSAGES)["zh-CN"];

export function normalizeLocale(raw?: string | null): LocaleId {
  if ((raw || "").toLowerCase().startsWith("en")) return "en-US";
  return "zh-CN";
}

export function translate(key: MessageKey, locale?: string | null): string {
  const loc = normalizeLocale(locale);
  return MESSAGES[loc][key] ?? MESSAGES["zh-CN"][key] ?? key;
}

export function useI18n() {
  const locale = normalizeLocale(useAppStore((s) => s.settings.locale));
  const t = (key: MessageKey): string => translate(key, locale);
  return { locale, t };
}
