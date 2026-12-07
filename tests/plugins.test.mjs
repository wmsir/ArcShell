import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as dshPlugin from "../plugins/dsh/index.js";
import {
  installWorkBuddy,
  uninstallWorkBuddy,
  buildWorkBuddyServerEntry,
} from "../plugins/workbuddy/install.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ROOT_VERSION = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf-8")).version;

test("dsh plugin: package.json and Format 1 market index stay version-synced and valid", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "plugins/dsh/package.json"), "utf-8"));
  assert.equal(pkg.name, "dsh-arcshell");
  assert.equal(pkg.version, ROOT_VERSION);
  assert.equal(pkg.keywords.includes("dsh-plugin"), true);
  assert.equal(pkg.dsh.mcpServer, "arcshell");

  const idx = JSON.parse(readFileSync(path.join(ROOT, "plugins/dsh/dsh-market-index.json"), "utf-8"));
  assert.equal(idx.format, 1);
  assert.equal(typeof idx.title.zh, "string");
  assert.equal(typeof idx.title.en, "string");
  assert.equal(idx.plugins.length, 1);
  assert.equal(idx.plugins[0].name, "dsh-arcshell");
  assert.equal(idx.plugins[0].versions[0].version, ROOT_VERSION);
  assert.equal(idx.plugins[0].versions[0].source.spec, `dsh-arcshell@${ROOT_VERSION}`);
});

