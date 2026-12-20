import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

async function loadTsModule(relPath) {
  const entry = path.join(ROOT, relPath);
  const bundle = await rolldown({
    input: entry,
    platform: "neutral",
  });
  try {
    const { output } = await bundle.generate({ format: "esm", codeSplitting: false });
    const code = output[0].code;
    const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf-8").toString("base64")}`;
    return import(dataUrl);
  } finally {
    await bundle.close();
  }
}

const updater = await loadTsModule("src/lib/updater.ts");
const fmt = await loadTsModule("src/lib/format.ts");
const hl = await loadTsModule("src/lib/highlightEngine.ts");
const mcpPresets = await loadTsModule("src/lib/mcpPresets.ts");
const mcpCatalog = await loadTsModule("src/generated/mcpCatalog.ts");
const legalDocs = await loadTsModule("src/lib/legalDocs.ts");
const diffLib = await loadTsModule("src/lib/diff.ts");
const themesLib = await loadTsModule("src/lib/themes.ts");
const i18nLib = await loadTsModule("src/lib/i18nMessages.ts");
const licenseLease = await loadTsModule("src/lib/licenseLease.ts");
const termReg = await loadTsModule("src/lib/terminalRegistry.ts");

test("updater: semver parsing and comparison", () => {
  assert.equal(updater.normalizeVersion(" v0.4.3 "), "0.4.3");
  assert.equal(updater.compareSemver("0.4.4", "0.4.3") > 0, true);
  assert.equal(updater.compareSemver("0.4.3", "0.4.3"), 0);
  assert.equal(updater.compareSemver("0.4.4-beta.1", "0.4.4") < 0, true);
  assert.equal(updater.compareSemver("0.4.4-beta.2", "0.4.4-beta.1") > 0, true);
  assert.equal(updater.compareSemver("1.0.0", "0.99.99") > 0, true);
  assert.equal(updater.parseSemver("not-a-version"), null);
});

test("updater: release URL allowlist sanitizes untrusted URLs", () => {
  assert.equal(
    updater.sanitizeReleaseUrl("https://fwpt.cn/arcshell.html#download"),
    "https://fwpt.cn/arcshell.html#download"
  );
  assert.equal(
    updater.sanitizeReleaseUrl("https://example.org/releases/tag/v0.4.4"),
    updater.DOMESTIC_DOWNLOAD_PAGE
  );
  assert.equal(
    updater.sanitizeReleaseUrl("https://evil.example.com/arcshell.exe"),
    updater.DOMESTIC_DOWNLOAD_PAGE
  );
  assert.equal(
    updater.sanitizeReleaseUrl("javascript:alert(1)"),
    updater.DOMESTIC_DOWNLOAD_PAGE
  );
  assert.equal(
    updater.sanitizeReleaseUrl("http://fwpt.cn/arcshell.html"),
    updater.DOMESTIC_DOWNLOAD_PAGE
  );
});

test("updater: domestic manifest respects stable/beta and minSupportedVersion", () => {
  const manifest = {
    version: "0.4.4",
    betaVersion: "0.5.0-beta.1",
    minSupportedVersion: "0.4.4",
    releaseUrl: "https://fwpt.cn/arcshell.html#download",
    betaReleaseUrl: "https://fwpt.cn/arcshell.html#beta",
    notes: "Security & diagnostics release",
    publishedAt: "2026-12-08T10:00:00Z",
  };

  const stable = updater.parseDomesticManifest(manifest, "0.4.3", "stable");
  assert.ok(stable);
  assert.equal(stable.latestVersion, "0.4.4");
  assert.equal(stable.hasUpdate, true);
  assert.equal(stable.mandatoryUpgrade, true);
  assert.equal(stable.minSupportedVersion, "0.4.4");
  assert.equal(stable.source, "fwpt");
  assert.equal(stable.channel, "stable");

  const beta = updater.parseDomesticManifest(manifest, "0.4.4", "beta");
  assert.ok(beta);
  assert.equal(beta.latestVersion, "0.5.0-beta.1");
  assert.equal(beta.hasUpdate, true);
  assert.equal(beta.mandatoryUpgrade, false);
  assert.equal(beta.channel, "beta");
  assert.equal(beta.releaseUrl, "https://fwpt.cn/arcshell.html#beta");

  const upToDate = updater.parseDomesticManifest(manifest, "0.4.4", "stable");
  assert.ok(upToDate);
  assert.equal(upToDate.hasUpdate, false);
  assert.equal(upToDate.mandatoryUpgrade, false);
});

test("updater: release parser handles tag_name and untrusted html_url", () => {
  const parsed = updater.parseGithubRelease(
    {
      tag_name: "v0.4.5",
      name: "ArcShell v0.4.5",
      html_url: "https://malicious.invalid/dl",
      body: "Release notes",
      published_at: "2026-12-09T00:00:00Z",
    },
    "0.4.3",
    "stable"
  );
  assert.ok(parsed);
  assert.equal(parsed.latestVersion, "0.4.5");
  assert.equal(parsed.hasUpdate, true);
  assert.equal(parsed.source, "github");
  assert.equal(parsed.releaseUrl, updater.DOMESTIC_DOWNLOAD_PAGE);
});

