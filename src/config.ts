/**
 * 配置与运行状态：遵循 XDG 目录规范，支持 QWB_* 环境变量覆盖
 * 配置按端分组：共享项置顶层，Qoder CLI 专属在 cli.*，桌面端专属在 desktop.*
 * 旧扁平配置（qoderBin/qoderModel/...）与旧环境变量永久兼容并自动迁移
 * @module config
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ERROR_CODE_MAX_CHARS, sanitizeSingleLine, type QoderErrorClass } from './bridge/error-class.js';
import { backendProfile } from './bridge/backend.js';

/** 包名，用于目录名 */
const APP = 'qoder-wechat-bridge';

/** 配置目录：$QWB_CONFIG_DIR > $XDG_CONFIG_HOME/qoder-wechat-bridge > ~/.config/qoder-wechat-bridge */
export function configDir(): string {
  return (
    process.env.QWB_CONFIG_DIR ??
    path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), APP)
  );
}

/** 状态目录：$QWB_STATE_DIR > $XDG_STATE_HOME/qoder-wechat-bridge > ~/.local/state/qoder-wechat-bridge */
export function stateDir(): string {
  return (
    process.env.QWB_STATE_DIR ??
    path.join(process.env.XDG_STATE_HOME ?? path.join(os.homedir(), '.local', 'state'), APP)
  );
}

/** 配置文件路径 */
export function configPath(): string {
  return path.join(configDir(), 'config.json');
}

/** 状态文件路径 */
export function statePath(): string {
  return path.join(stateDir(), 'state.json');
}

/** 运行记录路径：保存当前桥接进程的 pid，供 stop 命令定位 */
export function runInfoPath(): string {
  return path.join(stateDir(), 'run.json');
}

/** 桥接进程的运行记录 */
export interface RunInfo {
  /** 进程 id */
  pid: number;
  /** 父进程 id */
  ppid: number;
  /** 启动时间（ISO 字符串） */
  startedAt: string;
  /** 启动时的工作目录 */
  cwd: string;
}

/** 把当前进程登记为运行中的桥接服务 */
export function writeRunInfo(): void {
  const info: RunInfo = {
    pid: process.pid,
    ppid: process.ppid,
    startedAt: new Date().toISOString(),
    cwd: process.cwd(),
  };
  writeAtomic(runInfoPath(), `${JSON.stringify(info, null, 2)}\n`, 0o600);
}

/**
 * 读取运行记录
 * @returns 运行记录；文件缺失或内容损坏时返回 null
 */
export function readRunInfo(): RunInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(runInfoPath(), 'utf-8')) as Partial<RunInfo>;
    if (typeof raw.pid !== 'number' || raw.pid <= 0) return null;
    return { pid: raw.pid, ppid: raw.ppid ?? 0, startedAt: raw.startedAt ?? '', cwd: raw.cwd ?? '' };
  } catch {
    return null;
  }
}

/**
 * 删除运行记录
 * @param expectedPid - 传入时只删除属于该 pid 的记录，避免覆盖新实例的登记
 */
export function clearRunInfo(expectedPid?: number): void {
  if (expectedPid !== undefined) {
    const current = readRunInfo();
    if (current && current.pid !== expectedPid) return;
  }
  try {
    fs.rmSync(runInfoPath());
  } catch {
    // 记录本就不存在，无需处理
  }
}

/** 后端选择：auto 按环境探测，cli / desktop 显式指定 */
export type BackendKind = 'auto' | 'cli' | 'desktop';

/** 桌面发行版 Profile 选择 */
export type DesktopProfileKind = 'auto' | 'qoder-cn' | 'qoder-intl';

/** CLI 端专属配置 */
export interface CliConfig {
  /** qodercli 可执行文件名或绝对路径（国际版 qodercli / CN qoderclicn） */
  bin: string;
  /** 可选模型名，空串表示用 Qoder 默认 */
  model: string;
  /** 传给 qodercli --permission-mode 的模式 */
  permissionMode: string;
  /** Qoder 会话的工作目录；空串表示不限定（在用户主目录下运行全局会话） */
  cwd: string;
  /** 是否在 Qoder 会话中加载长期记忆（QODER_MEMORY_HEADLESS） */
  memory: boolean;
  /** 人设文件路径；文件存在时作为 --append-system-prompt 传入 */
  personaFile: string;
  /** 单个任务最长执行时间 */
  timeoutMs: number;
  /** qodercli --version 预检超时 */
  preflightTimeoutMs: number;
}

/** 桌面端专属配置 */
export interface DesktopConfig {
  /** 桌面发行版 Profile：auto 按环境识别 */
  profile: DesktopProfileKind;
  /** 默认模型，空串表示用执行端默认 */
  model: string;
  /** 权限模式（snake_case 沿用 CLI 取值，由适配器映射为官方枚举） */
  permissionMode: string;
  /** 提交 + 观测总超时 */
  timeoutMs: number;
  /** 新建桌面会话的标题 */
  sessionTitle: string;
  /** 凭据文件覆盖路径（调试/status 用）；正常由桌面注入 env */
  credentialFile: string;
}

