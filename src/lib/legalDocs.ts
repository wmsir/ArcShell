import { normalizeLocale } from "./i18nMessages";

export type LegalDocTab = "privacy" | "terms";

export interface LegalDocTable {
  headers: string[];
  rows: string[][];
}

export interface LegalDocSection {
  id: string;
  title: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: LegalDocTable;
  crossRef?: {
    label: string;
    targetTab: LegalDocTab;
  };
}

export interface LegalDocument {
  id: LegalDocTab;
  tabLabel: string;
  title: string;
  version: string;
  updatedAt: string;
  effectiveAt: string;
  summary: string;
  sections: LegalDocSection[];
}

export const LEGAL_OPERATOR = "fwpt.cn";
export const LEGAL_ICP = "陕ICP备2026025219号-1";
export const LEGAL_SUPPORT_EMAIL = "admin@fwpt.cn";

export const ARCSHELL_PRIVACY_DOC: LegalDocument = {
  id: "privacy",
  tabLabel: "隐私政策与信息清单",
  title: "ArcShell 隐私政策与信息清单",
  version: "v2.2.0",
  updatedAt: "2026年12月13日",
  effectiveAt: "2026年12月13日",
  summary:
    "ArcShell 坚持 100% 本地优先原则：您的主机配置、加密密库、密码、私钥、已知主机指纹、命令片段与终端会话内容均仅保存在您的本地设备，绝不上传至官方服务器；不集成任何第三方广告或商业追踪 SDK；公开版本检查、匿名活跃度统计（默认关闭）、FWPT OneID 账号/反馈、端到端加密 WebDAV 云同步与内置 AI 助手均为严格可选能力，随时可关闭，支持纯物理断网运行。",
  sections: [
    {
      id: "privacy-operator",
      title: "一、运营主体与适用范围",
      paragraphs: [
        "欢迎使用 ArcShell（应用标识：cn.fwpt.arcshell，以下简称“本软件”）。本软件由 fwpt.cn（主体备案号：陕ICP备2026025219号-1，联系邮箱：admin@fwpt.cn）开发与运营。",
        "本政策适用于 ArcShell 桌面端（Windows / macOS / Linux）、HarmonyOS 原生端及随附本地命令行组件（如 arcshell-mcp）。完整条款已内置于客户端，支持在无网络环境下随时离线查阅。",
      ],
    },
    {
      id: "privacy-local-first",
      title: "二、业务功能与本地数据处理说明（最小必要原则）",
      bullets: [
        "SSH / SFTP / Telnet 远程连接与终端运维：仅在您主动发起连接时，由您的设备直接与您配置的目标主机或跳板机通信。终端输入输出、命令历史、命令片段及 SFTP 文件传输内容绝不经过 fwpt.cn 服务器。",
        "本地加密密库与系统钥匙串保护：您的主机清单、登录密码、SSH 私钥、口令短语与已知主机指纹仅存储在本地应用数据目录（或便携模式下的 <exe>/config 目录），敏感凭据经本地密库加密并结合操作系统原生钥匙串（Windows Credential Manager / macOS Keychain / 系统安全凭据服务）保护，绝不向任何外部服务器上传。",
        "可选本地 AI / MCP 桥接（默认关闭）：仅在您主动启用本地 MCP 服务时监听本机回环地址，并通过本地生成的 Bearer Token 进行访问校验；任何经由 MCP 执行的操作均受您本地配置权限约束，绝不向官方服务器回传。",
        "可选 FWPT OneID 账号登录与工单反馈（完全自愿）：使用核心终端与运维功能无需登录任何账号。仅当您主动使用「账号与反馈」功能时，应用才会与官方统一认证中心（fwpt.cn）通信完成 OAuth PKCE 登录或提交您主动填写的反馈内容；本地令牌经操作系统钥匙串/主密库加密持久化，退出登录即清除。",
        "可选匿名版本活跃统计（默认关闭，须您同意并开启）：仅在您已同意本隐私政策且主动开启「设置 → 匿名使用统计」开关后，应用才会低频向 fwpt.cn 上报随机生成的匿名设备标识、操作系统平台/架构与当前应用版本号，用于评估多平台装机分布。该统计绝不采集主机计算机名（HOSTNAME）、用户名、服务器地址、账号凭据或终端内容；您可随时在设置中一键关闭。",
        "可选端到端加密云同步（WebDAV）与内置 AI 助手（BYOK）：云同步仅与您自行填写的 WebDAV 服务器通信，数据在离开本机前已经 Argon2id + AES-256-GCM 加密；内置 AI 助手仅在您主动发送提问时将您的提问与脱敏后的上下文直连您自行配置的模型 API 服务商，不经 fwpt.cn 中转。",
        "可选公开版本检查（可随时关闭）：桌面端仅在您允许「启动时检查更新」或手动点击「检查更新」时，向官方主站 fwpt.cn 发起只读 HTTPS GET 请求以获取公开版本号与发布说明。该请求不携带账号、设备指纹、主机信息或任何个人数据；物理隔离或涉密内网环境可在首次弹窗或「关于」窗口中一键关闭，实现 100% 纯物理断网运行。",
        "本地脱敏诊断日志（绝不自动上传）：运行日志与崩溃堆栈仅保存在本地 logs/ 目录。仅当您主动点击「导出脱敏诊断包」时才在本地生成纯文本文件，且导出前已自动脱敏过滤密码、私钥 PEM、Bearer Token 与代理凭据，绝不自动上报。",
        "商业授权纯离线验签：商业授权采用 Ed25519 离线签名校验，无需联网即可完成激活与验证；本机设备指纹仅在本地计算，仅在您主动复制并发送采购邮件时由您自行决定是否提供。",
      ],
    },
    {
      id: "privacy-collected-list",
      title: "三、《已收集个人信息清单》",
      paragraphs: [
        "核心 SSH / Telnet / 串口 / SFTP 运维功能无需注册或登录官方账号，不建立云端用户画像，不强制开启任何统计。以下清单完整说明本软件在本地运行与各可选联网场景中涉及的数据项：",
      ],
      table: {
        headers: [
          "信息类别",
          "具体内容",
          "使用场景",
          "处理目的",
          "存储位置",
          "保存期限",
          "是否上传服务器",
        ],
        rows: [
          [
            "主机与连接配置",
            "主机地址、端口、用户名、跳板机与分组标签",
            "建立 SSH / SFTP / Telnet 会话",
            "方便用户管理与连接目标服务器",
            "仅本机应用配置目录 / 便携目录",
            "直至用户手动删除或卸载清除",
            "否（绝不上传）",
          ],
          [
            "认证凭据与密库",
            "登录密码、SSH 私钥、口令、代理凭据",
            "主机身份认证",
            "完成用户主动发起的加密认证",
            "仅本机加密密库与系统钥匙串",
            "直至用户手动删除或清空密库",
            "否（绝不上传）",
          ],
          [
            "终端与运维数据",
            "已知主机指纹、命令片段、界面偏好设置",
            "终端安全校验与日常操作",
            "防止中间人攻击并保持界面偏好",
            "仅本机应用配置目录",
            "直至用户手动清除",
            "否（绝不上传）",
          ],
          [
            "本地诊断日志",
            "运行错误摘要与崩溃堆栈（已自动脱敏）",
            "故障排查与手动导出诊断包",
            "协助定位本地连接或闪退问题",
            "仅本机 logs/ 目录",
            "本地滚动保留，可随时手动删除",
            "否（仅用户手动导出分享）",
          ],
          [
            "商业授权信息（可选）",
            "Ed25519 离线授权凭证与本机设备指纹",
            "商业版离线激活校验",
            "本地验证商业授权有效性",
            "仅本机授权文件",
            "直至用户点击「移除本地授权」",
            "否（纯本地离线验签）",
          ],
          [
            "公开版本检查（可选）",
            "只读 HTTP 请求（不含账号/设备 ID/主机信息）",
            "用户启用自动检查更新或手动点击检查",
            "获取最新公开版本号与更新说明",
            "仅内存临时解析，不落盘追踪",
            "单次请求结束后即释放",
            "仅只读获取公开元数据（可关闭）",
          ],
          [
            "匿名版本活跃统计（默认关闭）",
            "随机匿名设备 ID、OS/架构、应用版本号（不含主机名/用户名/主机库）",
            "用户同意隐私政策且手动开启「匿名使用统计」",
            "统计多平台装机分布以优化兼容性与发版优先级",
            "fwpt.cn 统计接口（无个人身份关联）",
            "按匿名统计周期留存，关闭开关后立即停止发送",
            "仅用户主动开启后发送（默认否）",
          ],
          [
            "FWPT OneID 账号与工单反馈（可选）",
            "用户主动登录的 OAuth 令牌、账号展示名及主动提交的反馈文本",
            "用户主动点击登录或提交问题反馈",
            "关联官方统一账号并跟进用户反馈与售后支持",
            "本机加密密库（令牌）与 fwpt.cn 服务端（反馈）",
            "退出登录即删除本地令牌；反馈工单按售后周期保存",
            "仅用户主动登录/提交反馈时上传",
          ],
        ],
      },
    },
    {
      id: "privacy-sdk-list",
      title: "四、《第三方信息共享与 SDK 清单》",
      paragraphs: [
        "本软件严格遵守零追踪原则，不向任何第三方出售、出租或共享您的数据：",
      ],
      table: {
        headers: ["SDK / 第三方服务名称", "所属机构", "接入目的", "涉及个人信息", "接入状态"],
        rows: [
          ["第三方广告 / 商业推广 SDK", "无", "无", "无", "未接入（零广告）"],
          ["第三方数据统计 / 埋点 / 遥测 SDK", "无", "无", "无", "未接入（自研匿名统计默认关闭）"],
          ["第三方崩溃自动上报 / 推送 SDK", "无", "无", "无", "未接入（仅本地日志）"],
        ],
      },
    },
    {
      id: "privacy-security",
      title: "五、数据存储与安全保护措施",
      bullets: [
        "本地加密隔离：密库凭据使用强加密算法结合系统原生钥匙串保护，配置文件与日志均隔离存放于用户专属应用目录或便携配置目录。",
        "敏感信息防泄漏：诊断导出流程内置正则与字段脱敏过滤，自动屏蔽密码、私钥 PEM 内容、Bearer Token 及代理口令。",
        "最小网络攻击面：未开启更新检查与匿名统计且未主动登录/同步/使用 AI 时，软件除您主动发起的远程主机连接外不发起任何后台网络通信。",
      ],
    },
    {
      id: "privacy-minors",
      title: "六、未成年人保护",
      paragraphs: [
        "本软件主要面向具备专业开发与系统运维能力的成年人提供服务。如未成年人在学习场景中使用本软件，应在父母或其他法定监护人的阅读、指导及同意下使用。本软件本身不收集任何个人身份信息。",
      ],
    },
    {
      id: "privacy-rights-contact",
      title: "七、您的权利与联系方式",
      bullets: [
        "查阅、导出与删除权：您拥有对本机全部主机配置、命令片段、授权文件与日志的完全控制权，可随时在软件内或本地配置目录中查阅、备份导出或彻底删除。",
        "撤回同意与关闭联网：您可随时在「关于」或「设置」窗口关闭「启动时检查更新」与「匿名使用统计」，在「账号与反馈」中退出登录清除本地令牌，或在卸载软件时一并删除本地应用数据目录以彻底清除全部本地数据。",
        "隐私与合规联系：如您对本政策有任何疑问、建议或合规咨询，请发送邮件至 admin@fwpt.cn。运营方 fwpt.cn（陕ICP备2026025219号-1）承诺在 15 个工作日内完成核实与回复。",
      ],
    },
  ],
};

