export type AuthType = "password" | "private_key" | "agent";
export type HostProtocol = "ssh" | "telnet" | "serial";
export type TunnelKind = "local" | "remote" | "dynamic";

export interface SavedTunnelSpec {
  id: string;
  name?: string | null;
  kind: TunnelKind;
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  enabled: boolean;
}

export interface LoginTriggerRule {
  id: string;
  name: string;
  expect: string;
  send: string;
  isRegex: boolean;
  autoEnter: boolean;
  once: boolean;
  maskSecret: boolean;
  enabled: boolean;
}

export interface HostPublicView {
  id: string;
  name: string;
  group: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  hasPassword: boolean;
  privateKeyPath: string | null;
  hasPrivateKeyPem: boolean;
  hasPassphrase: boolean;
  hasTotpSecret?: boolean;
  jumpHostId: string | null;
  colorTag: string;
  tags: string[];
  keepaliveSec: number;
  notes: string | null;
  createdAt: number;
  lastConnectedAt: number | null;
  protocol?: HostProtocol;
  proxyUrl?: string | null;
  hasProxyCredentials?: boolean;
  startupCommand?: string | null;
  termType?: string | null;
  encoding?: string | null;
  legacyCompat?: boolean;
  forwardAgent?: boolean;
  serialBaud?: number | null;
  serialDataBits?: number | null;
  serialParity?: string | null;
  serialStopBits?: number | null;
  serialFlowControl?: string | null;
  autoTunnels?: SavedTunnelSpec[];
  loginTriggers?: LoginTriggerRule[];
}

export interface HostInput {
  id?: string;
  name: string;
  group: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  password?: string;
  privateKeyPath?: string;
  privateKeyPem?: string;
  passphrase?: string;
  totpSecret?: string;
  jumpHostId?: string;
  colorTag?: string;
  tags?: string[];
  keepaliveSec?: number;
  notes?: string;
  protocol?: HostProtocol;
  proxyUrl?: string;
  startupCommand?: string;
  termType?: string;
  encoding?: string;
  legacyCompat?: boolean;
  forwardAgent?: boolean;
  serialBaud?: number;
  serialDataBits?: number;
  serialParity?: string;
  serialStopBits?: number;
  serialFlowControl?: string;
  autoTunnels?: SavedTunnelSpec[];
  loginTriggers?: LoginTriggerRule[];
}

export interface QuickConnectRequest {
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  password?: string;
  privateKeyPath?: string;
  privateKeyPem?: string;
  passphrase?: string;
  totpSecret?: string;
  jumpHostId?: string;
  keepaliveSec?: number;
  protocol?: HostProtocol;
  proxyUrl?: string;
  startupCommand?: string;
  termType?: string;
  encoding?: string;
  legacyCompat?: boolean;
  forwardAgent?: boolean;
  serialBaud?: number;
  serialDataBits?: number;
  serialParity?: string;
  serialStopBits?: number;
  serialFlowControl?: string;
  loginTriggers?: LoginTriggerRule[];
}

export interface Snippet {
  id: string;
  title: string;
  category: string;
  command: string;
  description: string;
  autoEnter: boolean;
  tags: string[];
  shortcut?: string | null;
  favorite: boolean;
}

export interface SftpEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  linkTarget?: string | null;
  size: number;
  permissionsOctal: string;
  permissionsStr: string;
  modifiedTs: number;
  owner: string;
  group: string;
}

export interface LocalFsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modifiedTs: number;
}

export interface LocalRootItem {
  label: string;
  path: string;
  kind: string;
}

export type McpHostAccessMode = "inherit" | "ask" | "allow" | "readonly" | "deny";
export type McpDefaultPolicy = "ask" | "readonly" | "allow";
export type McpRiskLevel = "low" | "medium" | "high" | "critical";
export type McpApprovalScope = "deny" | "once" | "session" | "host_30m" | "command_pattern";

export interface McpApprovedPattern {
  id: string;
  hostId?: string | null;
  tool: string;
  commandPrefix: string;
  createdAt: number;
}

export interface McpApprovalPromptEvent {
  promptId: string;
  clientName: string;
  tool: string;
  hostId?: string | null;
  hostLabel: string;
  hostGroup: string;
  hostTags: string[];
  riskLevel: McpRiskLevel;
  riskReasons: string[];
  commandPreview: string;
  suggestedPattern?: string | null;
  allowRememberPattern: boolean;
  allowHost30m: boolean;
  timeoutSec: number;
  createdAtMs: number;
}

export interface McpAuditChainStatus {
  valid: boolean;
  count: number;
  brokenIndex?: number | null;
}