/** 桥接服务配置 */
export interface Config {
  /** 后端选择（共享） */
  backend: BackendKind;
  /** iLink API 基础地址，登录成功后服务端可能下发新的 baseUrl */
  baseUrl: string;
  /** 扫码登录拿到的 Bearer token */
  token: string;
  /** 机器人账号 id（登录返回的 ilink_bot_id） */
  botId: string;
  /** 唯一授权发送者的 ilink user id（扫码登录时自动写入） */
  ownerUserId: string;
  /** 额外允许的发送者 */
  allowFrom: string[];
  /** ownerUserId 为空时是否信任首个发送者（公网部署建议 false） */
  allowFirstSender: boolean;
  /** 入站附件存放目录；默认在状态目录下，可指向磁盘更宽裕的位置 */
  inboxDir: string;
  /** 语音合成发音人（macOS say） */
  ttsVoice: string;
  /** typing 保活间隔 */
  typingKeepAliveMs: number;
  /** 单条微信消息最大字符数 */
  maxReplyChars: number;
  /** 单轮最多下行条数（官方实测约 10 条，留 1 条余量） */
  maxRepliesPerTurn: number;
  /** getUpdates 长轮询超时 */
  pollTimeoutMs: number;
  /** outbox 最大条数，超出后丢弃最旧消息 */
  outboxMaxItems: number;
  /** outbox 消息最长保留时间 */
  outboxTtlMs: number;
  /** 永久 / 未知失败达到该次数后移入隔离区 */
  poisonMaxAttempts: number;
  /** 瞬时失败达到该次数后移入隔离区 */
  transientMaxAttempts: number;
  /** 隔离区最大条数 */
  quarantineMaxItems: number;
  /** 隔离区消息最长保留时间 */
  quarantineTtlMs: number;
  /** 单条用户错误提示最大字符数 */
  userErrorMaxChars: number;
  /** 同类错误提示的去重窗口时长 */
  errorDedupWindowMs: number;
  /** 单次失败诊断文件最大字节数 */
  diagnosticMaxBytes: number;
  /** 诊断文件保留天数 */
  diagnosticRetentionDays: number;
  /** /sessions 清单最多展示条数（控制下行额度） */
  sessionListLimit: number;
  /** CLI 端专属 */
  cli: CliConfig;
  /** 桌面端专属 */
  desktop: DesktopConfig;
}

/** 旧扁平覆盖键（编程接口兼容） */
export type LegacyFlatOverrides = Partial<Record<keyof typeof LEGACY_FLAT_KEY_MAP, unknown>>;

/** 配置覆盖：新结构部分字段（组内亦可部分）+ 旧扁平键兼容 */
export type ConfigOverrides = Partial<Omit<Config, 'cli' | 'desktop'>> & {
  cli?: Partial<CliConfig>;
  desktop?: Partial<DesktopConfig>;
} & LegacyFlatOverrides;

/** 旧扁平配置键 → 新分组路径（兼容读取与迁移用） */
export const LEGACY_FLAT_KEY_MAP = {
  qoderBin: ['cli', 'bin'],
  qoderModel: ['cli', 'model'],
  permissionMode: ['cli', 'permissionMode'],
  cwd: ['cli', 'cwd'],
  memoryEnabled: ['cli', 'memory'],
  personaFile: ['cli', 'personaFile'],
  qoderTimeoutMs: ['cli', 'timeoutMs'],
  preflightVersionTimeoutMs: ['cli', 'preflightTimeoutMs'],
} as const;

/** 旧扁平键视图（只读 getter，@deprecated） */
export interface LegacyFlatView {
  /** @deprecated 使用 config.cli.bin */
  readonly qoderBin: string;
  /** @deprecated 使用 config.cli.model */
  readonly qoderModel: string;
  /** @deprecated 使用 config.cli.permissionMode */
  readonly permissionMode: string;
  /** @deprecated 使用 config.cli.cwd */
  readonly cwd: string;
  /** @deprecated 使用 config.cli.memory */
  readonly memoryEnabled: boolean;
  /** @deprecated 使用 config.cli.personaFile */
  readonly personaFile: string;
  /** @deprecated 使用 config.cli.timeoutMs */
  readonly qoderTimeoutMs: number;
  /** @deprecated 使用 config.cli.preflightTimeoutMs */
  readonly preflightVersionTimeoutMs: number;
}

/**
 * 给对象挂上旧键只读 getter（不可枚举，不参与 JSON 序列化与展开）
 * @param config - 新结构配置
 * @returns 带旧键 getter 的配置视图
 */
function withLegacyGetters(config: Config): Config & LegacyFlatView {
  const defs: PropertyDescriptorMap = {};
  for (const [legacyKey, [group, key]] of Object.entries(LEGACY_FLAT_KEY_MAP)) {
    defs[legacyKey] = {
      enumerable: false,
      configurable: false,
      get: () => (config[group as 'cli'] as unknown as Record<string, unknown>)[key],
    };
  }
  return Object.defineProperties(config, defs) as Config & LegacyFlatView;
}