export const ARCSHELL_TERMS_DOC: LegalDocument = {
  id: "terms",
  tabLabel: "用户协议 (EULA)",
  title: "ArcShell 最终用户许可协议 (EULA)",
  version: "v1.3",
  updatedAt: "2026年12月13日",
  effectiveAt: "2026年12月13日",
  summary:
    "ArcShell 依据 PolyForm Noncommercial 1.0.0 对个人学习与非商业自用免费开放；企业内部运维、研发生产及商业用途须事先取得书面商业授权。终端命令与文件操作直接作用于您的目标主机，请务必合规运维并妥善保管凭据。",
  sections: [
    {
      id: "terms-scope",
      title: "一、软件定位与使用范围",
      paragraphs: [
        "本最终用户许可协议（以下简称“本协议”）由您与 ArcShell 运营方 fwpt.cn（主体备案号：陕ICP备2026025219号-1）共同缔结。下载、安装或使用 ArcShell（含桌面端、HarmonyOS 原生端及 arcshell-mcp 命令行组件）即表示您已充分阅读并同意接受本协议全部条款。",
        "ArcShell 是一款本地优先的跨平台 SSH / Telnet 终端、SFTP 双栏文件传输、隧道转发与服务器实时监控工作台。",
      ],
    },
    {
      id: "terms-license",
      title: "二、非商业免费边界与企业商业授权",
      bullets: [
        "个人学习与非商业免费使用（PolyForm Noncommercial 1.0.0）：个人学习、学术研究、非营利机构及严格无商业目的的个人自用，可依据 PolyForm Noncommercial License 1.0.0 免费使用本软件。",
        "企业商业授权要求：任何营利性组织或个人将本软件（含桌面端、鸿蒙端及 arcshell-mcp 插件/CLI）用于企业内部运维、研发生产、商业项目交付、客户技术支持、OEM / 白标集成或对外付费服务的，须事先向 fwpt.cn 取得书面商业授权。",
        "席位与转让规范：商业单用户席位按「具名自然人」计费，同一被授权自然人可在其本人使用的多台设备上安装，但不得多人共用同一席位。未经书面许可，不得出租、转售、擅自转让商业授权，亦不得拆解绕过离线授权验签机制或删除版权标识。",
      ],
    },
    {
      id: "terms-upgrade-refund",
      title: "三、版本升级与质量退款说明",
      bullets: [
        "升级政策：同一主版本号内的缺陷修复、安全补丁与常规优化对有效商业授权用户免费提供；跨主版本升级按对应商业授权维护期政策执行，维护期满后已购版本仍可继续按原条款使用。",
        "14 日质量退款保障：自商业订单付款之日起 14 个自然日内，若因本软件自身重大缺陷导致在受支持操作系统上无法安装、启动或核心 SSH/SFTP 功能无法运行，且经技术支持（admin@fwpt.cn）核实后在 7 个工作日内无法提供有效修复或规避方案的，您可凭订单编号与付款凭证申请 100% 全额退款（已开具发票的须先配合办理退票或红字冲销）。",
      ],
    },
    {
      id: "terms-oss",
      title: "四、隐私保护与第三方开源组件声明",
      paragraphs: [
        "本软件遵循本地优先、零凭据上传原则，详细信息请参阅内置《ArcShell 隐私政策与信息清单》。",
        "本软件集成了多项第三方开源组件，其版权均归各自原权利人所有并严格遵循对应原始开源许可证，完整版权归属清单随官方安装包内的 THIRD-PARTY-NOTICES.md 提供。",
      ],
      crossRef: {
        label: "切换到《ArcShell 隐私政策与信息清单》",
        targetTab: "privacy",
      },
    },
    {
      id: "terms-ops-duty",
      title: "五、用户合规运维责任",
      bullets: [
        "您通过终端执行命令、多窗格广播输入、SFTP 上传/删除/覆写文件、终止远程进程或启用本地 MCP 自动化时，所有操作均直接作用于您所连接的目标服务器或本地目录。",
        "您承诺仅对依法拥有合法管理权限的服务器与网络设备使用本软件，严禁将本软件用于未获授权的入侵探测、越权访问、数据窃取、恶意破坏或其他违反法律法规的行为。",
        "您应妥善保管设备解锁权限、主密库口令、SSH 私钥、MCP Bearer Token 及备份文件，并在对生产环境执行高危操作前自行完成充分测试与备份。",
      ],
    },
    {
      id: "terms-disclaimer",
      title: "六、免责声明、法律适用与联系方式",
      paragraphs: [
        "本软件按“现状（AS IS）”提供，在适用法律允许的最大范围内，不附带任何明示或默示的特定用途适用性或绝对零缺陷保证。因用户误操作、命令误发、目标服务器异常、凭据保管不善或不可抗力引起的间接损失、业务中断或数据丢失，运营方不承担赔偿责任；对已购商业授权用户，运营方累计赔偿责任上限不超过该用户就当前授权周期实际支付的授权费用。",
        "本协议的订立、履行、解释与争议解决均适用中华人民共和国法律。商业授权采购、技术支持或协议咨询请联系：admin@fwpt.cn（运营主体：fwpt.cn，主体备案号：陕ICP备2026025219号-1）。",
      ],
    },
  ],
};