export interface McpSettings {
  enabled: boolean;
  bindHost: string;
  port: number;
  authToken: string;
  allowExec: boolean;
  allowSftpWrite: boolean;
  autoTrustKnownHosts: boolean;
  defaultPolicy?: McpDefaultPolicy;
  allowAdhocConnect?: boolean;
  requireApprovalForHighRisk?: boolean;
  redactOutputSecrets?: boolean;
  hostPolicies?: Record<string, McpHostAccessMode>;
  approvedPatterns?: McpApprovedPattern[];
  auditRetentionDays?: number;
}

export interface McpAuditEntry {
  id: string;
  timestampMs: number;
  tool: string;
  summary: string;
  ok: boolean;
  error?: string | null;
  durationMs: number;
  clientName?: string;
  hostId?: string | null;
  hostLabel?: string;
  riskLevel?: string;
  decision?: string;
  approvalScope?: string | null;
  prevHash?: string;
  entryHash?: string;
}

export interface McpServerStatus {
  enabled: boolean;
  running: boolean;
  url: string;
  bindHost: string;
  port: number;
  authToken: string;
  allowExec: boolean;
  allowSftpWrite: boolean;
  autoTrustKnownHosts: boolean;
  defaultPolicy?: McpDefaultPolicy;
  allowAdhocConnect?: boolean;
  requireApprovalForHighRisk?: boolean;
  redactOutputSecrets?: boolean;
  auditChainValid?: boolean;
  auditCount?: number;
  toolCount: number;
  lastError?: string | null;
}

export interface SftpLogEntry {
  id: string;
  timestampMs: number;
  op: string;
  detail: string;
  ok: boolean;
}

export type TransferDirection = "upload" | "download";
export type TransferStatus = "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";

export interface TransferProgressEvent {
  taskId: string;
  sessionId: string;
  direction: TransferDirection;
  localPath: string;
  remotePath: string;
  fileName: string;
  bytesTransferred: number;
  totalBytes: number;
  speedBps: number;
  status: TransferStatus;
  error?: string | null;
}

export interface NetInterfaceMetric {
  name: string;
  rxBps: number;
  txBps: number;
  rxTotal: number;
  txTotal: number;
}

export interface DiskMetric {
  filesystem: string;
  mountPoint: string;
  totalKb: number;
  usedKb: number;
  availKb: number;
  usePercent: number;
}

export interface ProcessMetric {
  pid: number;
  user: string;
  cpuPercent: number;
  memPercent: number;
  command: string;
}

export interface ListeningPortMetric {
  protocol: string;
  localAddr: string;
  port: number;
  process: string;
  pid: number | null;
}

export interface ServerMetrics {
  sessionId: string;
  timestampMs: number;
  rttMs: number;
  hostname: string;
  osName: string;
  kernel: string;
  arch: string;
  uptimeSec: number;
  cpuPercent: number;
  cpuCores: number[];
  cpuModel: string;
  loadAvg: [number, number, number];
  memTotalKb: number;
  memUsedKb: number;
  memCachedKb: number;
  swapTotalKb: number;
  swapUsedKb: number;
  netRxBps: number;
  netTxBps: number;
  netRxTotal: number;
  netTxTotal: number;
  netInterfaces: NetInterfaceMetric[];
  disks: DiskMetric[];
  processes: ProcessMetric[];
  tcpEstablished: number;
  listeningPorts?: ListeningPortMetric[];
}

export interface HighlightRule {
  id: string;
  name: string;
  pattern: string;
  color: string;
  background?: string | null;
  bold: boolean;
  enabled: boolean;
  isRegex: boolean;
}

export type UiThemeId = "obsidian" | "light" | "amber";
export type TerminalThemeId =
  | "arc-obsidian"
  | "tokyo-night"
  | "catppuccin-mocha"
  | "nord-light"
  | "dracula"
  | "one-dark"
  | "gruvbox-dark"
  | "solarized-dark";

export type UpdateChannel = "stable" | "beta";

export interface AppMeta {
  version: string;
  identifier: string;
  os: string;
  arch: string;
  portable: boolean;
  dataDir: string;
  logsDir: string;
  vaultProtectionMode?: string;
}

export interface LicenseStatus {
  state: "community_noncommercial" | "active" | "expired" | "invalid";
  edition: "community" | "pro" | "team" | "enterprise" | string;
  commercialAllowed: boolean;
  licenseId: string | null;
  orderId: string | null;
  licensee: string | null;
  email: string | null;
  seats: number | null;
  issuedAt: number | null;
  expiresAt: number | null;
  daysRemaining: number | null;
  features: string[];
  machineFingerprint: string;
  boundToThisMachine: boolean;
  message: string;
}