/** 默认配置：面向通用场景，安全优先 */
export const DEFAULT_CONFIG: Config & LegacyFlatView = withLegacyGetters({
  backend: 'auto',
  baseUrl: 'https://ilinkai.weixin.qq.com',
  token: '',
  botId: '',
  ownerUserId: '',
  allowFrom: [],
  allowFirstSender: false,
  inboxDir: path.join(stateDir(), 'inbox'),
  ttsVoice: 'Tingting',
  typingKeepAliveMs: 5_000,
  maxReplyChars: 2_000,
  maxRepliesPerTurn: 9,
  pollTimeoutMs: 35_000,
  outboxMaxItems: 200,
  outboxTtlMs: 24 * 60 * 60_000,
  poisonMaxAttempts: 3,
  transientMaxAttempts: 10,
  quarantineMaxItems: 500,
  quarantineTtlMs: 7 * 24 * 60 * 60_000,
  userErrorMaxChars: 300,
  errorDedupWindowMs: 10 * 60_000,
  diagnosticMaxBytes: 64 * 1024,
  diagnosticRetentionDays: 7,
  sessionListLimit: 10,
  cli: {
    bin: 'qodercli',
    model: '',
    permissionMode: 'dont_ask',
    cwd: '',
    memory: true,
    personaFile: path.join(configDir(), 'persona.md'),
    timeoutMs: 10 * 60_000,
    preflightTimeoutMs: 5_000,
  },
  desktop: {
    profile: 'auto',
    model: '',
    permissionMode: 'bypass_permissions',
    timeoutMs: 10 * 60_000,
    sessionTitle: '微信 (qwb)',
    credentialFile: '',
  },
});

/** 共享环境变量覆盖表 */
const SHARED_ENV_OVERRIDES: ReadonlyArray<[keyof Config, string, (raw: string) => unknown]> = [
  ['baseUrl', 'QWB_BASE_URL', (v) => v],
  ['token', 'QWB_TOKEN', (v) => v],
  ['botId', 'QWB_BOT_ID', (v) => v],
  ['ownerUserId', 'QWB_OWNER_ID', (v) => v],
  ['allowFrom', 'QWB_ALLOW_FROM', (v) => v.split(',').map((s) => s.trim()).filter(Boolean)],
  ['allowFirstSender', 'QWB_ALLOW_FIRST_SENDER', (v) => v === '1' || v === 'true'],
  ['inboxDir', 'QWB_INBOX_DIR', (v) => v],
  ['ttsVoice', 'QWB_TTS_VOICE', (v) => v],
  ['typingKeepAliveMs', 'QWB_TYPING_KEEPALIVE_MS', (v) => Number(v)],
  ['maxReplyChars', 'QWB_MAX_REPLY_CHARS', (v) => Number(v)],
  ['maxRepliesPerTurn', 'QWB_MAX_REPLIES', (v) => Number(v)],
  ['outboxMaxItems', 'QWB_OUTBOX_MAX', (v) => Number(v)],
  ['outboxTtlMs', 'QWB_OUTBOX_TTL_MS', (v) => Number(v)],
  ['poisonMaxAttempts', 'QWB_POISON_ATTEMPTS', (v) => Number(v)],
  ['transientMaxAttempts', 'QWB_TRANSIENT_ATTEMPTS', (v) => Number(v)],
  ['quarantineMaxItems', 'QWB_QUARANTINE_MAX', (v) => Number(v)],
  ['quarantineTtlMs', 'QWB_QUARANTINE_TTL_MS', (v) => Number(v)],
  ['userErrorMaxChars', 'QWB_USER_ERROR_CHARS', (v) => Number(v)],
  [
    'errorDedupWindowMs',
    'QWB_ERROR_DEDUP_WINDOW_MS',
    // 非法值必须回落默认：NaN 会让窗口永不过期，用户首次失败后永久只收到 ack
    (v) => {
      const parsed = Number(v);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CONFIG.errorDedupWindowMs;
    },
  ],
  ['diagnosticMaxBytes', 'QWB_DIAG_MAX_BYTES', (v) => Number(v)],
  ['diagnosticRetentionDays', 'QWB_DIAG_RETENTION_DAYS', (v) => Number(v)],
  [
    'sessionListLimit',
    'QWB_SESSION_LIST_LIMIT',
    // 非法值回落默认：清单上限必须为正整数，否则截断逻辑失效
    (v) => {
      const parsed = Number(v);
      return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_CONFIG.sessionListLimit;
    },
  ],
  ['backend', 'QWB_BACKEND', (v) => (['auto', 'cli', 'desktop'].includes(v) ? v : 'auto')],
];

/** CLI 端环境变量（新名，优先） */
const CLI_ENV_OVERRIDES: ReadonlyArray<[keyof CliConfig, string, (raw: string) => unknown]> = [
  ['bin', 'QWB_CLI_BIN', (v) => v],
  ['model', 'QWB_CLI_MODEL', (v) => v],
  ['permissionMode', 'QWB_CLI_PERMISSION_MODE', (v) => v],
  ['cwd', 'QWB_CLI_CWD', (v) => v],
  ['memory', 'QWB_CLI_MEMORY', (v) => !['0', 'false', 'no', 'off'].includes(v.toLowerCase())],
  ['personaFile', 'QWB_CLI_PERSONA_FILE', (v) => v],
  ['timeoutMs', 'QWB_CLI_TIMEOUT_MS', (v) => Number(v)],
  ['preflightTimeoutMs', 'QWB_CLI_PREFLIGHT_TIMEOUT_MS', (v) => Number(v)],
];