test("format utilities: bytes, uptime, template variables, and path helpers", () => {
  assert.equal(fmt.formatBytes(0), "0 B");
  assert.equal(fmt.formatBytes(1536), "1.5 KB");
  assert.equal(fmt.formatSpeed(2048), "2.0 KB/s");
  assert.equal(fmt.formatUptime(90061), "1d 1h");

  const vars = fmt.extractTemplateVariables("kubectl -n {{ns:prod}} logs {{pod}} --tail={{ns:staging}}");
  assert.deepEqual(vars, [
    { key: "ns", defaultValue: "prod" },
    { key: "pod", defaultValue: "" },
  ]);
  assert.equal(
    fmt.applyTemplateVariables("ssh {{user:root}}@{{host}}", { host: "10.0.0.1" }),
    "ssh root@10.0.0.1"
  );

  assert.equal(fmt.joinPosix("/var/log/", "nginx/access.log"), "/var/log/nginx/access.log");
  assert.equal(fmt.parentPosix("/var/log/nginx"), "/var/log");
  assert.equal(fmt.parentPosix("/var"), "/");
  assert.equal(fmt.parentLocalPath("C:\\Users\\admin\\docs"), "C:\\Users\\admin");
  assert.equal(fmt.parentLocalPath("C:\\Users"), "C:\\");
  assert.equal(fmt.parentLocalPath("C:\\"), "C:\\");
});

test("highlightEngine: validates regex and rejects empty or broken patterns", () => {
  assert.equal(hl.validateHighlightPattern("ERROR|FATAL", true), null);
  assert.equal(hl.validateHighlightPattern("   ", false) !== null, true);
  assert.equal(hl.validateHighlightPattern("[unclosed", true) !== null, true);
  assert.equal(Array.isArray(hl.DEFAULT_HIGHLIGHT_RULES) && hl.DEFAULT_HIGHLIGHT_RULES.length >= 5, true);
});

test("mcpPresets: generates valid configs for domestic and international clients", () => {
  assert.equal(mcpPresets.MCP_CLIENT_PRESETS.length >= 8, true);
  const httpCfg = JSON.parse(
    mcpPresets.buildMcpClientConfigSnippet("trae", "http", "http://127.0.0.1:17890/mcp", "tok-123")
  );
  assert.equal(httpCfg.mcpServers.arcshell.url, "http://127.0.0.1:17890/mcp");
  assert.equal(httpCfg.mcpServers.arcshell.headers.Authorization, "Bearer tok-123");

  const clineCfg = JSON.parse(
    mcpPresets.buildMcpClientConfigSnippet("cline", "http", "http://127.0.0.1:17890/mcp", "tok-123")
  );
  assert.equal(clineCfg.mcpServers.arcshell.type, "streamableHttp");

  const wbStdio = JSON.parse(
    mcpPresets.buildMcpClientConfigSnippet("workbuddy", "stdio", "http://127.0.0.1:17890/mcp", "tok-123")
  );
  assert.equal(wbStdio.mcpServers.arcshell.type, "stdio");
  assert.equal(wbStdio.mcpServers.arcshell.command, "arcshell-mcp");

  const dshStdio = mcpPresets.buildMcpClientConfigSnippet(
    "deepseek-harness",
    "stdio",
    "http://127.0.0.1:17890/mcp",
    "tok-123"
  );
  assert.equal(dshStdio.includes("@deepseek-ai/dsh-mcp-client"), true);
  assert.equal(dshStdio.includes("transport: stdio"), true);

  const dshHttp = mcpPresets.buildMcpClientConfigSnippet(
    "deepseek-harness",
    "http",
    "http://127.0.0.1:17890/mcp",
    "tok-123"
  );
  assert.equal(dshHttp.includes("transport: streamable-http"), true);
  assert.equal(dshHttp.includes("Bearer tok-123"), true);

  const stdioCfg = JSON.parse(
    mcpPresets.buildMcpClientConfigSnippet(
      "claude-desktop",
      "stdio",
      "http://127.0.0.1:17890/mcp",
      "tok-123"
    )
  );
  assert.equal(stdioCfg.mcpServers.arcshell.command, "arcshell-mcp");
});