export interface AppSettings {
  configVersion?: number;
  theme: UiThemeId;
  terminalTheme: TerminalThemeId;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  cursorStyle: "bar" | "block" | "underline";
  telemetryIntervalMs: number;
  /** Scrollback buffer per terminal pane, in lines. Older backends may omit it. */
  terminalScrollback?: number;
  defaultDownloadDir: string;
  sftpShowHidden: boolean;
  autoFollowCwd: boolean;
  autoAcceptUnknownHostKey: boolean;
  rightClickPaste: boolean;
  copyOnSelect: boolean;
  pasteConfirmMultiline: boolean;
  composeBarOpen: boolean;
  quickCommandBarOpen: boolean;
  highlightEnabled: boolean;
  highlightRules: HighlightRule[];
  autoReconnect: boolean;
  mcp?: McpSettings;
  checkUpdates?: boolean;
  updateChannel?: UpdateChannel;
  privacyConsentAccepted?: boolean;
  privacyConsentVersion?: string;
  vaultLockTimeoutMin?: number;
  appLockPinHash?: string | null;
  locale?: string;
  localShell?: string;
  autoRecordSessions?: boolean;
  sftpConcurrency?: number;
  sftpChunkSizeKb?: number;
  sftpSpeedLimitKbps?: number;
  anonymousAnalytics?: boolean;
  onboardingCompleted?: boolean;
  ai?: AiSettings;
  cloudSync?: CloudSyncSettings;
  workspaces?: WorkspaceProfile[];
  sftpBookmarks?: Record<string, string[]>;
  selectionToolbarEnabled?: boolean;
  alertCpuThreshold?: number;
  alertMemThreshold?: number;
  alertDiskThreshold?: number;
  bellNotificationEnabled?: boolean;
}

export interface WorkspaceProfile {
  id: string;
  name: string;
  description: string;
  hostIds: string[];
  openSftp: boolean;
  createdAt: number;
}

export interface CloudSyncSettings {
  enabled: boolean;
  provider: string;
  endpointUrl: string;
  username: string;
  hasPassword?: boolean;
  hasPassphrase?: boolean;
  remoteFileName: string;
  syncSecrets: boolean;
  syncSettings: boolean;
  lastSyncAt?: number | null;
  lastSyncDirection?: string | null;
  lastRevision?: number;
}

export interface CloudSyncResult {
  action: "test" | "push" | "pull" | string;
  ok: boolean;
  revision: number;
  hostsCount: number;
  snippetsCount: number;
  knownHostsCount: number;
  remoteUrl: string;
  timestampSec: number;
  message: string;
}

export interface CrontabJob {
  id: string;
  schedule: string;
  command: string;
  comment: string;
  enabled: boolean;
}

export type AiProviderId =
  | "deepseek"
  | "dashscope"
  | "zhipu"
  | "moonshot"
  | "openai"
  | "ollama"
  | "custom";

export interface AiSettings {
  provider: string;
  baseUrl: string;
  model: string;
  hasApiKey?: boolean;
  temperature: number;
  maxTokens: number;
  redactContext: boolean;
}

export interface AiChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AiChatRequest {
  mode: "chat" | "generate" | "explain";
  prompt: string;
  terminalContext?: string | null;
  hostLabel?: string | null;
  osHint?: string | null;
  history?: AiChatMessage[];
}

export interface AiSuggestedCommand {
  command: string;
  riskLevel: McpRiskLevel;
  riskReasons: string[];
}

export interface AiChatResponse {
  reply: string;
  model: string;
  provider: string;
  commands: AiSuggestedCommand[];
  redactedSecretCount: number;
  durationMs: number;
}

export interface BatchExecRequest {
  hostIds: string[];
  command: string;
  concurrency?: number;
  timeoutSec?: number;
}

export interface BatchHostResult {
  batchId: string;
  hostId: string;
  hostName: string;
  hostAddr: string;
  group: string;
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  reusedSession: boolean;
  error?: string | null;
}

export interface BatchExecSummary {
  batchId: string;
  command: string;
  startedAtMs: number;
  finishedAtMs: number;
  total: number;
  succeeded: number;
  failed: number;
  results: BatchHostResult[];
}

export interface HostProbeResult {
  hostId: string;
  reachable: boolean;
  rttMs: number | null;
  error?: string | null;
}

export interface DockerContainerInfo {
  id: string;
  name: string;
  image: string;
  status: string;
  state: string;
  ports: string;
  cpuPercent: string;
  memUsage: string;
}

export interface SystemdServiceInfo {
  unit: string;
  loadState: string;
  activeState: string;
  subState: string;
  description: string;
}

export interface RemoteSearchMatch {
  path: string;
  lineNumber: number | null;
  preview: string;
  isDir: boolean;
}

export interface KnownHostRecord {
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  trustedAt: number;
}