/** CLI 端旧环境变量（永久兼容读取，新名优先） */
const CLI_LEGACY_ENV_OVERRIDES: ReadonlyArray<[keyof CliConfig, string, (raw: string) => unknown]> = [
  ['bin', 'QWB_QODER_BIN', (v) => v],
  ['model', 'QWB_MODEL', (v) => v],
  ['permissionMode', 'QWB_PERMISSION_MODE', (v) => v],
  ['cwd', 'QWB_CWD', (v) => v],
  ['memory', 'QWB_MEMORY', (v) => !['0', 'false', 'no', 'off'].includes(v.toLowerCase())],
  ['personaFile', 'QWB_PERSONA_FILE', (v) => v],
  ['timeoutMs', 'QWB_TIMEOUT_MS', (v) => Number(v)],
  ['preflightTimeoutMs', 'QWB_PREFLIGHT_VERSION_TIMEOUT_MS', (v) => Number(v)],
];

/** 桌面端环境变量 */
const DESKTOP_ENV_OVERRIDES: ReadonlyArray<[keyof DesktopConfig, string, (raw: string) => unknown]> = [
  ['profile', 'QWB_DESKTOP_PROFILE', (v) => (['auto', 'qoder-cn', 'qoder-intl'].includes(v) ? v : 'auto')],
  ['model', 'QWB_DESKTOP_MODEL', (v) => v],
  ['permissionMode', 'QWB_DESKTOP_PERMISSION_MODE', (v) => v],
  ['timeoutMs', 'QWB_DESKTOP_TIMEOUT_MS', (v) => Number(v)],
  ['sessionTitle', 'QWB_DESKTOP_SESSION_TITLE', (v) => v],
  ['credentialFile', 'QWB_DESKTOP_CREDENTIAL_FILE', (v) => v],
];

/** 某个微信用户对应的 Qoder 会话 */
export interface SessionRecord {
  sessionId: string;
  updatedAt: number;
  turns: number;
  /** 记录所属适配器；存量记录无此字段，视为 qoder-cli */
  adapter?: string;
  /** CLI 会话创建/续接时的后端 bin（仅 qoder-cli 记录使用） */
  bin?: string;
  /** 桌面会话的 authority endpoint（仅 qoder-desktop 记录使用，诊断用） */
  authorityEndpointId?: string;
}

/** 微信对话 → 桌面任务绑定 */
export interface BindingRecord {
  /** 绑定的桌面会话 id */
  sessionId: string;
  /** 绑定时的会话标题（展示用） */
  title: string;
  /** 绑定时间 */
  boundAt: number;
}

/**
 * 取当前适配器下的活动会话指针；跨适配器返回 undefined
 * qoder-cli 额外按后端 kind 比较（同后端不同写法共享会话存储，intl/CN 不共享）
 * @param state - 运行状态
 * @param userId - 微信用户 id
 * @param adapterId - 当前适配器 id（qoder-cli / qoder-desktop）
 * @param bin - 当前 CLI bin（仅 qoder-cli 使用）
 * @returns 可续接的指针；无记录或跨适配器时 undefined
 */
export function activeSession(
  state: State,
  userId: string,
  adapterId: string,
  bin?: string,
): SessionRecord | undefined {
  const record = state.sessions[userId];
  if (!record) return undefined;
  const recordAdapter = typeof record.adapter === 'string' && record.adapter ? record.adapter : 'qoder-cli';
  if (recordAdapter !== adapterId) return undefined;
  if (adapterId === 'qoder-cli' && bin) {
    // 手改/损坏的 state 可能把 bin 写成非字符串；收窄后再推导，避免 path.basename 抛错
    const recordBin =
      typeof record.bin === 'string' && record.bin.trim() ? record.bin : DEFAULT_CONFIG.cli.bin;
    return backendProfile(recordBin).kind === backendProfile(bin).kind ? record : undefined;
  }
  return record;
}

/** 出站消息类别 */
export type OutboxItemKind = 'reply' | 'notice' | 'error';

/** 因超时/额度未能送达、留待下次入站补发的结果 */
export interface OutboxItem {
  id: string;
  toUserId: string;
  text: string;
  kind: OutboxItemKind;
  createdAt: number;
  /** UTF-8 字节数，入队时计算（用于日志与 status） */
  bytes: number;
  /** 永久 / 未知失败次数 */
  failures: number;
  /** 瞬时失败次数 */
  transientFailures: number;
  /** 最近一次失败类别 */
  lastErrorKind?: string;
  /** 最近一次失败时间 */
  lastErrorAt?: number;
  /** 关联任务 id */
  taskId?: string;
}

/** 已判定为毒丸、不再自动补发的消息 */
export interface QuarantineItem extends OutboxItem {
  quarantinedAt: number;
  reason: string;
  /** 脱敏后的截断预览 */
  preview: string;
}

/** 下行额度连续告警状态 */
export interface QuotaState {
  /** 连续命中 ret=-2 的入站窗口数 */
  streak: number;
  /** 最近一次 ret=-2 的时间 */
  lastAt: number;
}

/** 最近一次任务失败记录，供 status 展示 */
export interface LastFailureRecord {
  /** 传输层类别，取自 QoderErrorKind */
  kind: string;
  /** 业务语义类别 */
  errorClass: QoderErrorClass;
  /** 归一化后的 error_code */
  errorCode?: string;
  /** 退出码；null 表示未知（超时 / 无法启动） */
  exitCode: number | null;
  /** 发生时间（毫秒时间戳） */
  at: number;
  /** 关联任务 id */
  taskId: string;
}