test("mcpCatalog: single-source generated catalog integrity and human formatters", () => {
  assert.equal(mcpCatalog.MCP_TOOL_CATALOG.length, 20);
  assert.equal(mcpCatalog.MCP_PROMPTS.length, 4);
  assert.equal(mcpCatalog.MCP_SERVER_META.defaultProtocolVersion, "2025-06-18");
  assert.equal(
    mcpCatalog.MCP_SERVER_META.supportedProtocolVersions.includes("2026-07-28"),
    true
  );

  // Verify read-only vs mutating annotations & ssh_connect credential isolation
  const listHosts = mcpCatalog.getMcpToolMeta("list_hosts");
  assert.ok(listHosts);
  assert.equal(listHosts.annotations.readOnlyHint, true);
  assert.equal(listHosts.annotations.destructiveHint, false);

  const sshExec = mcpCatalog.getMcpToolMeta("ssh_exec");
  assert.ok(sshExec);
  assert.equal(sshExec.annotations.readOnlyHint, false);
  assert.equal(sshExec.annotations.destructiveHint, true);

  const sshConnect = mcpCatalog.getMcpToolMeta("ssh_connect");
  assert.ok(sshConnect);
  assert.equal("password" in sshConnect.params, false);
  assert.equal("private_key_path" in sshConnect.params, false);

  const headline = mcpCatalog.formatApprovalHeadline(
    "ssh_exec",
    "cursor 0.49",
    "Prod Web (root@10.0.1.5)",
    "systemctl restart nginx",
    "zh"
  );
  assert.equal(headline.includes("cursor 0.49"), true);
  assert.equal(headline.includes("Prod Web"), true);
  assert.equal(headline.includes("systemctl restart nginx"), true);

  const auditLine = mcpCatalog.formatAuditHumanSummary(
    "sftp_write_file",
    "Prod Web",
    "/etc/nginx/nginx.conf",
    "zh"
  );
  assert.equal(auditLine.includes("Prod Web"), true);
  assert.equal(auditLine.includes("写入或覆盖远程文本文件"), true);
  assert.equal(auditLine.includes("/etc/nginx/nginx.conf"), true);
});