export const LEGAL_DOCS: Record<LegalDocTab, LegalDocument> = {
  privacy: ARCSHELL_PRIVACY_DOC,
  terms: ARCSHELL_TERMS_DOC,
};

export const ARCSHELL_PRIVACY_DOC_ZH_TW: LegalDocument = {
  id: "privacy",
  tabLabel: "隱私權政策與資訊清單",
  title: "ArcShell 隱私權政策與資訊清單",
  version: "v2.2.0",
  updatedAt: "2026年12月13日",
  effectiveAt: "2026年12月13日",
  summary:
    "ArcShell 堅持 100% 本機優先原則：您的主機設定、加密金鑰庫、密碼、私鑰、已知主機指紋、指令片段與終端機工作階段內容均僅儲存於您的本機裝置，絕不上傳至官方伺服器；不整合任何第三方廣告或商業追蹤 SDK；公開版本檢查、匿名活躍度統計（預設關閉）、FWPT OneID 帳號／回饋、端對端加密 WebDAV 雲端同步與內建 AI 助手均為嚴格選用功能，隨時可關閉，支援純實體斷網運行。",
  sections: [
    {
      id: "privacy-operator",
      title: "一、營運主體與適用範圍",
      paragraphs: [
        "歡迎使用 ArcShell（應用程式識別碼：cn.fwpt.arcshell，以下簡稱「本軟體」）。本軟體由 fwpt.cn（主體備案號：陝ICP備2026025219號-1，聯絡信箱：admin@fwpt.cn）開發與營運。",
        "本政策適用於 ArcShell 桌面端（Windows / macOS / Linux）、HarmonyOS 原生端及隨附本機命令列元件（如 arcshell-mcp）。完整條款已內建於用戶端，支援在無網路環境下隨時離線查閱。",
      ],
    },
    {
      id: "privacy-local-first",
      title: "二、業務功能與本機資料處理說明（最小必要原則）",
      bullets: [
        "SSH / SFTP / Telnet 遠端連線與終端維運：僅於您主動發起連線時，由您的裝置直接與您設定的目標主機或跳板機通訊。終端輸入輸出、指令歷史、指令片段及 SFTP 檔案傳輸內容絕不經過 fwpt.cn 伺服器。",
        "本機加密金鑰庫與系統鑰匙圈保護：您的主機清單、登入密碼、SSH 私鑰、密碼短語與已知主機指紋僅儲存於本機應用程式資料目錄（或攜帶版模式下的 <exe>/config 目錄），敏感憑證經本機金鑰庫加密並結合作業系統原生鑰匙圈（Windows 認證管理員 / macOS 鑰匙圈 / 系統安全憑證服務）保護，絕不向任何外部伺服器上傳。",
        "選用本機 AI / MCP 橋接（預設關閉）：僅於您主動啟用本機 MCP 服務時監聽本機回環位址，並透過本機產生的 Bearer Token 進行存取驗證；任何經由 MCP 執行的操作均受您本機設定權限約束，絕不向官方伺服器回傳。",
        "選用 FWPT OneID 帳號登入與工單回饋（完全自願）：使用核心終端與維運功能無需登入任何帳號。僅當您主動使用「帳號與回饋」功能時，應用程式才會與官方統一認證中心（fwpt.cn）通訊完成 OAuth PKCE 登入或提交您主動填寫的回饋內容；本機權杖經作業系統鑰匙圈／主金鑰庫加密持久化，登出即清除。",
        "選用匿名版本活躍統計（預設關閉，須您同意並開啟）：僅於您已同意本隱私權政策且主動開啟「設定 → 匿名使用統計」開關後，應用程式才會低頻向 fwpt.cn 回報隨機產生的匿名裝置識別碼、作業系統平台／架構與目前應用程式版本號，用於評估多平台裝機分布。此統計絕不蒐集主機電腦名稱（HOSTNAME）、使用者名稱、伺服器位址、帳號憑證或終端內容；您可隨時在設定中一鍵關閉。",
        "選用端對端加密雲端同步（WebDAV）與內建 AI 助手（BYOK）：雲端同步僅與您自行填寫的 WebDAV 伺服器通訊，資料離開本機前已經 Argon2id + AES-256-GCM 加密；內建 AI 助手僅於您主動發送提問時，將您的提問與遮罩後的上下文直連您自行設定的模型 API 服務商，不經 fwpt.cn 中轉。",
        "選用公開版本檢查（可隨時關閉）：桌面端僅於您允許「啟動時檢查更新」或手動點擊「檢查更新」時，向官方主站 fwpt.cn 發起唯讀 HTTPS GET 請求以取得公開版本號與發行說明。該請求不攜帶帳號、裝置指紋、主機資訊或任何個人資料；實體隔離或涉密內網環境可於首次彈窗或「關於」視窗中一鍵關閉，實現 100% 純實體斷網運行。",
        "本機遮罩診斷日誌（絕不自動上傳）：執行日誌與當機堆疊僅儲存於本機 logs/ 目錄。僅當您主動點擊「匯出遮罩診斷包」時才於本機產生純文字檔，且匯出前已自動遮罩過濾密碼、私鑰 PEM、Bearer Token 與代理憑證，絕不自動回報。",
        "商業授權純離線驗章：商業授權採用 Ed25519 離線簽章驗證，無需聯網即可完成啟用與驗證；本機裝置指紋僅於本機計算，僅於您主動複製並寄送採購郵件時由您自行決定是否提供。",
      ],
    },
    {
      id: "privacy-collected-list",
      title: "三、《已蒐集個人資訊清單》",
      paragraphs: [
        "核心 SSH / Telnet / 序列埠 / SFTP 維運功能無需註冊或登入官方帳號，不建立雲端使用者畫像，不強制開啟任何統計。以下清單完整說明本軟體於本機執行與各項選用聯網情境中涉及的資料項目：",
      ],
      table: {
        headers: [
          "資訊類別",
          "具體內容",
          "使用情境",
          "處理目的",
          "儲存位置",
          "保存期限",
          "是否上傳伺服器",
        ],
        rows: [
          [
            "主機與連線設定",
            "主機位址、連接埠、使用者名稱、跳板機與分組標籤",
            "建立 SSH / SFTP / Telnet 工作階段",
            "方便使用者管理與連線目標伺服器",
            "僅本機應用程式設定目錄／攜帶版目錄",
            "直至使用者手動刪除或解除安裝清除",
            "否（絕不上傳）",
          ],
          [
            "認證憑證與金鑰庫",
            "登入密碼、SSH 私鑰、密碼短語、代理憑證",
            "主機身分驗證",
            "完成使用者主動發起之加密認證",
            "僅本機加密金鑰庫與系統鑰匙圈",
            "直至使用者手動刪除或清空金鑰庫",
            "否（絕不上傳）",
          ],
          [
            "終端與維運資料",
            "已知主機指紋、指令片段、介面偏好設定",
            "終端安全驗證與日常操作",
            "防止中間人攻擊並維持介面偏好",
            "僅本機應用程式設定目錄",
            "直至使用者手動清除",
            "否（絕不上傳）",
          ],
          [
            "本機診斷日誌",
            "執行錯誤摘要與當機堆疊（已自動遮罩）",
            "故障排查與手動匯出診斷包",
            "協助定位本機連線或閃退問題",
            "僅本機 logs/ 目錄",
            "本機輪替保留，可隨時手動刪除",
            "否（僅使用者手動匯出分享）",
          ],
          [
            "商業授權資訊（選用）",
            "Ed25519 離線授權憑證與本機裝置指紋",
            "商業版離線啟用驗證",
            "本機驗證商業授權有效性",
            "僅本機授權檔案",
            "直至使用者點擊「移除本機授權」",
            "否（純本機離線驗章）",
          ],
          [
            "公開版本檢查（選用）",
            "唯讀 HTTP 請求（不含帳號／裝置 ID／主機資訊）",
            "使用者啟用自動檢查更新或手動點擊檢查",
            "取得最新公開版本號與更新說明",
            "僅記憶體暫時解析，不寫入追蹤",
            "單次請求結束後即釋放",
            "僅唯讀取得公開中繼資料（可關閉）",
          ],
          [
            "匿名版本活躍統計（預設關閉）",
            "隨機匿名裝置 ID、OS／架構、應用程式版本號（不含主機名稱／使用者名稱／主機庫）",
            "使用者同意隱私權政策且手動開啟「匿名使用統計」",
            "統計多平台裝機分布以最佳化相容性與發版優先級",
            "fwpt.cn 統計介面（無個人身分關聯）",
            "按匿名統計週期留存，關閉開關後立即停止發送",
            "僅使用者主動開啟後發送（預設否）",
          ],
          [
            "FWPT OneID 帳號與工單回饋（選用）",
            "使用者主動登入的 OAuth 權杖、帳號顯示名稱及主動提交的回饋文字",
            "使用者主動點擊登入或提交問題回饋",
            "關聯官方統一帳號並跟進使用者回饋與售後支援",
            "本機加密金鑰庫（權杖）與 fwpt.cn 伺服器端（回饋）",
            "登出即刪除本機權杖；回饋工單按售後週期保存",
            "僅使用者主動登入／提交回饋時上傳",
          ],
        ],
      },
    },
    {
      id: "privacy-sdk-list",
      title: "四、《第三方資訊共享與 SDK 清單》",
      paragraphs: [
        "本軟體嚴格遵守零追蹤原則，不向任何第三方出售、出租或共享您的資料：",
      ],
      table: {
        headers: ["SDK / 第三方服務名稱", "所屬機構", "接入目的", "涉及個人資訊", "接入狀態"],
        rows: [
          ["第三方廣告 / 商業推廣 SDK", "無", "無", "無", "未接入（零廣告）"],
          ["第三方資料統計 / 埋點 / 遙測 SDK", "無", "無", "無", "未接入（自研匿名統計預設關閉）"],
          ["第三方當機自動上報 / 推播 SDK", "無", "無", "無", "未接入（僅本機日誌）"],
        ],
      },
    },
    {
      id: "privacy-security",
      title: "五、資料儲存與安全保護措施",
      bullets: [
        "本機加密隔離：金鑰庫憑證使用強加密演算法結合系統原生鑰匙圈保護，設定檔與日誌均隔離存放於使用者專屬應用程式目錄或攜帶版設定目錄。",
        "敏感資訊防洩漏：診斷匯出流程內建規則與欄位遮罩過濾，自動屏蔽密碼、私鑰 PEM 內容、Bearer Token 及代理密碼。",
        "最小網路攻擊面：未開啟更新檢查與匿名統計且未主動登入／同步／使用 AI 時，軟體除您主動發起的遠端主機連線外，不發起任何背景網路通訊。",
      ],
    },
    {
      id: "privacy-minors",
      title: "六、未成年人保護",
      paragraphs: [
        "本軟體主要面向具備專業開發與系統維運能力的成年人提供服務。如未成年人於學習情境中使用本軟體，應於父母或其他法定監護人的閱讀、指導及同意下使用。本軟體本身不蒐集任何個人身分識別資訊。",
      ],
    },
    {
      id: "privacy-rights-contact",
      title: "七、您的權利與聯絡方式",
      bullets: [
        "查閱、匯出與刪除權：您擁有對本機全部主機設定、指令片段、授權檔案與日誌的完全控制權，可隨時於軟體內或本機設定目錄中查閱、備份匯出或徹底刪除。",
        "撤回同意與關閉聯網：您可隨時於「關於」或「設定」視窗關閉「啟動時檢查更新」與「匿名使用統計」，於「帳號與回饋」中登出清除本機權杖，或於解除安裝軟體時一併刪除本機應用程式資料目錄以徹底清除全部本機資料。",
        "隱私與合規聯絡：如您對本政策有任何疑問、建議或合規諮詢，請寄信至 admin@fwpt.cn。營運方 fwpt.cn（陝ICP備2026025219號-1）承諾於 15 個工作日內完成核實與回覆。",
      ],
    },
  ],
};