/** 持久化运行状态 */
export interface State {
  /** 状态版本 */
  version: number;
  /** getUpdates 游标，重启不丢消息 */
  getUpdatesBuf: string;
  sessions: Record<string, SessionRecord>;
  /** 微信对话 → 桌面任务绑定 */
  bindings: Record<string, BindingRecord>;
  outbox: OutboxItem[];
  /** 隔离区，重启后不回到 outbox */
  quarantine: QuarantineItem[];
  /** 下行额度连续告警 */
  quota: QuotaState;
  /** 最近处理过的消息 id，用于去重 */
  seenMessageIds: string[];
  /** 微信用户 -> 指定的模型 id（缺省用配置里的默认模型） */
  models: Record<string, string>;
  /** 微信用户 -> 最近一次入站消息的 context_token，供主动提醒使用 */
  contextTokens: Record<string, string>;
  /** 最近一次任务失败；从未失败时为 null */
  lastFailure: LastFailureRecord | null;
}

/** 状态默认值 */
export const DEFAULT_STATE: State = {
  version: 2,
  getUpdatesBuf: '',
  sessions: {},
  bindings: {},
  outbox: [],
  quarantine: [],
  quota: { streak: 0, lastAt: 0 },
  seenMessageIds: [],
  models: {},
  contextTokens: {},
  lastFailure: null,
};

/**
 * 确保配置目录与状态目录存在
 */
export function ensureDirs(): void {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
}

/**
 * 原子写文件：先写临时文件再改名
 * @param filePath - 目标文件
 * @param content - 文本内容
 * @param mode - 文件权限
 */
function writeAtomic(filePath: string, content: string, mode?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, { encoding: 'utf-8', mode });
  fs.renameSync(tmp, filePath);
}

/**
 * 判断是否为普通对象
 * @param value - 任意值
 * @returns 是否为普通对象
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 读取数字字段，非法值回退
 * @param value - 原始值
 * @param fallback - 回退值
 * @returns 数字
 */
function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 共享键集合（用于从文件原始对象中挑出共享项） */
const SHARED_KEYS: ReadonlyArray<keyof Config> = [
  'backend',
  'baseUrl',
  'token',
  'botId',
  'ownerUserId',
  'allowFrom',
  'allowFirstSender',
  'inboxDir',
  'ttsVoice',
  'typingKeepAliveMs',
  'maxReplyChars',
  'maxRepliesPerTurn',
  'pollTimeoutMs',
  'outboxMaxItems',
  'outboxTtlMs',
  'poisonMaxAttempts',
  'transientMaxAttempts',
  'quarantineMaxItems',
  'quarantineTtlMs',
  'userErrorMaxChars',
  'errorDedupWindowMs',
  'diagnosticMaxBytes',
  'diagnosticRetentionDays',
  'sessionListLimit',
];

/**
 * 组内逐字段合并：只覆盖 partial 中出现的字段
 * @param base - 默认组
 * @param partial - 文件/覆盖提供的组
 * @returns 合并结果
 */
function mergeCli(base: CliConfig, partial: Partial<CliConfig> | undefined): CliConfig {
  return {
    bin: typeof partial?.bin === 'string' ? partial.bin : base.bin,
    model: typeof partial?.model === 'string' ? partial.model : base.model,
    permissionMode:
      typeof partial?.permissionMode === 'string' ? partial.permissionMode : base.permissionMode,
    cwd: typeof partial?.cwd === 'string' ? partial.cwd : base.cwd,
    memory: typeof partial?.memory === 'boolean' ? partial.memory : base.memory,
    personaFile: typeof partial?.personaFile === 'string' ? partial.personaFile : base.personaFile,
    timeoutMs: asNumber(partial?.timeoutMs, base.timeoutMs),
    preflightTimeoutMs: asNumber(partial?.preflightTimeoutMs, base.preflightTimeoutMs),
  };
}

/**
 * 桌面端组内逐字段合并
 * @param base - 默认组
 * @param partial - 文件/覆盖提供的组
 * @returns 合并结果
 */
function mergeDesktop(base: DesktopConfig, partial: Partial<DesktopConfig> | undefined): DesktopConfig {
  const profile =
    partial?.profile === 'qoder-cn' || partial?.profile === 'qoder-intl' || partial?.profile === 'auto'
      ? partial.profile
      : base.profile;
  return {
    profile,
    model: typeof partial?.model === 'string' ? partial.model : base.model,
    permissionMode:
      typeof partial?.permissionMode === 'string' ? partial.permissionMode : base.permissionMode,
    timeoutMs: asNumber(partial?.timeoutMs, base.timeoutMs),
    sessionTitle: typeof partial?.sessionTitle === 'string' ? partial.sessionTitle : base.sessionTitle,
    credentialFile:
      typeof partial?.credentialFile === 'string' ? partial.credentialFile : base.credentialFile,
  };
}

/** 归一化产物 */
export interface NormalizedConfig {
  /** 归一后的完整配置（未叠 env） */
  config: Config;
  /** 原始文件中命中的旧扁平键 */
  legacyKeys: string[];
  /** 原始文件中的未知顶层键（迁移写回时保留） */
  unknownKeys: Record<string, unknown>;
}

/**
 * 把任意来源（文件/覆盖）的配置对象归一为新结构
 * 支持旧扁平键 → cli.*；组内逐字段合并；未知键原样保留
 * @param raw - 原始对象
 * @returns 归一结果
 */