export type TunnelStatus = "active" | "stopped" | "error";

export interface TunnelInfo {
  id: string;
  sessionId: string;
  name: string;
  kind: TunnelKind;
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  activeConnections: number;
  bytesTx: number;
  bytesRx: number;
  status: TunnelStatus;
  error?: string | null;
  createdAt: number;
}

export interface CreateTunnelRequest {
  sessionId: string;
  name?: string | null;
  kind?: TunnelKind;
  localHost?: string;
  localPort: number;
  remoteHost?: string;
  remotePort?: number;
}

export interface SshKeyInfo {
  id: string;
  name: string;
  path: string;
  publicKeyPath: string;
  algorithm: string;
  fingerprint: string;
  publicKey: string;
  encrypted: boolean;
  managed: boolean;
  createdAt: number;
}

export interface GenerateKeyRequest {
  name: string;
  algorithm: "ed25519" | "ecdsa-p256" | "ecdsa-p384" | "rsa2048" | "rsa4096";
  passphrase?: string;
  comment?: string;
  saveToSshDir?: boolean;
}

export interface HostKeyPromptEvent {
  promptId: string;
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  mismatch: boolean;
  previousFingerprint?: string | null;
}

export interface AuthPromptItem {
  prompt: string;
  echo: boolean;
}

export interface AuthPromptEvent {
  promptId: string;
  host: string;
  port: number;
  username: string;
  name: string;
  instructions: string;
  prompts: AuthPromptItem[];
}

export interface ConnectResult {
  sessionId: string;
  hostLabel: string;
  homeDir: string;
}

export type SessionKind = "ssh" | "local" | "demo";

export interface SerialPortInfo {
  path: string;
  label: string;
}

export interface LocalShellOption {
  id: string;
  label: string;
  available: boolean;
}

export interface SessionRecordingInfo {
  fileName: string;
  title: string;
  createdAt: number;
  sizeBytes: number;
  width: number;
  height: number;
}

export interface SessionMeta {
  sessionId: string;
  kind: SessionKind;
  protocol?: HostProtocol;
  encoding?: string;
  localShell?: string;
  label: string;
  hostLabel: string;
  hostId?: string;
  quickConnectReq?: QuickConnectRequest;
  colorTag: string;
  homeDir: string;
  status: "connected" | "connecting" | "disconnected";
}

export type SplitDirection = "horizontal" | "vertical";

export type PaneNode =
  | {
      type: "leaf";
      paneId: string;
      sessionId: string;
      kind: SessionKind;
      title: string;
      status: "connected" | "connecting" | "disconnected";
      reconnectNonce?: number;
    }
  | {
      type: "split";
      id: string;
      direction: SplitDirection;
      ratio: number;
      first: PaneNode;
      second: PaneNode;
    };

export interface TabItem {
  id: string;
  title: string;
  colorTag: string;
  kind: SessionKind;
  protocol?: HostProtocol;
  viewMode?: "terminal" | "sftp";
  primarySessionId: string;
  root: PaneNode;
  activePaneId: string;
  maximizedPaneId: string | null;
  broadcastMode: boolean;
  hasBell?: boolean;
}

export interface PendingMultilinePaste {
  paneId: string;
  text: string;
  lineCount: number;
}

export interface ActiveSessionSummary {
  sessionId: string;
  sourceHostId?: string | null;
  hostLabel: string;
  host: string;
  port: number;
  username: string;
  homeDir: string;
}

export interface ConfigBundleExportOptions {
  includeSecrets?: boolean;
  encryptPassphrase?: string | null;
  includeHosts?: boolean;
  includeSnippets?: boolean;
  includeSettings?: boolean;
  includeKnownHosts?: boolean;
}

export interface ConfigBundleImportResult {
  hostsImported: number;
  snippetsImported: number;
  knownHostsImported: number;
  settingsUpdated: boolean;
  merge: boolean;
}

export interface FwptAccountView {
  loggedIn: boolean;
  sub: string;
  name: string;
  email: string;
  role: string;
}

export interface FeedbackSubmitInput {
  category: "bug" | "feature" | "ux" | "license" | "other";
  rating: number;
  title: string;
  content: string;
  contact: string;
  includeDiagnostics: boolean;
  diagnosticsSummary?: Record<string, unknown>;
}

export interface FeedbackTicketItem {
  id: number;
  ticket_no: string;
  app_key: string;
  app_name: string;
  category: string;
  rating: number;
  title: string;
  content: string;
  status: string;
  admin_reply: string;
  replied_at: string;
  user_read: boolean;
  created_at: string;
}

export interface FeedbackMineResponse {
  items: FeedbackTicketItem[];
  unread_count: number;
}