test("legalDocs: built-in offline privacy/EULA content, zero legacy studio strings & zero external legal jumps", () => {
  assert.equal(legalDocs.LEGAL_OPERATOR, "fwpt.cn");
  assert.equal(legalDocs.LEGAL_ICP, "陕ICP备2026025219号-1");
  assert.equal(legalDocs.LEGAL_SUPPORT_EMAIL, "admin@fwpt.cn");

  const privacy = legalDocs.ARCSHELL_PRIVACY_DOC;
  const terms = legalDocs.ARCSHELL_TERMS_DOC;
  assert.equal(privacy.updatedAt, "2026年12月13日");
  assert.equal(terms.updatedAt, "2026年12月13日");
  assert.ok(privacy.sections.some((s) => s.title.includes("已收集个人信息清单") && s.table?.rows.length >= 5));
  assert.ok(privacy.sections.some((s) => s.title.includes("第三方") && s.table?.rows.length >= 2));
  assert.ok(JSON.stringify(terms).includes("PolyForm Noncommercial 1.0.0"));

  const legacyTerms = [
    "包头市青山区" + "精诚科创网络科技工作室",
    "Baotou " + "Qingshan",
    "92150204" + "MA7N301753",
  ];
  for (const rel of [
    "src/lib/legalDocs.ts",
    "src/components/LegalDocModal.tsx",
    "src/components/PrivacyConsentModal.tsx",
    "src/components/AboutModal.tsx",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const banned of legacyTerms) {
      assert.equal(src.toLowerCase().includes(banned.toLowerCase()), false, `${rel} must not contain legacy entity`);
    }
  }

  const legalModalSrc = fs.readFileSync(path.join(ROOT, "src/components/LegalDocModal.tsx"), "utf8");
  assert.equal(/\bbridge\.openUrl\b/.test(legalModalSrc), false, "LegalDocModal must not call bridge.openUrl");
  assert.equal(/<a\b[^>]*\bhref\s*=/i.test(legalModalSrc), false, "LegalDocModal must not contain <a href>");
  assert.equal(/target\s*=\s*["']_blank["']/i.test(legalModalSrc), false, "LegalDocModal must not use target=_blank");

  const consentSrc = fs.readFileSync(path.join(ROOT, "src/components/PrivacyConsentModal.tsx"), "utf8");
  assert.equal(/bridge\.openUrl\s*\([^)]*(?:PRIVACY_POLICY_URL|TERMS_URL)/.test(consentSrc), false);
  assert.equal(consentSrc.includes("<LegalDocModal"), true);

  const aboutSrc = fs.readFileSync(path.join(ROOT, "src/components/AboutModal.tsx"), "utf8");
  assert.equal(/PRIVACY_POLICY_URL|TERMS_URL/.test(aboutSrc), false);
  assert.equal(aboutSrc.includes("<LegalDocModal"), true);
});

test("diff: computes accurate line-level additions, removals and unchanged context", () => {
  const before = "server {\n  listen 80;\n  server_name old.example.com;\n}\n";
  const after = "server {\n  listen 443 ssl;\n  server_name new.example.com;\n  http2 on;\n}\n";
  const res = diffLib.computeLineDiff(before, after);
  assert.equal(res.truncated, false);
  assert.equal(res.added, 3);
  assert.equal(res.removed, 2);
  assert.equal(res.lines[0].kind, "equal");
  assert.equal(res.lines[0].text, "server {");
  assert.ok(res.lines.some((l) => l.kind === "remove" && l.text.includes("listen 80")));
  assert.ok(res.lines.some((l) => l.kind === "add" && l.text.includes("http2 on")));

  const identical = diffLib.computeLineDiff(before, before);
  assert.equal(identical.added, 0);
  assert.equal(identical.removed, 0);
});

test("themes: includes 8 classic terminal themes including Dracula, One Dark, Gruvbox and Solarized", () => {
  const keys = Object.keys(themesLib.TERMINAL_THEMES);
  assert.equal(keys.length >= 8, true);
  for (const id of ["arc-obsidian", "tokyo-night", "catppuccin-mocha", "nord-light", "dracula", "one-dark", "gruvbox-dark", "solarized-dark"]) {
    assert.ok(themesLib.TERMINAL_THEMES[id]?.theme?.background, `missing theme ${id}`);
  }
});

test("i18n: all 17 canonical locales have 100% key parity, lazy loading, RTL Arabic, Intl formatters & English fallback", async () => {
  const expectedLocales = [
    "en", "zh-CN", "zh-TW", "de", "ja", "hi", "fr", "ru",
    "it", "pt", "ko", "es", "tr", "id", "nl", "ar", "vi",
  ];
  assert.deepEqual(
    i18nLib.SUPPORTED_LOCALES.map((l) => l.code),
    expectedLocales
  );
  // Only default fallback locales are statically bundled; the other 15 load lazily on demand
  assert.equal(i18nLib.isLocaleLoaded("en"), true);
  assert.equal(i18nLib.isLocaleLoaded("zh-CN"), true);
  assert.equal(i18nLib.isLocaleLoaded("de"), false);
  for (const loc of expectedLocales) {
    await i18nLib.loadLocalePack(loc);
    assert.equal(i18nLib.isLocaleLoaded(loc), true, `${loc} should be loaded after loadLocalePack`);
  }
  const enKeys = Object.keys(i18nLib.MESSAGES.en).sort();
  assert.ok(enKeys.length >= 60);
  for (const loc of expectedLocales) {
    assert.deepEqual(Object.keys(i18nLib.MESSAGES[loc]).sort(), enKeys, `${loc} messages key parity`);
  }
  assert.equal(i18nLib.normalizeLocale("en-US"), "en");
  assert.equal(i18nLib.normalizeLocale("zh"), "zh-CN");
  assert.equal(i18nLib.normalizeLocale("zh-HK"), "zh-TW");
  assert.equal(i18nLib.normalizeLocale("in-ID"), "id");
  assert.equal(i18nLib.normalizeLocale("sv-SE"), "en");
  assert.equal(i18nLib.isRtlLocale("ar"), true);
  assert.equal(i18nLib.isRtlLocale("en"), false);
  assert.equal(i18nLib.translate("settings.title", "en-US"), "ArcShell Settings");
  assert.equal(i18nLib.translate("settings.title", "zh-CN"), "ArcShell 全局设置");
  assert.equal(
    i18nLib.translate("about.update.upToDate", "en", { version: "0.9.2" }),
    "You are on the latest version (v0.9.2)"
  );
  assert.equal(
    i18nLib.translate("about.update.upToDate", "zh-CN", { version: "0.9.2" }),
    "当前已是最新版本 (v0.9.2)"
  );
  assert.equal(
    i18nLib.translate("about.license.placeholder", "en").includes("FWP-"),
    true
  );
  assert.equal(
    i18nLib.translate("about.license.placeholder", "en").includes("AS-"),
    true
  );
  assert.equal(
    i18nLib.translate("about.license.placeholder", "en").includes("ARCSHELL-LIC-V1."),
    true
  );

  // Verify zero CJK Han leaks in all non-Chinese/non-Japanese locale files and full phrase parity
  const enPhraseKeys = Object.keys(i18nLib.getPhrasesForLocale("en")).sort();
  const hanRe = /[\u3400-\u9fff]/;
  for (const loc of expectedLocales) {
    const phrases = i18nLib.getPhrasesForLocale(loc);
    assert.deepEqual(Object.keys(phrases).sort(), enPhraseKeys, `${loc} phrases key parity`);
    if (loc !== "zh-CN" && loc !== "zh-TW" && loc !== "ja") {
      for (const [k, v] of Object.entries(i18nLib.MESSAGES[loc])) {
        assert.equal(hanRe.test(v), false, `${loc}.messages.${k} must not leak CJK Han`);
      }
      for (const [k, v] of Object.entries(phrases)) {
        assert.equal(hanRe.test(v), false, `${loc}.phrases.${k} must not leak CJK Han`);
      }
    }
  }

  // Verify AboutModal has no hardcoded CJK strings remaining
  const aboutSrc = fs.readFileSync(path.join(ROOT, "src/components/AboutModal.tsx"), "utf8");
  assert.equal(hanRe.test(aboutSrc), false, "AboutModal.tsx must use i18n keys instead of hardcoded CJK");

  assert.equal(i18nLib.formatLocaleNumber(1234567, "en"), "1,234,567");
  assert.equal(i18nLib.formatLocaleNumber(1234567, "de"), "1.234.567");
});

test("updater: localizeUpdaterError translates structured Rust/JS updater error codes", async () => {
  await i18nLib.loadLocalePack("de");
  assert.equal(
    updater.localizeUpdaterError(new Error("UPDATE_ERR_RATE_LIMITED"), "en"),
    "Too many update checks; please try again later"
  );
  assert.equal(
    updater.localizeUpdaterError("UPDATE_ERR_HTTP:503", "en"),
    "Update server returned error (HTTP 503)"
  );
  assert.equal(
    updater.localizeUpdaterError("UPDATE_ERR_NETWORK", "zh-CN"),
    "连不上更新服务器，请检查网络后再试"
  );
  assert.equal(
    updater.localizeUpdaterError("UPDATE_ERR_INVALID_PAYLOAD", "de"),
    "Ungültiges Update-Manifest empfangen; bitte später erneut versuchen"
  );
});

test("licenseLease: throttled 24h online verify is silent offline and only revokes on revoked=true", async () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const t0 = 1_700_000_000_000;

  // 1. No stored online license -> skipped cleanly
  const noLic = await licenseLease.verifyOnlineLicenseLease({ storage, now: t0, ignoreNavigatorOnline: true });
  assert.equal(noLic.status, "skipped");

  // 2. Stored online FWP- suite pass -> throttled within 24h
  licenseLease.writeStoredOnlineLicense(
    { licenseCode: "FWP-1111-2222-3333-4444", deviceId: "DEV-01" },
    storage,
    t0
  );
  let fetchCalls = 0;
  const throttled = await licenseLease.verifyOnlineLicenseLease({
    storage,
    now: t0 + 1000,
    ignoreNavigatorOnline: true,
    fetchFn: async () => {
      fetchCalls += 1;
      throw new Error("should not call fetch while throttled");
    },
  });
  assert.equal(throttled.status, "skipped");
  assert.equal(fetchCalls, 0);

  // 3. After 24h while offline -> silent, license preserved
  const t1 = t0 + licenseLease.LICENSE_LEASE_CHECK_INTERVAL_MS + 1000;
  let revokedCount = 0;
  const offline = await licenseLease.verifyOnlineLicenseLease({
    storage,
    now: t1,
    ignoreNavigatorOnline: true,
    fetchFn: async () => {
      fetchCalls += 1;
      throw new TypeError("network down");
    },
    onRevoked: () => {
      revokedCount += 1;
    },
  });
  assert.equal(offline.status, "offline");
  assert.equal(fetchCalls, 1);
  assert.equal(revokedCount, 0);
  assert.ok(licenseLease.readStoredOnlineLicense(storage));

  // 4. Server returns valid=false WITHOUT revoked=true -> license NOT cleared
  const unchanged = await licenseLease.verifyOnlineLicenseLease({
    storage,
    now: t1,
    ignoreNavigatorOnline: true,
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: "00000", data: { valid: false, expired: true } }),
    }),
    onRevoked: () => {
      revokedCount += 1;
    },
  });
  assert.equal(unchanged.status, "unchanged");
  assert.equal(revokedCount, 0);
  assert.ok(licenseLease.readStoredOnlineLicense(storage));

  // 5. Server explicitly returns revoked=true -> clears stored metadata & invokes onRevoked
  const t2 = t1 + licenseLease.LICENSE_LEASE_CHECK_INTERVAL_MS + 1000;
  let revokedReason = "";
  const revoked = await licenseLease.verifyOnlineLicenseLease({
    storage,
    now: t2,
    ignoreNavigatorOnline: true,
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: "00000",
        data: { valid: false, revoked: true, reason: "chargeback" },
      }),
    }),
    onRevoked: (reason) => {
      revokedCount += 1;
      revokedReason = reason;
    },
  });
  assert.equal(revoked.status, "revoked");
  assert.equal(revokedCount, 1);
  assert.equal(revokedReason, "chargeback");
  assert.equal(licenseLease.readStoredOnlineLicense(storage), null);
});