export const ARCSHELL_TERMS_DOC_ZH_TW: LegalDocument = {
  id: "terms",
  tabLabel: "使用者條款 (EULA)",
  title: "ArcShell 最終使用者授權合約 (EULA)",
  version: "v1.3",
  updatedAt: "2026年12月13日",
  effectiveAt: "2026年12月13日",
  summary:
    "ArcShell 依據 PolyForm Noncommercial 1.0.0 對個人學習與非商業自用免費開放；企業內部維運、研發與生產及商業用途須事先取得書面商業授權。終端機指令與檔案操作直接作用於您的目標主機，請務必合規維運並妥善保管憑證。",
  sections: [
    {
      id: "terms-scope",
      title: "一、軟體定位與使用範圍",
      paragraphs: [
        "本最終使用者授權合約（以下簡稱「本合約」）由您與 ArcShell 營運方 fwpt.cn（主體備案號：陝ICP備2026025219號-1）共同締結。下載、安裝或使用 ArcShell（含桌面端、HarmonyOS 原生端及 arcshell-mcp 命令列元件）即表示您已充分閱讀並同意接受本合約全部條款。",
        "ArcShell 是一款本機優先的跨平台 SSH / Telnet 終端機、SFTP 雙欄檔案傳輸、通道轉發與伺服器即時監控工作台。",
      ],
    },
    {
      id: "terms-license",
      title: "二、非商業免費邊界與企業商業授權",
      bullets: [
        "個人學習與非商業免費使用（PolyForm Noncommercial 1.0.0）：個人學習、學術研究、非營利機構及嚴格無商業目的之個人自用，可依據 PolyForm Noncommercial License 1.0.0 免費使用本軟體。",
        "企業商業授權要求：任何營利性組織或個人將本軟體（含桌面端、鴻蒙端及 arcshell-mcp 外掛／CLI）用於企業內部維運、研發與生產、商業專案交付、客戶技術支援、OEM／白標整合或對外付費服務者，須事先向 fwpt.cn 取得書面商業授權。",
        "席位與轉讓規範：商業單一使用者席位按「具名自然人」計費，同一受授權自然人可於其本人使用之多台裝置安裝，但不得多人共用同一席位。未經書面許可，不得出租、轉售、擅自轉讓商業授權，亦不得拆解繞過離線授權驗章機制或刪除版權標示。",
      ],
    },
    {
      id: "terms-upgrade-refund",
      title: "三、版本升級與品質退款說明",
      bullets: [
        "升級政策：同一主版本號內的缺陷修復、安全修補與常規最佳化對有效商業授權使用者免費提供；跨主版本升級按對應商業授權維護期政策執行，維護期滿後已購版本仍可繼續按原條款使用。",
        "14 日品質退款保障：自商業訂單付款之日起 14 個日曆日內，若因本軟體自身重大缺陷導致於受支援作業系統無法安裝、啟動或核心 SSH/SFTP 功能無法運作，且經技術支援（admin@fwpt.cn）核實後於 7 個工作日內無法提供有效修復或規避方案者，您可憑訂單編號與付款憑證申請 100% 全額退款（已開立發票者須先配合辦理退票或作廢折讓）。",
      ],
    },
    {
      id: "terms-oss",
      title: "四、隱私保護與第三方開源元件聲明",
      paragraphs: [
        "本軟體遵循本機優先、零憑證上傳原則，詳細資訊請參閱內建《ArcShell 隱私權政策與資訊清單》。",
        "本軟體整合了多項第三方開源元件，其版權均歸各自原權利人所有並嚴格遵循對應原始開源授權條款，完整版權歸屬清單隨官方安裝套件內之 THIRD-PARTY-NOTICES.md 提供。",
      ],
      crossRef: {
        label: "切換至《ArcShell 隱私權政策與資訊清單》",
        targetTab: "privacy",
      },
    },
    {
      id: "terms-ops-duty",
      title: "五、使用者合規維運責任",
      bullets: [
        "您透過終端機執行指令、多窗格廣播輸入、SFTP 上傳／刪除／覆寫檔案、終止遠端程序或啟用本機 MCP 自動化時，所有操作均直接作用於您所連線的目標伺服器或本機目錄。",
        "您承諾僅對依法擁有合法管理權限的伺服器與網路裝置使用本軟體，嚴禁將本軟體用於未獲授權的入侵探測、越權存取、資料竊取、惡意破壞或其他違反法律法規的行為。",
        "您應妥善保管裝置解鎖權限、主金鑰庫密碼、SSH 私鑰、MCP Bearer Token 及備份檔案，並於對生產環境執行高風險操作前自行完成充分測試與備份。",
      ],
    },
    {
      id: "terms-disclaimer",
      title: "六、免責聲明、準據法與聯絡方式",
      paragraphs: [
        "本軟體按「現狀（AS IS）」提供，在適用法律允許的最大範圍內，不附帶任何明示或默示的特定用途適用性或絕對零缺陷保證。因使用者誤操作、指令誤發、目標伺服器異常、憑證保管不善或不可抗力引起的間接損失、業務中斷或資料遺失，營運方不承擔賠償責任；針對已購商業授權使用者，營運方累計賠償責任上限不超過該使用者就當前授權週期實際支付之授權費用。",
        "本合約之訂立、履行、解釋與爭議解決均適用中華人民共和國法律。商業授權採購、技術支援或合約諮詢請聯絡：admin@fwpt.cn（營運主體：fwpt.cn，主體備案號：陝ICP備2026025219號-1）。",
      ],
    },
  ],
};

