import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  LogOut,
  MessageSquarePlus,
  RefreshCw,
  Send,
  ShieldAlert,
  Star,
  UserCircle2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { APP_VERSION } from "../lib/appVersion";
import { bridge } from "../lib/bridge";
import { useI18n } from "../lib/i18n";
import type { LegalDocTab } from "../lib/legalDocs";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import type { FeedbackTicketItem, FwptAccountView } from "../types";
import { LegalDocModal } from "./LegalDocModal";

const CATEGORIES: Array<{ value: "bug" | "feature" | "ux" | "license" | "other"; label: string }> = [
  { value: "feature", label: "功能建议" },
  { value: "bug", label: "故障 / Bug" },
  { value: "ux", label: "交互体验" },
  { value: "license", label: "商业授权" },
  { value: "other", label: "其他" },
];

const STATUS_LABEL: Record<string, string> = {
  open: "待受理",
  in_progress: "处理中",
  replied: "官方已回复",
  resolved: "已解决",
  closed: "已关闭",
};

function renderInlineTokens(
  template: string,
  renderers: Record<string, React.ReactNode>
): React.ReactNode[] {
  return template.split(/(\{[a-zA-Z0-9_.]+\})/g).map((part, idx) => {
    const match = part.match(/^\{([a-zA-Z0-9_.]+)\}$/);
    if (match && Object.prototype.hasOwnProperty.call(renderers, match[1])) {
      return <React.Fragment key={idx}>{renderers[match[1]]}</React.Fragment>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const AccountFeedbackModal: React.FC = () => {
  const { t } = useI18n();
  const {
    feedbackModalOpen,
    setFeedbackModalOpen,
    setFeedbackUnreadCount,
    hosts,
  } = useAppStore(
    useShallow((s) => ({
      feedbackModalOpen: s.feedbackModalOpen,
      setFeedbackModalOpen: s.setFeedbackModalOpen,
      setFeedbackUnreadCount: s.setFeedbackUnreadCount,
      hosts: s.hosts,
    }))
  );
  const [account, setAccount] = useState<FwptAccountView>({
    loggedIn: false,
    sub: "",
    name: "",
    email: "",
    role: "",
  });
  const [authTab, setAuthTab] = useState<"login" | "register">("login");
  const [viewTab, setViewTab] = useState<"submit" | "mine" | "account">("submit");

  // Auth form
  const [accInput, setAccInput] = useState("");
  const [pwdInput, setPwdInput] = useState("");
  const [emailInput, setEmailInput] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  // Feedback form
  const [category, setCategory] = useState<"bug" | "feature" | "ux" | "license" | "other">("feature");
  const [rating, setRating] = useState(5);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [contact, setContact] = useState("");
  const [includeDiag, setIncludeDiag] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Tickets
  const [tickets, setTickets] = useState<FeedbackTicketItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [loadingTickets, setLoadingTickets] = useState(false);

  // Delete account (PIPL)
  const [deletePwd, setDeletePwd] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [legalDocTab, setLegalDocTab] = useState<LegalDocTab | null>(null);

  const loadAccountAndTickets = async () => {
    try {
      const acc = await bridge.getFwptAccount();
      setAccount(acc);
      if (acc.loggedIn) {
        if (!contact && acc.email) setContact(acc.email);
        setLoadingTickets(true);
        try {
          const data = await bridge.listMyFeedbacks();
          setTickets(data.items || []);
          const cnt = data.unread_count || 0;
          setUnread(cnt);
          setFeedbackUnreadCount(cnt);
        } catch {
          // ignore offline transient errors
        } finally {
          setLoadingTickets(false);
        }
      } else {
        setTickets([]);
        setUnread(0);
        setFeedbackUnreadCount(0);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (feedbackModalOpen) {
      void loadAccountAndTickets();
    }
  }, [feedbackModalOpen]);

  useEffect(() => {
    if (!feedbackModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setFeedbackModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [feedbackModalOpen, setFeedbackModalOpen]);

  if (!feedbackModalOpen) return null;

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    try {
      const next =
        authTab === "login"
          ? await bridge.loginFwptAccount(accInput.trim(), pwdInput)
          : await bridge.registerFwptAccount(accInput.trim(), pwdInput, emailInput.trim());
      setAccount(next);
      setPwdInput("");
      toast.success(authTab === "login" ? `欢迎回来，${next.name}` : `注册成功，欢迎 ${next.name}`);
      await loadAccountAndTickets();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    await bridge.logoutFwptAccount();
    setAccount({ loggedIn: false, sub: "", name: "", email: "", role: "" });
    setTickets([]);
    setUnread(0);
    setFeedbackUnreadCount(0);
    toast.info("已退出 FWPT 通行证账号");
  };

  const handleDeleteAccount = async () => {
    if (!deletePwd) {
      toast.error("请输入当前账号密码以确认注销");
      return;
    }
    setDeleting(true);
    try {
      const msg = await bridge.deleteFwptAccount(deletePwd);
      setDeletePwd("");
      setAccount({ loggedIn: false, sub: "", name: "", email: "", role: "" });
      setTickets([]);
      setUnread(0);
      setFeedbackUnreadCount(0);
      toast.success(msg || "账号已永久注销");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (content.trim().length < 4) {
      toast.error("反馈内容请至少填写 4 个字");
      return;
    }
    setSubmitting(true);
    try {
      const res = await bridge.submitAppFeedback({
        category,
        rating,
        title: title.trim(),
        content: content.trim(),
        contact: contact.trim(),
        includeDiagnostics: includeDiag,
        diagnosticsSummary: includeDiag
          ? {
              app: "ArcShell",
              version: APP_VERSION,
              hostCount: hosts.length,
              userAgent: navigator.userAgent.slice(0, 120),
            }
          : undefined,
      });
      const ticketNo = res?.data?.ticket_no || "";
      toast.success(ticketNo ? `反馈已提交（工单号 ${ticketNo}）` : "反馈已提交，感谢您的宝贵建议");
      setTitle("");
      setContent("");
      setViewTab("mine");
      await loadAccountAndTickets();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await bridge.markFeedbackRead(null, true);
      setTickets((prev) => prev.map((it) => ({ ...it, user_read: true })));
      setUnread(0);
      setFeedbackUnreadCount(0);
      toast.success("已全部标记为已读");
    } catch (err) {
      toast.error(String(err));
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setFeedbackModalOpen(false);
      }}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-[600px] max-h-[86vh] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] shadow-2xl flex flex-col overflow-hidden text-[12px]">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageSquarePlus className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              FWPT 通行证 · 意见反馈与官方回复
            </h2>
          </div>
          <button
            type="button"
            aria-label="关闭意见反馈窗口"
            onClick={() => setFeedbackModalOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-3.5">
          {!account.loggedIn ? (
            <div className="space-y-3">
              <div className="p-3 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
                {renderInlineTokens(t("account.loginBanner"), {
                  passport: (
                    <strong className="text-[var(--text-primary)]">
                      {t("account.passportName")}
                    </strong>
                  ),
                })}
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setAuthTab("login")}
                  className={`h-7 px-3 rounded-[5px] text-[11.5px] font-medium cursor-pointer ${
                    authTab === "login"
                      ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                      : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-hairline)]"
                  }`}
                >
                  登录通行证
                </button>
                <button
                  type="button"
                  onClick={() => setAuthTab("register")}
                  className={`h-7 px-3 rounded-[5px] text-[11.5px] font-medium cursor-pointer ${
                    authTab === "register"
                      ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                      : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-hairline)]"
                  }`}
                >
                  注册新账号
                </button>
              </div>

              <form onSubmit={(e) => void handleAuth(e)} className="space-y-2.5">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    {authTab === "login" ? "用户名 / 邮箱" : "用户名（至少 3 位）"}
                  </label>
                  <input
                    value={accInput}
                    onChange={(e) => setAccInput(e.target.value)}
                    placeholder={authTab === "login" ? "输入用户名或邮箱" : "字母/数字/下划线"}
                    required
                    className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-strong)] text-[var(--text-primary)]"
                  />
                </div>
                {authTab === "register" && (
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                      电子邮箱（选填，用于接收通知）
                    </label>
                    <input
                      type="email"
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="name@example.com"
                      className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-strong)] text-[var(--text-primary)]"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">密码</label>
                  <input
                    type="password"
                    value={pwdInput}
                    onChange={(e) => setPwdInput(e.target.value)}
                    placeholder={authTab === "login" ? "输入登录密码" : "至少 6 位密码"}
                    required
                    className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-strong)] text-[var(--text-primary)]"
                  />
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {renderInlineTokens(t("account.agreeNotice"), {
                      terms: (
                        <button
                          type="button"
                          onClick={() => setLegalDocTab("terms")}
                          className="text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          {t("account.termsLink")}
                        </button>
                      ),
                      privacy: (
                        <button
                          type="button"
                          onClick={() => setLegalDocTab("privacy")}
                          className="text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          {t("account.privacyLink")}
                        </button>
                      ),
                    })}
                  </span>
                  <button
                    type="submit"
                    disabled={authBusy}
                    className="h-8 px-4 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:brightness-110 disabled:opacity-60 cursor-pointer"
                  >
                    {authBusy ? "处理中..." : authTab === "login" ? "立即登录" : "注册并登录"}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Logged-in user strip & tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)]">
                <div className="flex items-center gap-2 min-w-0">
                  <UserCircle2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span className="font-semibold text-[var(--text-primary)] truncate">
                    {account.name || account.sub}
                  </span>
                  {account.email && (
                    <span className="text-[11px] text-[var(--text-muted)] truncate">
                      {account.email}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setViewTab("submit")}
                    className={`h-7 px-2.5 rounded-[5px] text-[11px] cursor-pointer ${
                      viewTab === "submit"
                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                        : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-hairline)]"
                    }`}
                  >
                    提交反馈
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setViewTab("mine");
                      void loadAccountAndTickets();
                    }}
                    className={`h-7 px-2.5 rounded-[5px] text-[11px] inline-flex items-center gap-1 cursor-pointer ${
                      viewTab === "mine"
                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                        : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-hairline)]"
                    }`}
                  >
                    <span>我的反馈</span>
                    {unread > 0 && (
                      <span className="px-1.5 rounded-full bg-[var(--sig-crimson)] text-white text-[10px]">
                        {unread}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewTab("account")}
                    className={`h-7 px-2.5 rounded-[5px] text-[11px] cursor-pointer ${
                      viewTab === "account"
                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                        : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-hairline)]"
                    }`}
                  >
                    账号安全
                  </button>
                </div>
              </div>

              {viewTab === "submit" && (
                <form onSubmit={(e) => void handleSubmitFeedback(e)} className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {CATEGORIES.map((c) => (
                        <button
                          key={c.value}
                          type="button"
                          onClick={() => setCategory(c.value)}
                          className={`h-7 px-2.5 rounded-[5px] text-[11px] cursor-pointer ${
                            category === c.value
                              ? "bg-[var(--accent-soft)] border border-[var(--accent)] text-[var(--accent)] font-medium"
                              : "bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1" title="满意度评分">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          type="button"
                          aria-label={`${n} 星`}
                          onClick={() => setRating(n)}
                          className="p-0.5 cursor-pointer"
                        >
                          <Star
                            className={`w-4 h-4 ${
                              n <= rating
                                ? "fill-amber-400 text-amber-400"
                                : "text-[var(--text-muted)]"
                            }`}
                          />
                        </button>
                      ))}
                    </div>
                  </div>

                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={120}
                    placeholder="简短标题（选填，例如：SFTP 断点续传建议）"
                    className="w-full h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-strong)] text-[var(--text-primary)]"
                  />

                  <textarea
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    rows={4}
                    maxLength={2000}
                    required
                    placeholder="请详细描述您遇到的问题、复现步骤或功能优化建议（至少 4 个字）..."
                    className="w-full p-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-strong)] text-[var(--text-primary)] resize-y"
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center">
                    <input
                      value={contact}
                      onChange={(e) => setContact(e.target.value)}
                      maxLength={120}
                      placeholder="联系方式（邮箱/微信，选填）"
                      className="h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--border-strong)] text-[var(--text-primary)]"
                    />
                    <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeDiag}
                        onChange={(e) => setIncludeDiag(e.target.checked)}
                      />
                      <span>附带脱敏运行摘要（版本号/系统架构，不含主机与凭据）</span>
                    </label>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={submitting}
                      className="h-8 px-4 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:brightness-110 inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{submitting ? "提交中..." : "提交反馈"}</span>
                    </button>
                  </div>
                </form>
              )}

              {viewTab === "mine" && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] text-[var(--text-secondary)]">
                      共 {tickets.length} 条工单{unread > 0 ? `（${unread} 条新回复）` : ""}
                    </span>
                    <div className="flex items-center gap-2">
                      {unread > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleMarkAllRead()}
                          className="h-6 px-2 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>全部已读</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void loadAccountAndTickets()}
                        disabled={loadingTickets}
                        className="h-6 px-2 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingTickets ? "animate-spin" : ""}`} />
                        <span>刷新</span>
                      </button>
                    </div>
                  </div>

                  {tickets.length === 0 ? (
                    <div className="p-6 text-center rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] text-[var(--text-muted)]">
                      暂无反馈记录，欢迎点击「提交反馈」向我们提出建议。
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[320px] overflow-y-auto pr-1">
                      {tickets.map((t) => (
                        <div
                          key={t.id}
                          className="p-3 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-mono-code text-[var(--text-muted)]">
                              {t.ticket_no} · {t.created_at}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10.5px] ${
                                t.admin_reply
                                  ? "bg-[var(--sig-emerald)]/15 text-[var(--sig-emerald)]"
                                  : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {STATUS_LABEL[t.status] || t.status}
                            </span>
                          </div>
                          {t.title && (
                            <div className="font-semibold text-[var(--text-primary)]">{t.title}</div>
                          )}
                          <p className="text-[11.5px] text-[var(--text-secondary)] whitespace-pre-wrap">
                            {t.content}
                          </p>
                          {t.admin_reply && (
                            <div className="mt-1.5 p-2.5 rounded-[6px] bg-[var(--accent-soft)]/50 border border-[var(--accent)]/30 space-y-1">
                              <div className="flex items-center justify-between text-[10.5px] text-[var(--accent)] font-semibold">
                                <span>官方回复 {!t.user_read && "· NEW"}</span>
                                <span className="font-normal text-[var(--text-muted)]">
                                  {t.replied_at}
                                </span>
                              </div>
                              <p className="text-[11.5px] text-[var(--text-primary)] whitespace-pre-wrap">
                                {t.admin_reply}
                              </p>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {viewTab === "account" && (
                <div className="space-y-3">
                  <div className="p-3 rounded-[8px] bg-[var(--bg-void)] border border-[var(--border-hairline)] flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-[var(--text-primary)]">
                        当前账号：{account.name || account.sub}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        退出仅清除本地登录凭证，不影响您本地保存的 SSH 主机与密钥。
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="h-7 px-3 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>退出登录</span>
                    </button>
                  </div>

                  <div className="p-3 rounded-[8px] bg-[var(--sig-crimson)]/8 border border-[var(--sig-crimson)]/35 space-y-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--sig-crimson)]">
                      <ShieldAlert className="w-4 h-4" />
                      <span>永久注销 FWPT 通行证账号（个人信息保护法自助注销通道）</span>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                      注销将立即撤销 FWPT 统一通行证全部登录令牌并匿名化云端账号标识（不可撤销）。本地 ArcShell 主机与密库不受影响。
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        type="password"
                        value={deletePwd}
                        onChange={(e) => setDeletePwd(e.target.value)}
                        placeholder="输入当前登录密码确认注销"
                        className="flex-1 h-8 px-2.5 rounded-[6px] bg-[var(--bg-void)] border border-[var(--sig-crimson)]/40 text-[var(--text-primary)]"
                      />
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => void handleDeleteAccount()}
                        className="h-8 px-3 rounded-[6px] bg-[var(--sig-crimson)] text-white text-[11.5px] font-medium hover:brightness-110 disabled:opacity-60 cursor-pointer"
                      >
                        {deleting ? "注销中..." : "确认永久注销"}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {legalDocTab && (
        <LegalDocModal initialTab={legalDocTab} onClose={() => setLegalDocTab(null)} />
      )}
    </div>
  );
};