function fakeTermRecord() {
  const callbacks = [];
  const rec = {
    term: {
      write(_data, cb) {
        if (cb) callbacks.push(cb);
      },
    },
    fit: null,
    search: null,
    hostEl: null,
    opened: true,
    openedSessionId: "s1",
    reconnectNonce: 0,
    encoding: "utf-8",
    recording: false,
    auditChunks: [],
    auditBytes: 0,
    decoder: new TextDecoder(),
    highlightDecoder: new TextDecoder(),
    altScreen: false,
    pendingAnsiTail: "",
    auditPendingTail: "",
    zmodemReceiving: false,
    zmodemChunks: [],
    zmodemBytes: 0,
    zmodemLastTriggerAt: 0,
    flowPendingBytes: 0,
    flowPaused: false,
    flowPauseSentAt: 0,
  };
  return { rec, callbacks };
}

test("terminal flow control: pauses past 2 MB of unparsed output and resumes once it drains", () => {
  const calls = [];
  termReg.setPaneFlowController((paneId, paused) => calls.push([paneId, paused]));
  const { rec, callbacks } = fakeTermRecord();
  termReg.termRegistry.set("flow-pane", rec);
  try {
    const chunk = new Uint8Array(64 * 1024).fill(0x61);
    for (let i = 0; i < 40; i++) termReg.writeToPaneTerminal("flow-pane", chunk); // 2.5 MB
    assert.deepEqual(calls, [["flow-pane", true]], "one pause, no repeats within a second");
    assert.equal(rec.flowPaused, true);

    // xterm parses the backlog: the pane resumes exactly once at <= 512 KB left.
    while (callbacks.length > 8) callbacks.shift()();
    assert.deepEqual(calls, [["flow-pane", true], ["flow-pane", false]]);
    while (callbacks.length) callbacks.shift()();
    assert.equal(rec.flowPendingBytes, 0);
    assert.equal(calls.length, 2);
  } finally {
    termReg.termRegistry.delete("flow-pane");
    termReg.setPaneFlowController(null);
  }
});