export const ARCSHELL_PRIVACY_DOC_EN: LegalDocument = {
  id: "privacy",
  tabLabel: "Privacy Policy & Data Inventory",
  title: "ArcShell Privacy Policy & Data Inventory",
  version: "v2.2.0",
  updatedAt: "December 13, 2026",
  effectiveAt: "December 13, 2026",
  summary:
    "ArcShell is built on a 100% local-first architecture: your host profiles, encrypted vault, passwords, private keys, known host fingerprints, command snippets, and terminal session contents stay strictly on your local device and are never uploaded to official servers. No third-party ad or commercial tracking SDKs are included. Public update checks, anonymous usage metrics (off by default), FWPT OneID sign-in/feedback, end-to-end encrypted WebDAV sync, and the built-in AI assistant are strictly optional and can be disabled at any time for fully air-gapped operation.",
  sections: [
    {
      id: "privacy-operator",
      title: "1. Operator & Scope",
      paragraphs: [
        "Welcome to ArcShell (App ID: cn.fwpt.arcshell, hereinafter \"the Software\"). The Software is developed and operated by fwpt.cn (Shaanxi ICP No. 2026025219-1, contact: admin@fwpt.cn).",
        "This policy applies to the ArcShell desktop clients (Windows / macOS / Linux), the HarmonyOS client, and bundled local CLI tools (such as arcshell-mcp). The full text is bundled inside the client for offline review at any time.",
      ],
    },
    {
      id: "privacy-local-first",
      title: "2. Features & Local Data Handling (Data Minimization)",
      bullets: [
        "SSH / SFTP / Telnet Remote Operations: Connections are initiated strictly by you directly between your device and your configured target hosts or jump hosts. Terminal I/O, command history, snippets, and SFTP file transfers never pass through fwpt.cn servers.",
        "Local Encrypted Vault & OS Keychain Protection: Your host inventory, passwords, SSH private keys, passphrases, and known host keys are stored exclusively in your local app data directory (or <exe>/config in portable mode). Sensitive credentials are encrypted locally and protected by the OS keychain (Windows Credential Manager / macOS Keychain / Linux Secret Service) and are never uploaded.",
        "Optional Local AI / MCP Bridge (Off by Default): When explicitly enabled, the local MCP server binds only to loopback and verifies calls using a locally generated Bearer Token. All MCP actions remain subject to your local approval policies and are never sent to fwpt.cn.",
        "Optional FWPT OneID Account & Feedback Tickets (Entirely Voluntary): Core terminal and ops features require no account. Only when you explicitly open Account & Feedback does the client communicate with fwpt.cn for OAuth PKCE sign-in or to submit feedback you write. Local tokens are stored encrypted in the OS keychain/vault and cleared upon sign-out.",
        "Optional Anonymous Usage Metrics (Off by Default, Opt-In Only): Only after you accept this policy and manually toggle Settings -> Anonymous Usage Metrics will the app occasionally send a randomly generated anonymous device ID, OS/architecture, and app version to fwpt.cn to understand platform distribution. It never collects hostnames, usernames, server addresses, credentials, or terminal output, and can be disabled in one click.",
        "Optional E2EE Cloud Sync (WebDAV) & Built-in AI Assistant (BYOK): Cloud sync communicates solely with your own configured WebDAV server, encrypting data locally with Argon2id + AES-256-GCM before transmission. The built-in AI assistant sends your prompts and auto-redacted terminal context directly to the model API provider you configure, without proxying through fwpt.cn.",
        "Optional Public Update Checks (Disableable Anytime): When startup checks are enabled or you click Check for Updates, the desktop client performs a read-only HTTPS GET request to fwpt.cn for public version metadata and release notes. No account, device fingerprint, host list, or personal data is included. Air-gapped environments can disable update checks during onboarding or in About.",
        "Local Redacted Diagnostics (Never Auto-Uploaded): Rolling logs and crash traces stay in the local logs/ directory. Plain-text diagnostic reports are generated locally only when you click Export Redacted Diagnostics, with passwords, private key PEMs, Bearer tokens, and proxy credentials automatically scrubbed.",
        "Pure Offline Commercial License Verification: Commercial licenses use offline Ed25519 signature verification with zero network requirement. Your device fingerprint is computed locally and shared only if you choose to copy and include it in an ordering email.",
      ],
    },
    {
      id: "privacy-collected-list",
      title: "3. Data & Personal Information Inventory",
      paragraphs: [
        "Core SSH / Telnet / Serial / SFTP features require no registration or sign-in, build no cloud user profile, and enforce no analytics. The table below details every data item handled locally or in optional network features:",
      ],
      table: {
        headers: [
          "Category",
          "Contents",
          "Scenario",
          "Purpose",
          "Storage Location",
          "Retention",
          "Uploaded to Server?",
        ],
        rows: [
          [
            "Host & Connection Profiles",
            "Hostnames, ports, usernames, jump hosts, groups & tags",
            "Establishing SSH / SFTP / Telnet sessions",
            "Manage and connect to your target servers",
            "Local app config dir / portable dir only",
            "Until manually deleted or uninstalled",
            "No (never uploaded)",
          ],
          [
            "Credentials & Vault",
            "Passwords, SSH private keys, passphrases, proxy credentials",
            "Server authentication",
            "Complete encrypted authentication you initiate",
            "Local encrypted vault & OS keychain only",
            "Until manually deleted or vault cleared",
            "No (never uploaded)",
          ],
          [
            "Terminal & Ops Preferences",
            "Known host fingerprints, command snippets, UI settings",
            "Host key verification & daily workflow",
            "Prevent MITM attacks and keep preferences",
            "Local app config dir only",
            "Until manually cleared",
            "No (never uploaded)",
          ],
          [
            "Local Diagnostic Logs",
            "Error summaries & crash traces (auto-redacted)",
            "Troubleshooting & manual report export",
            "Diagnose local connection or crash issues",
            "Local logs/ directory only",
            "Local rolling retention; deletable anytime",
            "No (manual export only)",
          ],
          [
            "Commercial License (Optional)",
            "Ed25519 offline certificate & local device fingerprint",
            "Commercial license activation",
            "Verify commercial license validity locally",
            "Local license file only",
            "Until Remove Local License is clicked",
            "No (offline verification)",
          ],
          [
            "Public Update Check (Optional)",
            "Read-only HTTPS request (no account, device ID, or host data)",
            "Auto-check enabled or manual Check for Updates",
            "Fetch latest public version & release notes",
            "In-memory only; never stored for tracking",
            "Released immediately after request",
            "Read-only metadata fetch (can be disabled)",
          ],
          [
            "Anonymous Metrics (Off by Default)",
            "Random anonymous ID, OS/arch, app version (no hostnames/users/hosts)",
            "User consents and manually enables Anonymous Usage Metrics",
            "Measure platform distribution to prioritize compatibility",
            "fwpt.cn metrics endpoint (no personal identity)",
            "Retained per anonymous metrics window; stops immediately when turned off",
            "Only if manually opted in (default: No)",
          ],
          [
            "FWPT OneID & Tickets (Optional)",
            "OAuth token, display name, and feedback text you submit",
            "User voluntarily signs in or submits feedback",
            "Link official account and deliver support replies",
            "Local encrypted vault (token) & fwpt.cn (tickets)",
            "Local token cleared on sign-out; tickets kept per support cycle",
            "Only when you sign in or submit feedback",
          ],
        ],
      },
    },
    {
      id: "privacy-sdk-list",
      title: "4. Third-Party Sharing & SDK Disclosure",
      paragraphs: [
        "ArcShell follows a strict zero-tracking policy and never sells, rents, or shares your data with third parties:",
      ],
      table: {
        headers: ["SDK / Third-Party Service", "Provider", "Purpose", "Personal Data Involved", "Status"],
        rows: [
          ["Third-party Advertising / Marketing SDKs", "None", "None", "None", "Not integrated (Zero ads)"],
          ["Third-party Analytics / Telemetry SDKs", "None", "None", "None", "Not integrated (First-party opt-in off by default)"],
          ["Third-party Auto Crash-Reporting / Push SDKs", "None", "None", "None", "Not integrated (Local logs only)"],
        ],
      },
    },
    {
      id: "privacy-security",
      title: "5. Data Storage & Security Safeguards",
      bullets: [
        "Local Encryption & Isolation: Vault secrets are protected with strong encryption bound to the OS keychain; configs and logs stay isolated in user-private or portable folders.",
        "Sensitive Data Redaction: Diagnostic exports automatically strip passwords, private key PEM blocks, Bearer tokens, and proxy secrets before saving.",
        "Minimal Network Footprint: With update checks and anonymous metrics disabled and without voluntary sign-in/sync/AI actions, the app makes zero background network connections beyond servers you explicitly connect to.",
      ],
    },
    {
      id: "privacy-minors",
      title: "6. Protection of Minors",
      paragraphs: [
        "The Software is intended primarily for adult developers and system administrators. If used by minors for educational study, it should be used with the guidance and consent of a parent or legal guardian. The Software does not collect personally identifiable information.",
      ],
    },
    {
      id: "privacy-rights-contact",
      title: "7. Your Rights & Contact",
      bullets: [
        "Access, Export & Deletion: You retain complete control over all host profiles, snippets, license files, and logs on your device and may inspect, export, or permanently delete them at any time.",
        "Withdraw Consent & Go Offline: You may disable startup update checks and anonymous metrics at any time in About or Settings, sign out in Account & Feedback to erase local tokens, or remove the local app data directory on uninstall.",
        "Privacy & Compliance Contact: For questions, suggestions, or compliance inquiries, email admin@fwpt.cn. The operator fwpt.cn (Shaanxi ICP No. 2026025219-1) will verify and respond within 15 business days.",
      ],
    },
  ],
};

