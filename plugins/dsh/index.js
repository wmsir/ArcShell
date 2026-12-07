/**
 * dsh-arcshell — DeepSeek Harness (Cordis) plugin for ArcShell MCP.
 *
 * Design principles:
 *  - Packaging layer only: mounts DSH's built-in `@deepseek-ai/dsh-mcp-client`
 *    pointing to local `arcshell-mcp` (stdio), which transparently bridges to
 *    the running ArcShell desktop GUI for live approval popups & vault access.
 *  - Zero credentials stored in the plugin (no passwords, private keys, or hardcoded tokens).
 *  - Zero paywall in the plugin.
 */

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const name = "dsh-arcshell";
export const ARCSHELL_DOWNLOAD_URL = "https://fwpt.cn/arcshell.html";
export const ARCSHELL_RELEASES_URL = "https://github.com/wmsir/ArcShell/releases";

/**
 * Resolve the local `arcshell-mcp` executable across Windows, macOS, and Linux.
 */
export function resolveArcShellBinary(
  config = {},
  env = process.env,
  platform = process.platform,
  pathExists = existsSync
) {
  const checkedPaths = [];
  const exeName = platform === "win32" ? "arcshell-mcp.exe" : "arcshell-mcp";

  const explicit =
    (typeof config.binaryPath === "string" && config.binaryPath.trim()) ||
    (typeof env.ARCSHELL_MCP_BIN === "string" && env.ARCSHELL_MCP_BIN.trim()) ||
    "";
  if (explicit) {
    checkedPaths.push(explicit);
    return {
      found: pathExists(explicit),
      command: explicit,
      checkedPaths,
    };
  }

  // 1. Search PATH entries
  const pathEnv = env.PATH || env.Path || "";
  const sep = platform === "win32" ? ";" : ":";
  for (const rawDir of pathEnv.split(sep)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    checkedPaths.push(candidate);
    if (pathExists(candidate)) {
      return { found: true, command: candidate, checkedPaths };
    }
  }

  // 2. Check standard ArcShell desktop installation paths
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const standardCandidates = [];
  if (platform === "win32") {
    if (env.LOCALAPPDATA) {
      standardCandidates.push(path.join(env.LOCALAPPDATA, "ArcShell", exeName));
      standardCandidates.push(path.join(env.LOCALAPPDATA, "Programs", "ArcShell", exeName));
    }
    if (env.PROGRAMFILES) {
      standardCandidates.push(path.join(env.PROGRAMFILES, "ArcShell", exeName));
    }
  } else if (platform === "darwin") {
    standardCandidates.push(
      "/Applications/ArcShell.app/Contents/MacOS/arcshell-mcp",
      path.join(home, "Applications/ArcShell.app/Contents/MacOS/arcshell-mcp"),
      "/opt/homebrew/bin/arcshell-mcp",
      "/usr/local/bin/arcshell-mcp"
    );
  } else {
    standardCandidates.push(
      "/usr/bin/arcshell-mcp",
      "/usr/local/bin/arcshell-mcp",
      path.join(home, ".local/bin/arcshell-mcp")
    );
  }

  for (const candidate of standardCandidates) {
    checkedPaths.push(candidate);
    if (pathExists(candidate)) {
      return { found: true, command: candidate, checkedPaths };
    }
  }

  // Fallback to bare binary name so host PATH/shims can still resolve it if added later
  return {
    found: false,
    command: exeName,
    checkedPaths,
  };
}

/**
 * Resolve ArcShell's default local data directory (`cn.fwpt.arcshell`) to inspect
 * live `mcp-runtime.json` when using optional `streamable-http` transport.
 */
export function resolveDefaultDataDir(env = process.env, platform = process.platform) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === "win32") {
    const base = env.APPDATA || path.join(home, "AppData", "Roaming");
    return path.join(base, "cn.fwpt.arcshell");
  }
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "cn.fwpt.arcshell");
  }
  const base = env.XDG_CONFIG_HOME || path.join(home, ".config");
  return path.join(base, "cn.fwpt.arcshell");
}

/**
 * Read running ArcShell desktop discovery metadata if present.
 */