test("terminal flow control: a replaced pane's late callbacks do not resume the new reader", () => {
  const calls = [];
  termReg.setPaneFlowController((paneId, paused) => calls.push([paneId, paused]));
  const old = fakeTermRecord();
  termReg.termRegistry.set("flow-pane-2", old.rec);
  try {
    const chunk = new Uint8Array(1024 * 1024);
    for (let i = 0; i < 3; i++) termReg.writeToPaneTerminal("flow-pane-2", chunk);
    assert.deepEqual(calls, [["flow-pane-2", true]]);
    termReg.termRegistry.set("flow-pane-2", fakeTermRecord().rec); // reconnect re-creates the pane
    while (old.callbacks.length) old.callbacks.shift()();
    assert.deepEqual(calls, [["flow-pane-2", true]]);
  } finally {
    termReg.termRegistry.delete("flow-pane-2");
    termReg.setPaneFlowController(null);
  }
});

test("terminalRegistry: byte search matches a naive scan at every offset", () => {
  const naive = (hay, needle) => {
    if (needle.length === 0 || hay.length < needle.length) return -1;
    outer: for (let i = 0; i <= hay.length - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  };
  let seed = 7;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let t = 0; t < 2000; t++) {
    const hay = Uint8Array.from({ length: rnd(40) }, () => rnd(3));
    const needle = Uint8Array.from({ length: rnd(5) }, () => rnd(3));
    assert.equal(termReg.indexOfBytes(hay, needle), naive(hay, needle));
  }
  const zrqinit = new Uint8Array([0x2a, 0x18, 0x42, 0x30, 0x30]);
  const stream = new TextEncoder().encode("rz waiting...**\u0018B00000000000000\r\n");
  assert.equal(termReg.indexOfBytes(stream, zrqinit), 14);
});

test("terminalRegistry: scrollback setting is clamped to 1,000..100,000 lines", () => {
  assert.equal(termReg.resolveScrollbackLines(undefined), 10000);
  assert.equal(termReg.resolveScrollbackLines(Number.NaN), 10000);
  assert.equal(termReg.resolveScrollbackLines(200), 1000);
  assert.equal(termReg.resolveScrollbackLines(20000), 20000);
  assert.equal(termReg.resolveScrollbackLines(5_000_000), 100000);
});

test("highlightEngine: cwd is found at the end of a long output chunk", () => {
  const noisy = "# comment line with $VAR\n".repeat(600); // ~15 KB of '#' and '$'
  assert.equal(hl.extractCwdFromOutput(`${noisy}root@web-01:/var/log# `), "/var/log");
  assert.equal(hl.extractCwdFromOutput(`${noisy}tail -f app.log`), null);
  const osc7 = "\u001b]7;file://web-01/srv/app%20data\u0007";
  assert.equal(hl.extractCwdFromOutput(`${noisy}${osc7}deploy@web-01:~$ `), "/srv/app data");
});

test("terminal flow control: resetPaneParserState clears pause on reconnect and active drain renews pause", () => {
  const calls = [];
  termReg.setPaneFlowController((paneId, paused) => calls.push([paneId, paused]));
  const { rec, callbacks } = fakeTermRecord();
  termReg.termRegistry.set("flow-pane-3", rec);
  try {
    const chunk = new Uint8Array(1024 * 1024);
    for (let i = 0; i < 3; i++) termReg.writeToPaneTerminal("flow-pane-3", chunk); // 3 MB -> paused
    assert.deepEqual(calls, [["flow-pane-3", true]]);
    // Simulate > 1s elapsed while draining a chunk above the low watermark -> renews pause
    rec.flowPauseSentAt = Date.now() - 1200;
    callbacks.shift()(); // 2 MB left (> 512 KB) -> should renew pause
    assert.deepEqual(calls, [["flow-pane-3", true], ["flow-pane-3", true]]);
    // Reconnect resets parser and releases flow pause immediately
    termReg.resetPaneParserState("flow-pane-3");
    assert.equal(rec.flowPaused, false);
    assert.equal(rec.flowPendingBytes, 0);
    assert.deepEqual(calls, [["flow-pane-3", true], ["flow-pane-3", true], ["flow-pane-3", false]]);
  } finally {
    termReg.termRegistry.delete("flow-pane-3");
    termReg.setPaneFlowController(null);
  }
});