export const ARCSHELL_TERMS_DOC_EN: LegalDocument = {
  id: "terms",
  tabLabel: "Terms of Use (EULA)",
  title: "ArcShell End-User License Agreement (EULA)",
  version: "v1.3",
  updatedAt: "December 13, 2026",
  effectiveAt: "December 13, 2026",
  summary:
    "ArcShell is free for personal learning and strictly non-commercial use under PolyForm Noncommercial 1.0.0. Internal enterprise operations, R&D production, and all commercial uses require a written Commercial License. Terminal commands and file operations directly affect your target hosts; always operate safely and safeguard your credentials.",
  sections: [
    {
      id: "terms-scope",
      title: "1. Software Scope & Acceptance",
      paragraphs: [
        "This End-User License Agreement (\"Agreement\") is entered into between you and the operator of ArcShell, fwpt.cn (Shaanxi ICP No. 2026025219-1). By downloading, installing, or using ArcShell (including desktop clients, the HarmonyOS client, and the arcshell-mcp CLI), you agree to be bound by all terms of this Agreement.",
        "ArcShell is a local-first cross-platform SSH / Telnet terminal, dual-pane SFTP file manager, port-forwarding tunnel manager, and real-time server telemetry workbench.",
      ],
    },
    {
      id: "terms-license",
      title: "2. Non-Commercial Free Scope & Commercial Licensing",
      bullets: [
        "Personal & Non-Commercial Free Use (PolyForm Noncommercial 1.0.0): Strictly non-commercial personal learning, academic research, nonprofit use, and non-commercial personal operation are permitted free of charge under the PolyForm Noncommercial License 1.0.0.",
        "Commercial License Requirement: Any for-profit organization or individual using the Software (including desktop/HarmonyOS clients and arcshell-mcp plugins/CLI) for internal operations, software development, commercial project delivery, client support, OEM/white-labeling, or paid services must obtain a written Commercial License from fwpt.cn in advance.",
        "Seats & Transfer Restrictions: Named-user commercial seats are licensed per individual across their own work devices and may not be shared by multiple people. Without written consent, you may not rent, resell, transfer a license, bypass offline signature verification, or remove copyright notices.",
      ],
    },
    {
      id: "terms-upgrade-refund",
      title: "3. Upgrades & 14-Day Refund Policy",
      bullets: [
        "Upgrade Policy: Bug fixes, security patches, and minor enhancements within the same major version are free for valid commercial licensees. Cross-major upgrades follow the maintenance term of your license, and purchased versions remain usable under their original terms after maintenance expires.",
        "14-Day Quality Refund Guarantee: Within 14 calendar days of commercial order payment, if a verified critical defect in the Software prevents installation, startup, or core SSH/SFTP operation on a supported OS baseline and technical support (admin@fwpt.cn) cannot provide a fix or viable workaround within 7 business days, you may request a 100% refund with your order ID and payment receipt (subject to invoice cancellation where applicable).",
      ],
    },
    {
      id: "terms-oss",
      title: "4. Privacy & Third-Party Open-Source Notices",
      paragraphs: [
        "The Software adheres to a local-first, zero-credential-upload model. Please review the built-in ArcShell Privacy Policy & Data Inventory for complete details.",
        "The Software incorporates third-party open-source components whose copyrights belong to their respective owners under their original open-source licenses. The complete notice list is provided in THIRD-PARTY-NOTICES.md inside the official distribution.",
      ],
      crossRef: {
        label: "Switch to ArcShell Privacy Policy & Data Inventory",
        targetTab: "privacy",
      },
    },
    {
      id: "terms-ops-duty",
      title: "5. User Operational Responsibilities",
      bullets: [
        "All terminal commands, multi-pane broadcast inputs, SFTP uploads/deletions/overwrites, remote process terminations, and optional local MCP automations act directly on the target servers or local directories you connect to.",
        "You warrant that you will use the Software only on servers and network devices you are legally authorized to administer, and never for unauthorized intrusion, privilege abuse, data theft, or other unlawful acts.",
        "You are responsible for safeguarding device unlock credentials, vault passphrases, SSH private keys, MCP Bearer tokens, and backups, and for testing and backing up production environments before executing high-risk actions.",
      ],
    },
    {
      id: "terms-disclaimer",
      title: "6. Disclaimer, Governing Law & Contact",
      paragraphs: [
        "The Software is provided \"AS IS\" without warranty of any kind, express or implied, to the fullest extent permitted by applicable law. The operator is not liable for indirect damages, business interruption, or data loss arising from user error, misdirected commands, target server failures, poor credential security, or force majeure. For paid commercial licensees, aggregate liability is capped at the license fees actually paid for the current license term.",
        "This Agreement is governed by the laws of the People's Republic of China. For commercial licensing, support, or legal inquiries, contact admin@fwpt.cn (Operator: fwpt.cn, Shaanxi ICP No. 2026025219-1).",
      ],
    },
  ],
};

export function getArcShellLegalDoc(
  kind: LegalDocTab,
  locale?: string | null
): LegalDocument {
  const loc = normalizeLocale(locale);
  if (loc === "zh-CN") {
    return kind === "privacy" ? ARCSHELL_PRIVACY_DOC : ARCSHELL_TERMS_DOC;
  }
  if (loc === "zh-TW") {
    return kind === "privacy" ? ARCSHELL_PRIVACY_DOC_ZH_TW : ARCSHELL_TERMS_DOC_ZH_TW;
  }
  return kind === "privacy" ? ARCSHELL_PRIVACY_DOC_EN : ARCSHELL_TERMS_DOC_EN;
}