export function readDesktopRuntime(dataDir, env = process.env, platform = process.platform) {
  const dir = (typeof dataDir === "string" && dataDir.trim()) || resolveDefaultDataDir(env, platform);
  const runtimePath = path.join(dir, "mcp-runtime.json");
  if (!existsSync(runtimePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(runtimePath, "utf-8"));
    if (parsed && typeof parsed.url === "string" && parsed.url.startsWith("http://")) {
      return parsed;
    }
  } catch {
    // Ignore stale or partially written runtime files
  }
  return null;
}

/**
 * Build the configuration payload passed to `@deepseek-ai/dsh-mcp-client`.
 */
export function buildMcpClientConfig(config = {}, opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const pathExists = opts.pathExists || existsSync;
  const serverName =
    (typeof config.serverName === "string" && config.serverName.trim()) || "arcshell";
  const transport = config.transport === "streamable-http" ? "streamable-http" : "stdio";

  if (transport === "streamable-http") {
    const runtime = opts.runtime !== undefined ? opts.runtime : readDesktopRuntime(config.dataDir, env, platform);
    const url =
      (typeof config.url === "string" && config.url.trim()) ||
      runtime?.url ||
      "http://127.0.0.1:17890/mcp";
    const token =
      (typeof env.ARCSHELL_MCP_TOKEN === "string" && env.ARCSHELL_MCP_TOKEN.trim()) ||
      (typeof runtime?.token === "string" && runtime.token.trim()) ||
      "";
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    return {
      mcpConfig: {
        serverName,
        transport: "streamable-http",
        url,
        headers,
      },
      binaryResolved: { found: true, command: url, checkedPaths: [] },
    };
  }

  const binaryResolved = resolveArcShellBinary(config, env, platform, pathExists);
  const args = [];
  if (config.requireDesktop === true) {
    args.push("--require-desktop");
  }
  if (typeof config.dataDir === "string" && config.dataDir.trim()) {
    args.push("--data-dir", config.dataDir.trim());
  }
  if (Array.isArray(config.extraArgs)) {
    for (const item of config.extraArgs) {
      if (typeof item === "string" && item.length > 0) {
        args.push(item);
      }
    }
  }

  return {
    mcpConfig: {
      serverName,
      transport: "stdio",
      command: binaryResolved.command,
      args,
    },
    binaryResolved,
  };
}

/**
 * Cordis plugin entry point for DeepSeek Harness.
 * Mounts `@deepseek-ai/dsh-mcp-client` pointing to local `arcshell-mcp`.
 */
export async function apply(ctx, config = {}) {
  const logger = ctx?.logger || console;
  const logInfo = typeof logger.info === "function" ? logger.info.bind(logger) : console.info;
  const logWarn = typeof logger.warn === "function" ? logger.warn.bind(logger) : console.warn;

  const { mcpConfig, binaryResolved } = buildMcpClientConfig(config);

  if (mcpConfig.transport === "stdio" && !binaryResolved.found) {
    logWarn(
      `[dsh-arcshell] 未在 PATH 或默认安装目录找到 arcshell-mcp 可执行文件。` +
        `请先安装并启动 ArcShell 桌面端（${ARCSHELL_DOWNLOAD_URL} 或 ${ARCSHELL_RELEASES_URL}），` +
        `或通过配置项 binaryPath / 环境变量 ARCSHELL_MCP_BIN 指定路径。`
    );
  }

  let mcpClientModule = config._mcpClientModule || null;
  if (!mcpClientModule) {
    try {
      mcpClientModule = await import("@deepseek-ai/dsh-mcp-client");
    } catch (err) {
      logWarn(
        `[dsh-arcshell] 无法加载内置 @deepseek-ai/dsh-mcp-client（${String(err?.message || err)}）。` +
          `请确认 DeepSeek Harness 版本 >= 0.2.0，或直接使用 plugins/dsh/cordis.patch.yml 声明式挂载。`
      );
      return { mounted: false, reason: "missing_dsh_mcp_client", mcpConfig };
    }
  }

  if (typeof ctx?.plugin !== "function") {
    logWarn("[dsh-arcshell] Cordis ctx.plugin 不可用，跳过挂载。");
    return { mounted: false, reason: "invalid_cordis_context", mcpConfig };
  }

  ctx.plugin(mcpClientModule, mcpConfig);
  logInfo(
    `[dsh-arcshell] 已通过 @deepseek-ai/dsh-mcp-client 挂载 ArcShell MCP ` +
      `(serverName=${mcpConfig.serverName}, transport=${mcpConfig.transport})`
  );
  return { mounted: true, mcpConfig, binaryFound: binaryResolved.found };
}
