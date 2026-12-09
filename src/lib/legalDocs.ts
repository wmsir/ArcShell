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

export const LEGAL_OPERATOR = "FWPT.CN";
export const LEGAL_ICP = "陕ICP备2026025219号-1";
export const LEGAL_SUPPORT_EMAIL = "admin@fwpt.cn";

export const ARCSHELL_PRIVACY_DOC: LegalDocument = {
  id: "privacy",
  tabLabel: "隐私政策与信息清单",
  title: "ArcShell 隐私政策与信息清单",
  version: "v2.1.0",
  updatedAt: "2026年12月9日",
  effectiveAt: "2026年12月9日",
  summary:
    "ArcShell 坚持 100% 本地优先原则：您的主机配置、加密密库、密码、私钥、已知主机指纹、命令片段与终端会话内容均仅保存在您的本地设备，绝不上传至任何服务器；不集成任何第三方统计、追踪或广告 SDK；可选公开版本检查可随时关闭，支持纯物理断网环境运行。",
  sections: [
    {
      id: "privacy-operator",
      title: "一、运营主体与适用范围",
      paragraphs: [
        "欢迎使用 ArcShell（应用标识：cn.fwpt.arcshell，以下简称“本软件”）。本软件由 FWPT.CN（主体备案号：陕ICP备2026025219号-1，联系邮箱：admin@fwpt.cn）开发与运营。",
        "本政策适用于 ArcShell 桌面端（Windows / macOS / Linux）、HarmonyOS 原生端及随附本地命令行组件（如 arcshell-mcp）。完整条款已内置于客户端，支持在无网络环境下随时离线查阅。",
      ],
    },
    {
      id: "privacy-local-first",
      title: "二、业务功能与本地数据处理说明（最小必要原则）",
      bullets: [
        "SSH / SFTP / Telnet 远程连接与终端运维：仅在您主动发起连接时，由您的设备直接与您配置的目标主机或跳板机通信。终端输入输出、命令历史、命令片段及 SFTP 文件传输内容绝不经过 FWPT.CN 服务器。",
        "本地加密密库与系统钥匙串保护：您的主机清单、登录密码、SSH 私钥、口令短语与已知主机指纹仅存储在本地应用数据目录（或便携模式下的 <exe>/config 目录），敏感凭据经本地密库加密并结合操作系统原生钥匙串（Windows Credential Manager / macOS Keychain / 系统安全凭据服务）保护，绝不向任何外部服务器上传。",
        "可选本地 AI / MCP 桥接（默认关闭）：仅在您主动启用本地 MCP 服务时监听本机回环地址，并通过本地生成的 Bearer Token 进行访问校验；任何经由 MCP 执行的操作均受您本地配置权限约束，绝不向官方服务器回传。",
        "可选公开版本检查（可随时关闭）：桌面端仅在您允许「启动时检查更新」或手动点击「检查更新」时，向国内镜像 fwpt.cn 或 GitHub Releases 发起只读 HTTPS GET 请求以获取公开版本号与发布说明。该请求不携带账号、设备指纹、主机信息或任何个人数据；物理隔离或涉密内网环境可在首次弹窗或「关于」窗口中一键关闭，实现 100% 纯物理断网运行。",
        "本地脱敏诊断日志（绝不自动上传）：运行日志与崩溃堆栈仅保存在本地 logs/ 目录。仅当您主动点击「导出脱敏诊断包」时才在本地生成纯文本文件，且导出前已自动脱敏过滤密码、私钥 PEM、Bearer Token 与代理凭据，绝不自动上报。",
        "商业授权纯离线验签：商业授权采用 Ed25519 离线签名校验，无需联网即可完成激活与验证；本机设备指纹仅在本地计算，仅在您主动复制并发送采购邮件时由您自行决定是否提供。",
      ],
    },
    {
      id: "privacy-collected-list",
      title: "三、《已收集个人信息清单》",
      paragraphs: [
        "本软件无需注册或登录官方账号，不建立云端用户画像，不采集行为遥测。以下清单完整说明本软件在本地运行与可选联网场景中涉及的数据项：",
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
          ["第三方数据统计 / 埋点 / 遥测 SDK", "无", "无", "无", "未接入（零遥测）"],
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
        "最小网络攻击面：未开启更新检查时，软件除您主动发起的远程主机连接外不发起任何后台网络通信。",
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
        "撤回同意与关闭联网：您可随时在「关于」窗口关闭「启动时检查更新」，或在卸载软件时一并删除本地应用数据目录以彻底清除全部本地数据。",
        "隐私与合规联系：如您对本政策有任何疑问、建议或合规咨询，请发送邮件至 admin@fwpt.cn。运营方 FWPT.CN（陕ICP备2026025219号-1）承诺在 15 个工作日内完成核实与回复。",
      ],
    },
  ],
};

export const ARCSHELL_TERMS_DOC: LegalDocument = {
  id: "terms",
  tabLabel: "用户协议 (EULA)",
  title: "ArcShell 最终用户许可协议 (EULA)",
  version: "v1.2",
  updatedAt: "2026年12月9日",
  effectiveAt: "2026年12月9日",
  summary:
    "ArcShell 依据 PolyForm Noncommercial 1.0.0 对个人学习与非商业自用免费开放；企业内部运维、研发生产及商业用途须事先取得书面商业授权。终端命令与文件操作直接作用于您的目标主机，请务必合规运维并妥善保管凭据。",
  sections: [
    {
      id: "terms-scope",
      title: "一、软件定位与使用范围",
      paragraphs: [
        "本最终用户许可协议（以下简称“本协议”）由您与 ArcShell 运营方 FWPT.CN（主体备案号：陕ICP备2026025219号-1）共同缔结。下载、安装或使用 ArcShell（含桌面端、HarmonyOS 原生端及 arcshell-mcp 命令行组件）即表示您已充分阅读并同意接受本协议全部条款。",
        "ArcShell 是一款本地优先的跨平台 SSH / Telnet 终端、SFTP 双栏文件传输、隧道转发与服务器实时监控工作台。",
      ],
    },
    {
      id: "terms-license",
      title: "二、非商业免费边界与企业商业授权",
      bullets: [
        "个人学习与非商业免费使用（PolyForm Noncommercial 1.0.0）：个人学习、学术研究、非营利机构及严格无商业目的的个人自用，可依据 PolyForm Noncommercial License 1.0.0 免费使用本软件。",
        "企业商业授权要求：任何营利性组织或个人将本软件（含桌面端、鸿蒙端及 arcshell-mcp 插件/CLI）用于企业内部运维、研发生产、商业项目交付、客户技术支持、OEM / 白标集成或对外付费服务的，须事先向 FWPT.CN 取得书面商业授权。",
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
        "本软件集成了多项优秀开源组件（涵盖 Rust Crates、Tauri、React、xterm.js 等），其版权均归各自原权利人所有并严格遵循对应原始开源许可证，完整归属清单随源码及发布仓库的 THIRD-PARTY-NOTICES.md 提供。",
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
        "本协议的订立、履行、解释与争议解决均适用中华人民共和国法律。商业授权采购、技术支持或协议咨询请联系：admin@fwpt.cn（运营主体：FWPT.CN，主体备案号：陕ICP备2026025219号-1）。",
      ],
    },
  ],
};

export const LEGAL_DOCS: Record<LegalDocTab, LegalDocument> = {
  privacy: ARCSHELL_PRIVACY_DOC,
  terms: ARCSHELL_TERMS_DOC,
};