export function normalizeConfigInput(raw: unknown): NormalizedConfig {
  const record = isRecord(raw) ? raw : {};
  const legacyKeys = Object.keys(LEGACY_FLAT_KEY_MAP).filter((key) => record[key] !== undefined);
  const legacyCli: Partial<CliConfig> = {};
  for (const key of legacyKeys) {
    const [group, field] = LEGACY_FLAT_KEY_MAP[key as keyof typeof LEGACY_FLAT_KEY_MAP];
    if (group === 'cli') {
      (legacyCli as unknown as Record<string, unknown>)[field] = record[key];
    }
  }
  const config: Config = {
    ...DEFAULT_CONFIG,
    backend:
      record.backend === 'cli' || record.backend === 'desktop' || record.backend === 'auto'
        ? record.backend
        : DEFAULT_CONFIG.backend,
    cli: mergeCli(DEFAULT_CONFIG.cli, { ...legacyCli, ...(isRecord(record.cli) ? (record.cli as Partial<CliConfig>) : {}) }),
    desktop: mergeDesktop(
      DEFAULT_CONFIG.desktop,
      isRecord(record.desktop) ? (record.desktop as Partial<DesktopConfig>) : undefined,
    ),
  };
  for (const key of SHARED_KEYS) {
    if (key === 'backend') continue;
    if (record[key] === undefined) continue;
    (config as unknown as Record<string, unknown>)[key] = record[key];
  }
  // 数值守卫：非法值回退默认（配置可能是手写的）
  const dedupWindow = Number(config.errorDedupWindowMs);
  config.errorDedupWindowMs =
    Number.isFinite(dedupWindow) && dedupWindow > 0 ? dedupWindow : DEFAULT_CONFIG.errorDedupWindowMs;
  const listLimit = Number(config.sessionListLimit);
  config.sessionListLimit =
    Number.isInteger(listLimit) && listLimit > 0 ? listLimit : DEFAULT_CONFIG.sessionListLimit;
  config.cli.timeoutMs = Number.isFinite(config.cli.timeoutMs) && config.cli.timeoutMs > 0
    ? config.cli.timeoutMs
    : DEFAULT_CONFIG.cli.timeoutMs;
  config.cli.preflightTimeoutMs = Number.isFinite(config.cli.preflightTimeoutMs) && config.cli.preflightTimeoutMs > 0
    ? config.cli.preflightTimeoutMs
    : DEFAULT_CONFIG.cli.preflightTimeoutMs;
  config.desktop.timeoutMs = Number.isFinite(config.desktop.timeoutMs) && config.desktop.timeoutMs > 0
    ? config.desktop.timeoutMs
    : DEFAULT_CONFIG.desktop.timeoutMs;

  const known = new Set<string>([...SHARED_KEYS, 'cli', 'desktop', ...Object.keys(LEGACY_FLAT_KEY_MAP)]);
  const unknownKeys: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!known.has(key)) unknownKeys[key] = value;
  }
  return { config, legacyKeys, unknownKeys };
}

/**
 * 把 patch 覆盖叠加到配置上（组内逐字段合并）
 * 只合并 patch 中显式出现的字段（含旧扁平键），绝不展开默认组，避免空覆盖重置已加载配置
 * @param base - 基础配置
 * @param patch - 覆盖（可为旧扁平键）
 * @returns 新配置
 */
export function applyConfigOverrides(base: Config, patch: unknown): Config {
  const record = isRecord(patch) ? patch : {};
  const legacyCli: Partial<CliConfig> = {};
  for (const legacyKey of Object.keys(LEGACY_FLAT_KEY_MAP) as Array<keyof typeof LEGACY_FLAT_KEY_MAP>) {
    if (record[legacyKey] === undefined) continue;
    const [, field] = LEGACY_FLAT_KEY_MAP[legacyKey];
    (legacyCli as unknown as Record<string, unknown>)[field] = record[legacyKey];
  }
  const next: Config = { ...base };
  for (const key of SHARED_KEYS) {
    if (record[key] !== undefined) (next as unknown as Record<string, unknown>)[key] = record[key];
  }
  next.cli = mergeCli(base.cli, {
    ...legacyCli,
    ...(isRecord(record.cli) ? (record.cli as Partial<CliConfig>) : {}),
  });
  next.desktop = mergeDesktop(
    base.desktop,
    isRecord(record.desktop) ? (record.desktop as Partial<DesktopConfig>) : undefined,
  );
  return next;
}

/**
 * 解析后端：显式配置优先，其次按凭据环境变量探测
 * @param config - 配置
 * @param env - 环境变量（默认 process.env）
 * @returns 生效后端
 */
export function resolveBackend(config: Pick<Config, 'backend'>, env: NodeJS.ProcessEnv = process.env): 'cli' | 'desktop' {
  if (config.backend === 'cli' || config.backend === 'desktop') return config.backend;
  return env.QODER_SDK_CREDENTIAL_FILE?.trim() ? 'desktop' : 'cli';
}

/**
 * 读取配置：默认值 <- 配置文件 <- 环境变量
 * 旧扁平键自动迁移到 cli.* 并备份原文件；失败不阻断（内存生效、下次重试）
 * @returns 合并后的配置
 */
