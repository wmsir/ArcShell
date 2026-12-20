import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  Copy,
  KeyRound,
  Loader2,
  Play,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { bridge } from "../lib/bridge";
import { getPaneRecentText } from "../lib/terminalRegistry";
import { collectLeafPanes, useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { AiChatMessage, AiSuggestedCommand, McpRiskLevel } from "../types";

interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  needsKey: boolean;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    needsKey: true,
  },
  {
    id: "dashscope",
    label: "通义千问 (DashScope)",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    needsKey: true,
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4-plus",
    needsKey: true,
  },
  {
    id: "moonshot",
    label: "Kimi (Moonshot)",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
    needsKey: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    needsKey: true,
  },
  {
    id: "anthropic",
    label: "Anthropic Claude (原生)",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-20250514",
    needsKey: true,
  },
  {
    id: "gemini",
    label: "Google Gemini (原生)",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
    needsKey: true,
  },
  {
    id: "ollama",
    label: "Ollama 本地模型",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5-coder:7b",
    needsKey: false,
  },
  {
    id: "custom",
    label: "自定义 OpenAI 兼容",
    baseUrl: "",
    model: "",
    needsKey: true,
  },
];

interface ChatEntry {
  id: string;
  role: "user" | "assistant";
  content: string;
  commands?: AiSuggestedCommand[];
  model?: string;
  durationMs?: number;
  redactedCount?: number;
}

const RISK_STYLE: Record<McpRiskLevel, { label: string; cls: string }> = {
  low: {
    label: "低风险",
    cls: "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)] border-[var(--sig-emerald)]/35",
  },
  medium: {
    label: "中风险",
    cls: "bg-[var(--sig-amber)]/15 text-[var(--sig-amber)] border-[var(--sig-amber)]/35",
  },
  high: {
    label: "高风险",
    cls: "bg-[var(--sig-crimson)]/15 text-[var(--sig-crimson)] border-[var(--sig-crimson)]/35",
  },
  critical: {
    label: "极高危",
    cls: "bg-[var(--sig-crimson)]/25 text-[var(--sig-crimson)] border-[var(--sig-crimson)]",
  },
};