test("themes i18n: UI themes, terminal schemes, and cursor labels localize cleanly across zh-CN, zh-TW, and en", async () => {
  await i18nLib.loadLocalePack("zh-TW");
  assert.deepEqual(
    themesLib.UI_THEMES.map((t) => t.id),
    ["light", "obsidian", "amber"]
  );
  assert.equal(themesLib.getUiThemeLabel("light", "zh-CN"), "北欧纸白（明亮）");
  assert.equal(themesLib.getUiThemeLabel("obsidian", "zh-CN"), "黑曜石板（深色）");
  assert.equal(themesLib.getUiThemeLabel("amber", "zh-CN"), "午夜琥珀（暖暗）");
  assert.equal(themesLib.getUiThemeLabel("light", "zh-TW"), "北歐紙白（明亮）");
  assert.equal(themesLib.getUiThemeLabel("obsidian", "zh-TW"), "黑曜石板（深色）");
  assert.equal(themesLib.getUiThemeLabel("amber", "zh-TW"), "午夜琥珀（暖暗）");
  assert.equal(themesLib.getUiThemeLabel("light", "en"), "Nordic Paper (Light)");
  assert.equal(themesLib.getUiThemeLabel("obsidian", "en"), "Obsidian Slate");
  assert.equal(themesLib.getUiThemeLabel("amber", "en"), "Midnight Amber");

  assert.equal(themesLib.getTerminalThemeLabel("arc-obsidian", "zh-CN"), "弧壳黑曜石");
  assert.equal(themesLib.getTerminalThemeLabel("tokyo-night", "zh-CN"), "东京之夜");
  assert.equal(themesLib.getTerminalThemeLabel("catppuccin-mocha", "zh-CN"), "摩卡可可");
  assert.equal(themesLib.getTerminalThemeLabel("nord-light", "zh-CN"), "北欧浅白");
  assert.equal(themesLib.getTerminalThemeLabel("dracula", "zh-CN"), "德古拉暗紫");
  assert.equal(themesLib.getTerminalThemeLabel("one-dark", "zh-CN"), "暗夜专业版");
  assert.equal(themesLib.getTerminalThemeLabel("gruvbox-dark", "zh-CN"), "暖棕暗色");
  assert.equal(themesLib.getTerminalThemeLabel("solarized-dark", "zh-CN"), "日光深蓝");

  assert.equal(themesLib.getTerminalThemeLabel("arc-obsidian", "zh-TW"), "弧殼黑曜石");
  assert.equal(themesLib.getTerminalThemeLabel("nord-light", "zh-TW"), "北歐淺白");
  assert.equal(themesLib.getTerminalThemeLabel("one-dark", "zh-TW"), "暗夜專業版");
  assert.equal(themesLib.getTerminalThemeLabel("solarized-dark", "zh-TW"), "日光深藍");

  assert.equal(themesLib.getTerminalThemeLabel("arc-obsidian", "en"), "Arc Obsidian");
  assert.equal(themesLib.getTerminalThemeLabel("one-dark", "en"), "One Dark Pro");

  assert.equal(i18nLib.translate("settings.cursor.bar", "zh-CN"), "竖线");
  assert.equal(i18nLib.translate("settings.cursor.block", "zh-CN"), "方块");
  assert.equal(i18nLib.translate("settings.cursor.underline", "zh-CN"), "下划线");
  assert.equal(i18nLib.translate("settings.cursor.bar", "zh-TW"), "垂直線");
  assert.equal(i18nLib.translate("settings.cursor.block", "zh-TW"), "方塊");
  assert.equal(i18nLib.translate("settings.cursor.underline", "zh-TW"), "底線");
  assert.equal(i18nLib.translate("settings.cursor.bar", "en"), "Bar");
  assert.equal(i18nLib.translate("settings.cursor.block", "en"), "Block");
  assert.equal(i18nLib.translate("settings.cursor.underline", "en"), "Underline");
});