test("dsh plugin: resolves binary paths and mounts @deepseek-ai/dsh-mcp-client cleanly", async () => {
  // 1. Explicit binaryPath resolution
  const explicit = dshPlugin.resolveArcShellBinary(
    { binaryPath: "/opt/arcshell/arcshell-mcp" },
    {},
    "linux",
    (p) => p === "/opt/arcshell/arcshell-mcp"
  );
  assert.equal(explicit.found, true);
  assert.equal(explicit.command, "/opt/arcshell/arcshell-mcp");

  // 2. Windows standard LOCALAPPDATA fallback
  const winDetected = dshPlugin.resolveArcShellBinary(
    {},
    { LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" },
    "win32",
    (p) => p.endsWith("ArcShell\\arcshell-mcp.exe") || p.endsWith("ArcShell/arcshell-mcp.exe")
  );
  assert.equal(winDetected.found, true);
  assert.equal(winDetected.command.includes("arcshell-mcp.exe"), true);

  // 3. buildMcpClientConfig stdio with flags
  const stdioBuilt = dshPlugin.buildMcpClientConfig(
    { binaryPath: "/usr/local/bin/arcshell-mcp", requireDesktop: true, dataDir: "/tmp/as" },
    { platform: "linux", env: {}, pathExists: () => true }
  );
  assert.equal(stdioBuilt.mcpConfig.serverName, "arcshell");
  assert.equal(stdioBuilt.mcpConfig.transport, "stdio");
  assert.deepEqual(stdioBuilt.mcpConfig.args, ["--require-desktop", "--data-dir", "/tmp/as"]);

  // 4. buildMcpClientConfig streamable-http uses env/runtime dynamically without hardcoding secrets
  const httpBuilt = dshPlugin.buildMcpClientConfig(
    { transport: "streamable-http" },
    {
      env: { ARCSHELL_MCP_TOKEN: "ephemeral-env-tok" },
      runtime: { url: "http://127.0.0.1:17890/mcp", token: "runtime-tok" },
    }
  );
  assert.equal(httpBuilt.mcpConfig.transport, "streamable-http");
  assert.equal(httpBuilt.mcpConfig.url, "http://127.0.0.1:17890/mcp");
  assert.equal(httpBuilt.mcpConfig.headers.Authorization, "Bearer ephemeral-env-tok");

  // 5. apply() mounts plugin via Cordis ctx.plugin
  const mountedCalls = [];
  const warnings = [];
  const fakeCtx = {
    logger: {
      info: () => {},
      warn: (msg) => warnings.push(msg),
    },
    plugin: (mod, cfg) => mountedCalls.push({ mod, cfg }),
  };
  const fakeMcpClientMod = { name: "@deepseek-ai/dsh-mcp-client" };
  const res = await dshPlugin.apply(fakeCtx, {
    binaryPath: "/nonexistent/arcshell-mcp",
    _mcpClientModule: fakeMcpClientMod,
  });
  assert.equal(res.mounted, true);
  assert.equal(mountedCalls.length, 1);
  assert.equal(mountedCalls[0].mod, fakeMcpClientMod);
  assert.equal(mountedCalls[0].cfg.serverName, "arcshell");
  assert.equal(warnings.some((w) => w.includes("fwpt.cn/arcshell.html")), true);
});

test("workbuddy plugin: configs, recommended permissions & one-click installer/uninstaller", () => {
  const stdioCfg = JSON.parse(
    readFileSync(path.join(ROOT, "plugins/workbuddy/mcp.stdio.json"), "utf-8")
  );
  assert.equal(stdioCfg.mcpServers.arcshell.type, "stdio");
  assert.equal(stdioCfg.mcpServers.arcshell.command, "arcshell-mcp");

  const httpCfg = JSON.parse(
    readFileSync(path.join(ROOT, "plugins/workbuddy/mcp.http.json"), "utf-8")
  );
  assert.equal(httpCfg.mcpServers.arcshell.headers.Authorization, "Bearer ${ARCSHELL_MCP_TOKEN}");

  const perms = JSON.parse(
    readFileSync(path.join(ROOT, "plugins/workbuddy/permissions.recommended.json"), "utf-8")
  );
  assert.equal(perms.permissions.allow.length + perms.permissions.ask.length, 15);
  assert.equal(perms.permissions.allow.includes("mcp__arcshell__list_hosts"), true);
  assert.equal(perms.permissions.allow.includes("mcp__arcshell__server_telemetry"), true);
  assert.equal(perms.permissions.ask.includes("mcp__arcshell__ssh_exec"), true);
  assert.equal(perms.permissions.ask.includes("mcp__arcshell__sftp_write_file"), true);

  // Isolated HOME directory test for installWorkBuddy & uninstallWorkBuddy
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), "arcshell-wb-test-"));
  try {
    const wbConfigDir = path.join(tmpHome, ".workbuddy-ai");
    mkdirSync(wbConfigDir, { recursive: true });
    const mcpJsonPath = path.join(wbConfigDir, "mcp.json");
    writeFileSync(
      mcpJsonPath,
      JSON.stringify({ mcpServers: { existingTool: { type: "stdio", command: "foo" } } }, null, 2),
      "utf-8"
    );

    // Dry-run must NOT modify existing file or create skills dir
    const dry = installWorkBuddy({ homeDir: tmpHome, dryRun: true, binary: "arcshell-mcp" });
    assert.equal(dry.dryRun, true);
    assert.equal(existsSync(path.join(tmpHome, ".workbuddy/skills/arcshell-ops/SKILL.md")), false);

    // Real install merges arcshell, preserves existingTool, creates backup, and copies skill files
    const installed = installWorkBuddy({
      homeDir: tmpHome,
      binary: "arcshell-mcp",
      requireDesktop: true,
    });
    assert.equal(installed.dryRun, false);
    assert.equal(existsSync(`${mcpJsonPath}.bak`), true);
    const afterInstall = JSON.parse(readFileSync(mcpJsonPath, "utf-8"));
    assert.equal(afterInstall.mcpServers.existingTool.command, "foo");
    assert.equal(afterInstall.mcpServers.arcshell.type, "stdio");
    assert.deepEqual(afterInstall.mcpServers.arcshell.args, ["--require-desktop"]);
    assert.equal(existsSync(path.join(tmpHome, ".workbuddy/skills/arcshell-ops/SKILL.md")), true);
    assert.equal(
      existsSync(path.join(tmpHome, ".workbuddy/skills/arcshell-ops/references/tools.md")),
      true
    );

    // HTTP mode entry uses env placeholder, never hardcoded secrets
    const httpEntry = buildWorkBuddyServerEntry({ http: true });
    assert.equal(httpEntry.headers.Authorization, "Bearer ${ARCSHELL_MCP_TOKEN}");

    // Uninstall removes only arcshell and skill directory, keeping existingTool intact
    const removed = uninstallWorkBuddy({ homeDir: tmpHome });
    assert.equal(removed.removedMcp, true);
    assert.equal(removed.removedSkill, true);
    const afterUninstall = JSON.parse(readFileSync(mcpJsonPath, "utf-8"));
    assert.equal(afterUninstall.mcpServers.existingTool.command, "foo");
    assert.equal("arcshell" in afterUninstall.mcpServers, false);
    assert.equal(existsSync(path.join(tmpHome, ".workbuddy/skills/arcshell-ops")), false);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("claude-code, mcpb, and generic packages follow spec with zero hardcoded secrets", () => {
  const ccManifest = JSON.parse(
    readFileSync(path.join(ROOT, "plugins/claude-code/.claude-plugin/plugin.json"), "utf-8")
  );
  assert.equal(ccManifest.name, "arcshell");
  assert.equal(ccManifest.version, ROOT_VERSION);

  const ccMcp = JSON.parse(
    readFileSync(path.join(ROOT, "plugins/claude-code/.mcp.json"), "utf-8")
  );
  assert.equal(ccMcp.mcpServers.arcshell.command, "arcshell-mcp");
  assert.equal(existsSync(path.join(ROOT, "plugins/claude-code/commands/hosts.md")), true);
  assert.equal(existsSync(path.join(ROOT, "plugins/claude-code/commands/diagnose.md")), true);

  const mcpb = JSON.parse(readFileSync(path.join(ROOT, "plugins/mcpb/manifest.json"), "utf-8"));
  assert.equal(mcpb.manifest_version, "0.3");
  assert.equal(mcpb.version, ROOT_VERSION);
  assert.equal(mcpb.server.type, "binary");
  assert.equal(mcpb.server.mcp_config.platform_overrides.win32.command.endsWith(".exe"), true);
  assert.equal(mcpb.tools.length, 15);
  assert.equal(mcpb.prompts.length, 4);

  for (const name of ["cursor", "trae", "lingma", "workbuddy", "codebuddy", "cline"]) {
    const raw = readFileSync(path.join(ROOT, `plugins/generic/${name}.json`), "utf-8");
    const parsed = JSON.parse(raw);
    assert.ok(parsed.mcpServers.arcshell);
    // Ensure no plaintext private keys or passwords ever leak into generated plugin configs
    assert.equal(raw.includes("BEGIN OPENSSH PRIVATE KEY"), false);
    assert.equal(raw.includes("password"), false);
  }

  // PolyForm Noncommercial + paid commercial license notices must accompany every plugin package
  for (const dir of ["dsh", "workbuddy", "claude-code", "mcpb", "generic"]) {
    const lic = readFileSync(path.join(ROOT, `plugins/${dir}/LICENSE`), "utf-8");
    const comm = readFileSync(path.join(ROOT, `plugins/${dir}/COMMERCIAL-LICENSE.md`), "utf-8");
    assert.equal(lic.includes("PolyForm Noncommercial License 1.0.0"), true);
    assert.equal(comm.includes("admin@fwpt.cn"), true);
  }
});