export function loadConfig(): Config {
  let raw: unknown = {};
  try {
    raw = JSON.parse(fs.readFileSync(configPath(), 'utf-8')) as unknown;
  } catch {
    // 首次运行没有配置文件；JSON 非法时维持现状：告警 + 默认值，不覆写
    try {
      const text = fs.readFileSync(configPath(), 'utf-8');
      if (text.trim()) {
        // 使用 warn 级日志需要 log 模块，这里保持 config 模块零依赖：写 stderr 一次性提示
        process.stderr.write('[qwb] 配置文件 JSON 非法，已使用默认值（原文件未修改）\n');
      }
    } catch {
      // 文件不存在
    }
  }
  const { config: fileConfig, legacyKeys, unknownKeys } = normalizeConfigInput(raw);
  // 旧扁平键迁移：备份 + 写回新结构（幂等；失败不阻断）
  if (legacyKeys.length > 0) {
    try {
      ensureDirs();
      const backup = path.join(configDir(), `config.pre-v0.7.${Date.now()}.json`);
      fs.copyFileSync(configPath(), backup);
      const toWrite = { ...unknownKeys, ...fileConfig };
      writeAtomic(configPath(), JSON.stringify(toWrite, null, 2), 0o600);
      process.stderr.write(`[qwb] 配置已迁移到分组结构（cli.*），备份：${backup}\n`);
    } catch (err) {
      process.stderr.write(`[qwb] 配置迁移写盘失败，本次以内存值运行：${String(err)}\n`);
    }
  }
  // 环境变量覆盖（文件之后）
  const merged: Config = { ...fileConfig };
  for (const [key, envName, parse] of SHARED_ENV_OVERRIDES) {
    const value = process.env[envName];
    if (value === undefined || value === '') continue;
    (merged as unknown as Record<string, unknown>)[key] = parse(value);
  }
  merged.cli = mergeCli(merged.cli, envCliOverrides(process.env));
  merged.desktop = mergeDesktop(merged.desktop, envDesktopOverrides(process.env));
  return merged;
}

/**
 * 读取 CLI 组 env：新名优先，旧名 fallback
 * @param env - 环境变量
 * @returns CLI 组覆盖
 */
function envCliOverrides(env: NodeJS.ProcessEnv): Partial<CliConfig> {
  const out: Record<string, unknown> = {};
  for (const [key, legacyName, parse] of CLI_LEGACY_ENV_OVERRIDES) {
    const value = env[legacyName];
    if (value !== undefined && value !== '') out[key] = parse(value);
  }
  for (const [key, envName, parse] of CLI_ENV_OVERRIDES) {
    const value = env[envName];
    if (value !== undefined && value !== '') out[key] = parse(value);
  }
  return out as Partial<CliConfig>;
}

/**
 * 读取桌面组 env
 * @param env - 环境变量
 * @returns 桌面组覆盖
 */
function envDesktopOverrides(env: NodeJS.ProcessEnv): Partial<DesktopConfig> {
  const out: Record<string, unknown> = {};
  for (const [key, envName, parse] of DESKTOP_ENV_OVERRIDES) {
    const value = env[envName];
    if (value !== undefined && value !== '') out[key] = parse(value);
  }
  return out as Partial<DesktopConfig>;
}

/**
 * 保存配置（含 token，权限 600）
 * @param config - 要保存的配置
 */
export function saveConfig(config: Config): void {
  ensureDirs();
  writeAtomic(configPath(), JSON.stringify(config, null, 2), 0o600);
}

/**
 * 把旧版 / 损坏的 outbox 项补齐为新结构
 * @param raw - 原始项
 * @returns 归一化后的项
 */
function normalizeOutboxItem(raw: Record<string, unknown>): OutboxItem {
  const text = typeof raw.text === 'string' ? raw.text : '';
  const createdAt = asNumber(raw.createdAt, Date.now());
  const kind: OutboxItemKind = raw.kind === 'notice' || raw.kind === 'error' ? raw.kind : 'reply';
  return {
    id: typeof raw.id === 'string' ? raw.id : `${createdAt}-${Math.random().toString(36).slice(2, 8)}`,
    toUserId: typeof raw.toUserId === 'string' ? raw.toUserId : '',
    text,
    kind,
    createdAt,
    bytes: asNumber(raw.bytes, Buffer.byteLength(text, 'utf8')),
    failures: asNumber(raw.failures, asNumber(raw.attempts, 0)),
    transientFailures: asNumber(raw.transientFailures, 0),
    lastErrorKind: typeof raw.lastErrorKind === 'string' ? raw.lastErrorKind : undefined,
    lastErrorAt: typeof raw.lastErrorAt === 'number' ? raw.lastErrorAt : undefined,
    taskId: typeof raw.taskId === 'string' ? raw.taskId : undefined,
  };
}

/**
 * 把旧版 / 损坏的隔离项补齐为新结构
 * @param raw - 原始项
 * @returns 归一化后的隔离项
 */
function normalizeQuarantineItem(raw: Record<string, unknown>): QuarantineItem {
  const base = normalizeOutboxItem(raw);
  return {
    ...base,
    quarantinedAt: asNumber(raw.quarantinedAt, base.createdAt),
    reason: typeof raw.reason === 'string' ? raw.reason : 'unknown',
    preview: typeof raw.preview === 'string' ? raw.preview : base.text.slice(0, 120),
  };
}

/**
 * 归一化会话记录（容忍手改/旧版字段）
 * @param raw - 原始记录
 * @returns 会话记录；关键字段缺失时返回 null
 */