export const AiAssistantPanel: React.FC = () => {
  const {
    aiOpen,
    setAiOpen,
    aiDraft,
    clearAiDraft,
    settings,
    updateSettings,
    saveAiApiKey,
    tabs,
    activeTabId,
    sessions,
    latestTelemetry,
    sendCommandToActive,
    pushComposeDraft,
    openSnippetModal,
  } = useAppStore(
    useShallow((s) => ({
      aiOpen: s.aiOpen,
      setAiOpen: s.setAiOpen,
      aiDraft: s.aiDraft,
      clearAiDraft: s.clearAiDraft,
      settings: s.settings,
      updateSettings: s.updateSettings,
      saveAiApiKey: s.saveAiApiKey,
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
      latestTelemetry: s.latestTelemetry,
      sendCommandToActive: s.sendCommandToActive,
      pushComposeDraft: s.pushComposeDraft,
      openSnippetModal: s.openSnippetModal,
    }))
  );

  const [mode, setMode] = useState<"generate" | "explain" | "chat">("generate");
  const [prompt, setPrompt] = useState("");
  const [attachedContext, setAttachedContext] = useState("");
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [confirmCmd, setConfirmCmd] = useState<string | null>(null);
  const abortCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortCtrlRef.current?.abort();
      abortCtrlRef.current = null;
    };
  }, []);

  const handleStopStream = () => {
    if (!abortCtrlRef.current) return;
    abortCtrlRef.current.abort();
    abortCtrlRef.current = null;
  };

  const aiCfg = useMemo(
    () => ({
      provider: settings.ai?.provider || "deepseek",
      baseUrl: settings.ai?.baseUrl || "https://api.deepseek.com/v1",
      model: settings.ai?.model || "deepseek-chat",
      hasApiKey: Boolean(settings.ai?.hasApiKey),
      temperature: settings.ai?.temperature ?? 0.2,
      maxTokens: settings.ai?.maxTokens ?? 1200,
      redactContext: settings.ai?.redactContext ?? true,
    }),
    [settings.ai]
  );

  const [provider, setProvider] = useState(aiCfg.provider);
  const [baseUrl, setBaseUrl] = useState(aiCfg.baseUrl);
  const [model, setModel] = useState(aiCfg.model);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [redactContext, setRedactContext] = useState(aiCfg.redactContext);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setProvider(aiCfg.provider);
    setBaseUrl(aiCfg.baseUrl);
    setModel(aiCfg.model);
    setRedactContext(aiCfg.redactContext);
  }, [aiCfg]);

  useEffect(() => {
    if (!aiDraft) return;
    if (aiDraft.mode) setMode(aiDraft.mode);
    if (aiDraft.prompt) setPrompt(aiDraft.prompt);
    if (aiDraft.context) setAttachedContext(aiDraft.context);
    clearAiDraft();
  }, [aiDraft, clearAiDraft]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading]);

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const activePaneId = activeTab?.activePaneId ?? "";
  const focusedLeaf =
    activeTab && activeTab.viewMode !== "sftp"
      ? collectLeafPanes(activeTab.root).find((p) => p.paneId === activePaneId)
      : undefined;
  const activeSession = focusedLeaf
    ? sessions[focusedLeaf.sessionId] ?? (activeTab ? sessions[activeTab.primarySessionId] : undefined)
    : activeTab
    ? sessions[activeTab.primarySessionId]
    : undefined;
  const activeMetrics = activeSession ? latestTelemetry[activeSession.sessionId] : undefined;

  if (!aiOpen) return null;

  const handleCaptureTerminal = () => {
    if (!activePaneId) {
      toast.info("当前没有活跃的终端窗格");
      return;
    }
    const text = getPaneRecentText(activePaneId, 60);
    if (!text.trim()) {
      toast.info("当前终端暂无可抓取输出");
      return;
    }
    setAttachedContext(text);
    setMode("explain");
    toast.success(`已抓取当前终端最近 ${text.split("\n").length} 行输出（发送前自动脱敏）`);
  };

  const handleSelectPreset = (id: string) => {
    setProvider(id);
    const preset = PROVIDER_PRESETS.find((p) => p.id === id);
    if (preset && id !== "custom") {
      setBaseUrl(preset.baseUrl);
      setModel(preset.model);
    }
  };

  const handleSaveConfig = async () => {
    try {
      await updateSettings({
        ai: {
          ...aiCfg,
          provider,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          redactContext,
        },
      });
      if (apiKeyInput.trim()) {
        await saveAiApiKey(apiKeyInput.trim());
        setApiKeyInput("");
      }
      setConfigOpen(false);
      toast.success("AI 模型配置已安全保存（API Key 已入钥匙串密库）");
    } catch (err) {
      toast.error(`保存 AI 配置失败: ${String(err)}`);
    }
  };

  const handleSend = async (overridePrompt?: string) => {
    const q = (overridePrompt ?? prompt).trim();
    if (!q || loading) return;

    const userMsg: ChatEntry = {
      id: `u-${Date.now()}`,
      role: "user",
      content: attachedContext ? `${q}\n（已附带 ${attachedContext.split("\n").length} 行终端上下文）` : q,
    };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    if (!overridePrompt) setPrompt("");
    setLoading(true);
    setConfirmCmd(null);

    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;
    const streamMsgId = `a-${Date.now()}`;
    setMessages([...nextMessages, { id: streamMsgId, role: "assistant", content: "" }]);
    try {
      const history: AiChatMessage[] = messages.slice(-6).map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const resp = await bridge.aiChatStream(
        {
          mode,
          prompt: q,
          terminalContext: attachedContext || null,
          hostLabel: activeSession?.hostLabel || null,
          osHint: activeMetrics ? `${activeMetrics.osName} (${activeMetrics.arch})` : null,
          history,
        },
        (delta) => {
          if (ctrl.signal.aborted) return;
          setMessages((prev) =>
            prev.map((m) => (m.id === streamMsgId ? { ...m, content: m.content + delta } : m))
          );
        },
        ctrl.signal
      );
      if (ctrl.signal.aborted) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === streamMsgId
            ? {
                ...m,
                content: resp.reply,
                commands: resp.commands,
                model: resp.model,
                durationMs: resp.durationMs,
                redactedCount: resp.redactedSecretCount,
              }
            : m
        )
      );
      setAttachedContext("");
    } catch (err) {
      const isAbort =
        ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError");
      if (isAbort) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === streamMsgId
              ? { ...m, content: m.content ? `${m.content}\n\n（已停止生成）` : "（已停止生成）" }
              : m
          )
        );
        toast.info("已停止 AI 生成");
      } else {
        const msg = String(err);
        toast.error(msg);
        if (msg.includes("API Key")) {
          setConfigOpen(true);
        }
        setMessages((prev) =>
          prev.map((m) => (m.id === streamMsgId ? { ...m, content: `请求失败：${msg}` } : m))
        );
      }
    } finally {
      if (abortCtrlRef.current === ctrl) {
        abortCtrlRef.current = null;
      }
      setLoading(false);
    }
  };

  const handleRunCommand = async (item: AiSuggestedCommand) => {
    const risky = item.riskLevel === "high" || item.riskLevel === "critical";
    if (risky && confirmCmd !== item.command) {
      setConfirmCmd(item.command);
      toast.warning("检测到高危命令，请再次点击「确认执行」或先插入编排栏审查");
      return;
    }
    setConfirmCmd(null);
    await sendCommandToActive(item.command, true, false);
    toast.success("已发送到当前终端执行");
  };

  return (
    <aside className="w-[340px] shrink-0 bg-[var(--bg-surface)] border-l border-[var(--border-hairline)] flex flex-col select-none">
      {/* Header */}
      <div className="px-3 py-2.5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-4 h-4 text-[var(--sig-violet)] shrink-0" />
          <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
            AI 运维助手
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[10px] font-mono-code text-[var(--text-secondary)] truncate max-w-[110px]">
            {aiCfg.model}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setConfigOpen((v) => !v)}
            className={`p-1 rounded cursor-pointer ${
              configOpen || (!aiCfg.hasApiKey && aiCfg.provider !== "ollama")
                ? "bg-[var(--sig-violet)]/15 text-[var(--sig-violet)]"
                : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
            }`}
            title="配置模型与 API Key (BYOK)"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setMessages([])}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title="清空对话"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setAiOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
            title="关闭 AI 助手 (Ctrl+I)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Collapsible BYOK Model Config */}
      {configOpen && (
        <div className="p-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 space-y-2 text-[11.5px]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--text-primary)] flex items-center gap-1">
              <KeyRound className="w-3.5 h-3.5 text-[var(--sig-amber)]" />
              <span>自带 API Key (BYOK)</span>
            </span>
            <span className="text-[10px] text-[var(--sig-emerald)] flex items-center gap-0.5">
              <ShieldCheck className="w-3 h-3" />
              密库加密
            </span>
          </div>

          <select
            value={provider}
            onChange={(e) => handleSelectPreset(e.target.value)}
            className="w-full h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
          >
            {PROVIDER_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="API Base URL (如 https://api.deepseek.com/v1)"
            className="w-full h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none"
          />

          <input
            type="text"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="模型名称 (如 deepseek-chat / qwen-plus)"
            className="w-full h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none"
          />

          <div className="flex items-center gap-1.5">
            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                aiCfg.hasApiKey
                  ? "已保存加密 API Key（留空保持不变）"
                  : provider === "ollama"
                  ? "Ollama 本地模型无需 API Key"
                  : "输入 API Key (sk-...)"
              }
              className="flex-1 h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] font-mono-code text-[11px] text-[var(--text-primary)] outline-none"
            />
            {aiCfg.hasApiKey && (
              <button
                type="button"
                onClick={async () => {
                  await saveAiApiKey(null);
                  toast.info("已清除保存的 AI API Key");
                }}
                className="h-7 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[10.5px] text-[var(--sig-crimson)] cursor-pointer"
              >
                清除
              </button>
            )}
          </div>

          <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
            <input
              type="checkbox"
              checked={redactContext}
              onChange={(e) => setRedactContext(e.target.checked)}
            />
            <span>发送终端输出前自动脱敏密码/私钥/AK-SK/JWT</span>
          </label>

          <div className="flex justify-end gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => setConfigOpen(false)}
              className="h-6 px-2.5 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleSaveConfig()}
              className="h-6 px-3 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-semibold cursor-pointer"
            >
              保存配置
            </button>
          </div>
        </div>
      )}

      {/* Mode Switch + Capture Terminal Output */}
      <div className="px-2.5 py-2 border-b border-[var(--border-hairline)] flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1">
          {(
            [
              ["generate", "生成命令"],
              ["explain", "诊断报错"],
              ["chat", "自由问答"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className={`px-2 py-0.5 rounded-[4px] text-[11px] cursor-pointer transition-colors ${
                mode === id
                  ? "bg-[var(--sig-violet)]/15 text-[var(--sig-violet)] font-semibold border border-[var(--sig-violet)]/40"
                  : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleCaptureTerminal}
          className="h-6 px-2 rounded bg-[var(--bg-void)] border border-[var(--border-hairline)] hover:border-[var(--accent)] text-[10.5px] text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
          title="抓取当前终端末尾 60 行输出（发送前自动脱敏）"
        >
          <Terminal className="w-3 h-3 text-[var(--accent)]" />
          <span>抓取终端</span>
        </button>
      </div>

      {/* Chat Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-2.5 space-y-2.5 select-text">
        {messages.length === 0 ? (
          <div className="space-y-2.5 py-2">
            <div className="p-2.5 rounded-[7px] bg-[var(--bg-void)]/75 border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
              <div className="font-medium text-[var(--text-primary)] mb-1">
                安全内嵌 AI 终端助手（BYOK）
              </div>
              用自然语言生成 Shell 命令、抓取报错一键诊断。所有请求经本地安全代理发出，发送前自动脱敏凭据，生成命令自动进行高危风险评级。
            </div>
            <div className="space-y-1">
              <div className="text-[10.5px] text-[var(--text-muted)] px-0.5">快捷运维场景</div>
              {[
                "排查当前服务器磁盘占用 Top 10 目录与大文件",
                "检查 Nginx 502 错误并统计最近 10 分钟 Top 10 来源 IP",
                "查看占用内存和 CPU 最高的 Docker 容器并清理悬空镜像",
                "查看所有 failed 状态的 systemd 服务及其最近错误日志",
              ].map((presetQ) => (
                <button
                  key={presetQ}
                  type="button"
                  onClick={() => void handleSend(presetQ)}
                  className="w-full text-left px-2.5 py-1.5 rounded-[6px] bg-[var(--bg-void)]/60 border border-[var(--border-hairline)] hover:border-[var(--sig-violet)]/60 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  {presetQ}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`rounded-[8px] p-2.5 text-[11.5px] leading-relaxed space-y-2 ${
                m.role === "user"
                  ? "bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-[var(--text-primary)] ml-5"
                  : "bg-[var(--bg-void)]/80 border border-[var(--border-hairline)] text-[var(--text-primary)]"
              }`}
            >
              <div className="whitespace-pre-wrap break-words">{m.content}</div>

              {m.commands && m.commands.length > 0 && (
                <div className="space-y-1.5 pt-1 border-t border-[var(--border-hairline)]/70">
                  {m.commands.map((cmdItem, idx) => {
                    const riskMeta = RISK_STYLE[cmdItem.riskLevel] || RISK_STYLE.low;
                    const needsConfirm = confirmCmd === cmdItem.command;
                    return (
                      <div
                        key={`${m.id}-${idx}`}
                        className="rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-2 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[9.5px] font-semibold inline-flex items-center gap-1 ${riskMeta.cls}`}
                          >
                            {(cmdItem.riskLevel === "high" || cmdItem.riskLevel === "critical") && (
                              <AlertTriangle className="w-2.5 h-2.5" />
                            )}
                            {riskMeta.label}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                void bridge.copyText(cmdItem.command);
                                toast.success("已复制命令");
                              }}
                              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                              title="复制命令"
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                pushComposeDraft(cmdItem.command);
                                toast.success("已填入底部编排栏，审查后可发送");
                              }}
                              className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[10px] text-[var(--text-primary)] cursor-pointer"
                              title="插入编排栏审查或集群广播"
                            >
                              编排栏
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openSnippetModal({
                                  id: "",
                                  title: cmdItem.command.slice(0, 32),
                                  category: "AI",
                                  command: cmdItem.command,
                                  description: "由 ArcShell AI 运维助手生成",
                                  autoEnter: true,
                                  tags: ["ai"],
                                  favorite: false,
                                })
                              }
                              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                              title="收藏为命令片段"
                            >
                              <BookmarkPlus className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRunCommand(cmdItem)}
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold flex items-center gap-0.5 cursor-pointer ${
                                needsConfirm
                                  ? "bg-[var(--sig-crimson)] text-white"
                                  : "bg-[var(--accent)] text-[var(--accent-fg)]"
                              }`}
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              <span>{needsConfirm ? "确认执行" : "执行"}</span>
                            </button>
                          </div>
                        </div>
                        <pre className="text-[11px] font-mono-code text-[var(--text-primary)] overflow-x-auto whitespace-pre-wrap break-all bg-[var(--bg-void)] px-2 py-1.5 rounded">
                          {cmdItem.command}
                        </pre>
                        {cmdItem.riskReasons.length > 0 && (
                          <div className="text-[10px] text-[var(--sig-amber)]">
                            风险提示：{cmdItem.riskReasons.join("；")}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {m.role === "assistant" && m.model && (
                <div className="flex items-center justify-between text-[9.5px] text-[var(--text-muted)] pt-0.5">
                  <span>
                    {m.model} · {m.durationMs ?? 0}ms
                  </span>
                  {Boolean(m.redactedCount && m.redactedCount > 0) && (
                    <span className="text-[var(--sig-emerald)]">
                      已自动脱敏 {m.redactedCount} 处敏感凭据
                    </span>
                  )}
                </div>
              )}
            </div>
          ))
        )}
        {loading && (
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-secondary)] px-1">
            <div className="flex items-center gap-2 min-w-0">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--sig-violet)] shrink-0" />
              <span className="truncate">正在分析并生成安全指令...</span>
            </div>
            <button
              type="button"
              onClick={handleStopStream}
              className="h-6 px-2 rounded bg-[var(--sig-crimson)]/15 border border-[var(--sig-crimson)]/40 text-[var(--sig-crimson)] hover:bg-[var(--sig-crimson)]/25 text-[10.5px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              <span>停止</span>
            </button>
          </div>
        )}
      </div>

      {/* Attached Context Preview */}
      {attachedContext && (
        <div className="mx-2.5 mb-1.5 px-2 py-1 rounded bg-[var(--sig-violet)]/10 border border-[var(--sig-violet)]/35 flex items-center justify-between gap-2 text-[10.5px]">
          <span className="text-[var(--sig-violet)] truncate">
            已附加终端上下文（{attachedContext.split("\n").length} 行，发送前脱敏）
          </span>
          <button
            type="button"
            onClick={() => setAttachedContext("")}
            className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Input Area */}
      <div className="p-2.5 border-t border-[var(--border-hairline)] space-y-1.5">
        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSend();
            }
          }}
          placeholder={
            mode === "explain"
              ? "描述遇到的问题，或点上方「抓取终端」后直接按 Enter 诊断..."
              : "输入需求，例如：查找 7 天前大于 50MB 的日志文件并打包..."
          }
          className="w-full p-2 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-hairline)] focus:border-[var(--sig-violet)] outline-none text-[11.5px] text-[var(--text-primary)] resize-none"
        />
        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>Enter 发送 · Shift+Enter 换行</span>
          {loading ? (
            <button
              type="button"
              onClick={handleStopStream}
              className="h-7 px-3 rounded-[5px] bg-[var(--sig-crimson)] text-white text-[11.5px] font-semibold flex items-center gap-1 cursor-pointer hover:brightness-110"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>停止生成</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!prompt.trim()}
              onClick={() => void handleSend()}
              className="h-7 px-3 rounded-[5px] bg-[var(--sig-violet)] text-[var(--accent-fg)] text-[11.5px] font-semibold flex items-center gap-1 disabled:opacity-45 cursor-pointer hover:brightness-110"
            >
              <Send className="w-3 h-3" />
              <span>发送</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
};
