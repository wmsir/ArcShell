#!/usr/bin/env node
/**
 * ArcShell one-click installer for Tencent WorkBuddy (workbuddy.ai).
 *
 * Safely:
 *  1. Merges `mcpServers.arcshell` into `~/.workbuddy-ai/mcp.json` (creates `.bak` backup,
 *     never overwrites existing MCP servers, never writes plaintext tokens or SSH secrets).
 *  2. Copies the single-source `arcshell-ops` skill into `~/.workbuddy/skills/arcshell-ops/`.
 *  3. Verifies whether `arcshell-mcp` is installed and prints clear Chinese guidance.
 *
 * Usage:
 *   node plugins/workbuddy/install.mjs [--dry-run] [--http] [--require-desktop] [--binary <path>] [--uninstall] [--home <dir>]
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ARCSHELL_DOWNLOAD_URL = "https://fwpt.cn/arcshell.html";
export const ARCSHELL_RELEASES_URL = "https://github.com/wmsir/ArcShell/releases";

function detectArcShellBinary(explicitBinary, env = process.env, platform = process.platform) {
  const exe = platform === "win32" ? "arcshell-mcp.exe" : "arcshell-mcp";
  if (explicitBinary && explicitBinary.trim()) {
    return { command: explicitBinary.trim(), found: existsSync(explicitBinary.trim()) };
  }
  if (env.ARCSHELL_MCP_BIN && env.ARCSHELL_MCP_BIN.trim()) {
    const p = env.ARCSHELL_MCP_BIN.trim();
    return { command: p, found: existsSync(p) };
  }
  const pathEnv = env.PATH || env.Path || "";
  const sep = platform === "win32" ? ";" : ":";
  for (const rawDir of pathEnv.split(sep)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const cand = path.join(dir, exe);
    if (existsSync(cand)) {
      return { command: cand, found: true };
    }
  }
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const candidates =
    platform === "win32"
      ? [
          env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "ArcShell", exe) : "",
          env.PROGRAMFILES ? path.join(env.PROGRAMFILES, "ArcShell", exe) : "",
        ]
      : platform === "darwin"
      ? [
          "/Applications/ArcShell.app/Contents/MacOS/arcshell-mcp",
          "/opt/homebrew/bin/arcshell-mcp",
          "/usr/local/bin/arcshell-mcp",
        ]
      : ["/usr/bin/arcshell-mcp", "/usr/local/bin/arcshell-mcp", path.join(home, ".local/bin/arcshell-mcp")];

  for (const cand of candidates) {
    if (cand && existsSync(cand)) {
      return { command: cand, found: true };
    }
  }
  return { command: exe, found: false };
}

export function getWorkBuddyPaths(homeDir) {
  const home = homeDir || os.homedir();
  return {
    mcpConfigDir: path.join(home, ".workbuddy-ai"),
    mcpConfigPath: path.join(home, ".workbuddy-ai", "mcp.json"),
    skillTargetDir: path.join(home, ".workbuddy", "skills", "arcshell-ops"),
    skillSourceDir: path.join(__dirname, "skills", "arcshell-ops"),
  };
}

export function buildWorkBuddyServerEntry(options = {}) {
  if (options.http) {
    return {
      url: options.url || "http://127.0.0.1:17890/mcp",
      headers: {
        Authorization: "Bearer ${ARCSHELL_MCP_TOKEN}",
      },
    };
  }
  const args = [];
  if (options.requireDesktop) {
    args.push("--require-desktop");
  }
  return {
    type: "stdio",
    command: options.command || "arcshell-mcp",
    args,
  };
}

export function installWorkBuddy(options = {}) {
  const paths = getWorkBuddyPaths(options.homeDir);
  const dryRun = Boolean(options.dryRun);
  const binaryInfo = detectArcShellBinary(options.binary, options.env, options.platform);
  const commandForConfig = options.binary
    ? options.binary.trim()
    : binaryInfo.found
    ? binaryInfo.command
    : "arcshell-mcp";

  const entry = buildWorkBuddyServerEntry({
    http: options.http,
    url: options.url,
    command: commandForConfig,
    requireDesktop: options.requireDesktop,
  });

  let existing = {};
  let backedUpPath = null;
  if (existsSync(paths.mcpConfigPath)) {
    const raw = readFileSync(paths.mcpConfigPath, "utf-8").trim();
    if (raw.length > 0) {
      existing = JSON.parse(raw);
      if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
        throw new Error(`Invalid JSON root in ${paths.mcpConfigPath}: expected an object`);
      }
    }
  }

  const merged = {
    ...existing,
    mcpServers: {
      ...(existing.mcpServers && typeof existing.mcpServers === "object" ? existing.mcpServers : {}),
      arcshell: entry,
    },
  };

  if (!dryRun) {
    mkdirSync(paths.mcpConfigDir, { recursive: true });
    if (existsSync(paths.mcpConfigPath)) {
      backedUpPath = `${paths.mcpConfigPath}.bak`;
      copyFileSync(paths.mcpConfigPath, backedUpPath);
    }
    writeFileSync(paths.mcpConfigPath, JSON.stringify(merged, null, 2) + "\n", "utf-8");

    mkdirSync(path.join(paths.skillTargetDir, "references"), { recursive: true });
    copyFileSync(
      path.join(paths.skillSourceDir, "SKILL.md"),
      path.join(paths.skillTargetDir, "SKILL.md")
    );
    copyFileSync(
      path.join(paths.skillSourceDir, "references", "tools.md"),
      path.join(paths.skillTargetDir, "references", "tools.md")
    );
  }

  return {
    dryRun,
    mcpConfigPath: paths.mcpConfigPath,
    backedUpPath,
    skillTargetDir: paths.skillTargetDir,
    entry,
    merged,
    binaryFound: binaryInfo.found,
    binaryCommand: commandForConfig,
  };
}

export function uninstallWorkBuddy(options = {}) {
  const paths = getWorkBuddyPaths(options.homeDir);
  const dryRun = Boolean(options.dryRun);
  let removedMcp = false;
  let removedSkill = false;

  if (existsSync(paths.mcpConfigPath)) {
    const raw = readFileSync(paths.mcpConfigPath, "utf-8").trim();
    if (raw.length > 0) {
      const parsed = JSON.parse(raw);
      if (parsed?.mcpServers && Object.prototype.hasOwnProperty.call(parsed.mcpServers, "arcshell")) {
        removedMcp = true;
        if (!dryRun) {
          delete parsed.mcpServers.arcshell;
          writeFileSync(paths.mcpConfigPath, JSON.stringify(parsed, null, 2) + "\n", "utf-8");
        }
      }
    }
  }

  if (existsSync(paths.skillTargetDir)) {
    removedSkill = true;
    if (!dryRun) {
      rmSync(paths.skillTargetDir, { recursive: true, force: true });
    }
  }

  return {
    dryRun,
    mcpConfigPath: paths.mcpConfigPath,
    skillTargetDir: paths.skillTargetDir,
    removedMcp,
    removedSkill,
  };
}

function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    http: false,
    requireDesktop: false,
    uninstall: false,
    binary: "",
    homeDir: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--http") opts.http = true;
    else if (a === "--require-desktop") opts.requireDesktop = true;
    else if (a === "--uninstall") opts.uninstall = true;
    else if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--binary" && argv[i + 1]) opts.binary = argv[++i];
    else if (a === "--home" && argv[i + 1]) opts.homeDir = argv[++i];
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

const isDirectCli =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectCli) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(
        "ArcShell WorkBuddy Installer\n\n" +
          "Usage:\n  node plugins/workbuddy/install.mjs [options]\n\n" +
          "Options:\n" +
          "  --dry-run          Preview changes without writing files\n" +
          "  --http             Use Streamable HTTP (${ARCSHELL_MCP_TOKEN}) instead of stdio\n" +
          "  --require-desktop  Pass --require-desktop to arcshell-mcp\n" +
          "  --binary <path>    Explicit path to arcshell-mcp binary\n" +
          "  --home <dir>       Override user home directory\n" +
          "  --uninstall        Remove ArcShell MCP entry and skill from WorkBuddy\n"
      );
      process.exit(0);
    }

    if (opts.uninstall) {
      const res = uninstallWorkBuddy(opts);
      console.log(
        `${res.dryRun ? "[DRY-RUN] " : ""}WorkBuddy 卸载完成：MCP=${res.removedMcp ? "已移除" : "未配置"}，` +
          `Skill=${res.removedSkill ? "已移除" : "未安装"}`
      );
      process.exit(0);
    }

    const res = installWorkBuddy(opts);
    const prefix = res.dryRun ? "[DRY-RUN] " : "";
    console.log(`${prefix}WorkBuddy MCP 配置：${res.mcpConfigPath}`);
    if (res.backedUpPath) {
      console.log(`${prefix}原配置已备份至：${res.backedUpPath}`);
    }
    console.log(`${prefix}WorkBuddy Skill 目录：${res.skillTargetDir}`);
    if (!opts.http && !res.binaryFound) {
      console.warn(
        `\n[提示] 未在系统中自动检测到 arcshell-mcp 可执行文件。` +
          `请先安装并启动 ArcShell 桌面端：${ARCSHELL_DOWNLOAD_URL}（或 ${ARCSHELL_RELEASES_URL}）。`
      );
    }
    console.log(
      "\n下一步：\n" +
        "  1. 启动 ArcShell 桌面端，在「设置 → AI / MCP」中开启 MCP 服务。\n" +
        "  2. 打开 WorkBuddy → 专家·技能·连接器 → 连接器 → 自定义连接器，点击 arcshell 卡片的「信任 (Trust)」。\n" +
        "  3. 在对话中输入「查看已保存服务器列表」即可安全体验。"
    );
  } catch (err) {
    console.error(`安装失败：${err.message || err}`);
    process.exit(1);
  }
}