test("legalDocs i18n & licenseErrors: localized privacy/EULA documents and structured license error mapping", async () => {
  await i18nLib.loadLocalePack("zh-TW");
  const hanRe = /[\u3400-\u9fff]/;

  const privCn = legalDocs.getArcShellLegalDoc("privacy", "zh-CN");
  const privTw = legalDocs.getArcShellLegalDoc("privacy", "zh-TW");
  const privEn = legalDocs.getArcShellLegalDoc("privacy", "en");
  const privDe = legalDocs.getArcShellLegalDoc("privacy", "de");
  assert.equal(privCn.title, legalDocs.ARCSHELL_PRIVACY_DOC.title);
  assert.ok(privTw.title.includes("隱私權政策"));
  assert.ok(privEn.title.includes("Privacy Policy"));
  assert.equal(hanRe.test(JSON.stringify(privEn)), false, "English privacy doc must contain zero CJK Han");
  assert.equal(privDe.title, privEn.title, "Non-zh locales fall back to complete English legal doc");

  const termsCn = legalDocs.getArcShellLegalDoc("terms", "zh-CN");
  const termsTw = legalDocs.getArcShellLegalDoc("terms", "zh-TW");
  const termsEn = legalDocs.getArcShellLegalDoc("terms", "en");
  assert.equal(termsCn.title, legalDocs.ARCSHELL_TERMS_DOC.title);
  assert.ok(termsTw.title.includes("最終使用者授權合約"));
  assert.ok(termsEn.title.includes("End-User License Agreement"));
  assert.equal(hanRe.test(JSON.stringify(termsEn)), false, "English EULA doc must contain zero CJK Han");

  // LegalDocModal and PrivacyConsentModal must not contain hardcoded CJK Han
  for (const rel of ["src/components/LegalDocModal.tsx", "src/components/PrivacyConsentModal.tsx"]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(hanRe.test(src), false, `${rel} must use i18n keys instead of hardcoded CJK`);
  }

  // License error localization (both structured codes and legacy Chinese strings)
  assert.equal(
    licenseLease.localizeLicenseError("[LIC_ERR_SIG_INVALID] bad sig", "en"),
    "Ed25519 signature verification failed: the license key is tampered or not officially issued."
  );
  assert.equal(
    licenseLease.localizeLicenseError(
      "[LIC_ERR_MACHINE_MISMATCH:AS-1111|AS-2222] mismatch",
      "en"
    ),
    "Device fingerprint mismatch: this license is bound to AS-1111, but this device is AS-2222."
  );
  assert.equal(
    licenseLease.localizeLicenseError(
      "[LIC_ERR_LOCAL_FILE_INVALID] [LIC_ERR_CLOCK_SKEW] skew",
      "zh-TW"
    ),
    "本機授權檔驗證未通過：系統時間異常：目前裝置時間早於授權簽發時間超過 24 小時，請校正系統時鐘後重試"
  );
  assert.equal(
    licenseLease.localizeLicenseError("Ed25519 签名校验失败：授权码被篡改或非官方签发", "en"),
    "Ed25519 signature verification failed: the license key is tampered or not officially issued."
  );
});

test("NSIS multi-language installer license: UTF-8 BOM + CRLF EULA files and 18-language mapping", () => {
  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(ROOT, "src-tauri/tauri.conf.json"), "utf8")
  );
  assert.equal(tauriConf.bundle.windows.nsis.template, "./windows/installer.nsi");
  assert.equal(tauriConf.app.security.csp.includes("api.github.com"), false);
  assert.equal(/Rust|Tauri|React|ArkTS/i.test(tauriConf.bundle.longDescription), false);

  const installerNsi = fs.readFileSync(
    path.join(ROOT, "src-tauri/windows/installer.nsi"),
    "utf8"
  );
  assert.equal(installerNsi.includes('!insertmacro MUI_PAGE_LICENSE "$(FWPT_LicenseData)"'), true);
  assert.equal(installerNsi.includes('!include "${FWPT_WINDOWS_DIR}\\licenses.nsh"'), true);

  const hooksBuf = fs.readFileSync(path.join(ROOT, "src-tauri/windows/hooks.nsh"));
  assert.deepEqual([...hooksBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], "hooks.nsh must be UTF-8 with BOM");
  const hooksText = hooksBuf.subarray(3).toString("utf8");
  assert.equal(hooksText.includes('!define FWPT_WINDOWS_DIR "${__FILEDIR__}"'), true);
  assert.equal(hooksText.includes("!define /ifndef FWPT_LICENSE_LANGSTRING"), true);
  assert.equal(hooksText.includes("MUI_LANGDLL_WINDOWTITLE"), true);
  assert.equal(hooksText.includes("MUI_LANGDLL_INFO"), true);

  const licensesNsh = fs.readFileSync(
    path.join(ROOT, "src-tauri/windows/licenses.nsh"),
    "utf8"
  );
  const langLines = licensesNsh
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith("LicenseLangString FWPT_LicenseData "));
  assert.equal(langLines.length, tauriConf.bundle.windows.nsis.languages.length);
  assert.equal(
    licensesNsh.includes('${LANG_SIMPCHINESE} "${FWPT_WINDOWS_DIR}\\licenses\\EULA.zh-CN.txt"'),
    true
  );
  assert.equal(
    licensesNsh.includes('${LANG_TRADCHINESE} "${FWPT_WINDOWS_DIR}\\licenses\\EULA.zh-TW.txt"'),
    true
  );

  for (const name of ["EULA.en.txt", "EULA.zh-CN.txt", "EULA.zh-TW.txt"]) {
    const buf = fs.readFileSync(path.join(ROOT, "src-tauri/windows/licenses", name));
    assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${name} must have UTF-8 BOM`);
    const text = buf.subarray(3).toString("utf8");
    assert.equal(text.includes("\r\n"), true, `${name} must use CRLF`);
    assert.equal(/(?<!\r)\n/.test(text), false, `${name} must not contain bare LF`);
    assert.equal(/github/i.test(text), false, `${name} must not mention GitHub`);
    assert.equal(/WebView2|Tauri|Rust|React|ArkTS|xterm\.js/i.test(text), false, `${name} must not expose tech stack`);
    if (name === "EULA.en.txt") {
      assert.equal(/[\u3400-\u9fff]/.test(text), false, "EULA.en.txt must be pure English");
    }
  }
});