function normalizeSessionRecord(raw: unknown): SessionRecord | null {
  if (!isRecord(raw) || typeof raw.sessionId !== 'string' || !raw.sessionId) return null;
  return {
    sessionId: raw.sessionId,
    updatedAt: asNumber(raw.updatedAt, 0),
    turns: asNumber(raw.turns, 0),
    ...(typeof raw.adapter === 'string' && raw.adapter ? { adapter: raw.adapter } : {}),
    ...(typeof raw.bin === 'string' ? { bin: raw.bin } : {}),
    ...(typeof raw.authorityEndpointId === 'string' ? { authorityEndpointId: raw.authorityEndpointId } : {}),
  };
}

/**
 * 归一化绑定记录
 * @param raw - 原始记录
 * @returns 绑定记录；关键字段缺失时返回 null
 */
function normalizeBinding(raw: unknown): BindingRecord | null {
  if (!isRecord(raw) || typeof raw.sessionId !== 'string' || !raw.sessionId) return null;
  return {
    sessionId: raw.sessionId,
    title: typeof raw.title === 'string' ? raw.title : '',
    boundAt: asNumber(raw.boundAt, 0),
  };
}

/** 合法的语义类别取值，用于拦截被手改坏的 state.json */
const ERROR_CLASSES: readonly QoderErrorClass[] = ['model_quota', 'output_limit', 'auth', 'unknown'];

/** 任务 id 长度上限；实际由 makeTaskId 生成，约 13 字符 */
const TASK_ID_MAX_CHARS = 64;

/**
 * 把任意值归一化为最近失败记录
 * @param raw - 原始值
 * @returns 归一化后的记录；不可用时为 null
 */
function normalizeLastFailure(raw: unknown): LastFailureRecord | null {
  if (!isRecord(raw)) return null;
  return {
    kind: typeof raw.kind === 'string' ? raw.kind : 'exit',
    errorClass: ERROR_CLASSES.find((value) => value === raw.errorClass) ?? 'unknown',
    // errorCode / taskId 会拼进 status 的纯文本行与活路径共用同一套清洗
    errorCode: sanitizeSingleLine(raw.errorCode, ERROR_CODE_MAX_CHARS),
    exitCode: typeof raw.exitCode === 'number' ? raw.exitCode : null,
    at: asNumber(raw.at, 0),
    taskId: sanitizeSingleLine(raw.taskId, TASK_ID_MAX_CHARS) ?? '',
  };
}

/**
 * 把任意状态归一化为 v2
 * @param raw - 原始状态
 * @returns 归一化后的状态
 */
export function normalizeState(raw: Record<string, unknown>): State {
  const outbox = Array.isArray(raw.outbox) ? raw.outbox.filter(isRecord).map(normalizeOutboxItem) : [];
  const quarantine = Array.isArray(raw.quarantine)
    ? raw.quarantine.filter(isRecord).map(normalizeQuarantineItem)
    : [];
  const quotaRaw = isRecord(raw.quota) ? raw.quota : {};
  const sessions: Record<string, SessionRecord> = {};
  if (isRecord(raw.sessions)) {
    for (const [userId, record] of Object.entries(raw.sessions)) {
      const normalized = normalizeSessionRecord(record);
      if (normalized) sessions[userId] = normalized;
    }
  }
  const bindings: Record<string, BindingRecord> = {};
  if (isRecord(raw.bindings)) {
    for (const [userId, record] of Object.entries(raw.bindings)) {
      const normalized = normalizeBinding(record);
      if (normalized) bindings[userId] = normalized;
    }
  }
  return {
    ...DEFAULT_STATE,
    ...raw,
    version: 2,
    outbox,
    quarantine,
    quota: {
      streak: asNumber(quotaRaw.streak, 0),
      lastAt: asNumber(quotaRaw.lastAt, 0),
    },
    sessions,
    bindings,
    seenMessageIds: Array.isArray(raw.seenMessageIds)
      ? raw.seenMessageIds.filter((value): value is string => typeof value === 'string')
      : [],
    models: isRecord(raw.models) ? (raw.models as Record<string, string>) : {},
    contextTokens: isRecord(raw.contextTokens) ? (raw.contextTokens as Record<string, string>) : {},
    lastFailure: normalizeLastFailure(raw.lastFailure),
  };
}

/**
 * 读取状态
 * @returns 归一化后的状态
 */
export function loadState(): State {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(), 'utf-8')) as unknown;
    return normalizeState(isRecord(parsed) ? parsed : {});
  } catch {
    return normalizeState({});
  }
}

/**
 * 保存状态
 * @param state - 要保存的状态
 */
export function saveState(state: State): void {
  ensureDirs();
  writeAtomic(statePath(), JSON.stringify(state, null, 2), 0o600);
}

/**
 * 迁移旧版（项目内 data/config.json）配置到 XDG 目录，便于本地升级
 * @returns 是否发生了迁移
 */
export function migrateLegacyConfig(legacyPath: string): boolean {
  if (fs.existsSync(configPath()) || !fs.existsSync(legacyPath)) return false;
  try {
    const legacy = JSON.parse(fs.readFileSync(legacyPath, 'utf-8')) as unknown;
    saveConfig(normalizeConfigInput(legacy).config);
    return true;
  } catch {
    return false;
  }
}
