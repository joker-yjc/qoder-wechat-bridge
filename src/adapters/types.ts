/**
 * Agent 适配器共享类型：桥接核心与具体 agent 运行时的边界
 * 新增 agent 或桌面发行版时只新增适配器/Profile，不改服务编排与命令层
 * @module adapters/types
 */
import type { QoderErrorClass } from '../bridge/error-class.js';
import type { QoderErrorKind } from '../bridge/failure.js';

/** 适配器能力位：命令层据此决定可用性与文案 */
export interface AgentCapabilities {
  /** 模型选择粒度：invocation=启动参数级（CLI），message=按消息，none=不支持 */
  modelSwitch: 'invocation' | 'message' | 'none';
  /** 是否支持远端会话列表/绑定（/bind、/unbind、/sessions 远端） */
  sessionBinding: boolean;
  /** 是否支持中断当前任务（/stop） */
  interrupt: boolean;
  /** 是否支持附件投递 */
  attachments: boolean;
  /** 是否支持指定工作目录 */
  workingDirectory: boolean;
}

/** 远端会话摘要（桌面任务列表） */
export interface RemoteSessionInfo {
  sessionId: string;
  title: string;
  /** 最近更新时间（毫秒时间戳；未知为 0） */
  updatedAt: number;
  /** 会话摘要中的模型（可能未知） */
  model?: string;
}

/** 适配器连接/授权状态（供 /status 与诊断） */
export interface AgentStatus {
  state: 'ready' | 'offline' | 'unauthorized' | 'not-configured';
  /** 错误码或补充说明 */
  detail?: string;
  /** 桌面 Profile id（仅桌面适配器） */
  profile?: string;
  /** 桌面端 endpoint（仅桌面适配器） */
  endpointId?: string;
}

/** 一次任务投递的输入（agent 中立；各适配器自行补齐自己的配置默认值） */
export interface AgentRunInput {
  prompt: string;
  /** 已有会话 id，传入则续接 */
  sessionId?: string;
  /** 新建会话时的显示名（CLI -n；桌面模式忽略） */
  name?: string;
  /** 用户选择的模型（空/缺省时由适配器应用各自默认） */
  model?: string;
  /** 任务 id（幂等键与诊断关联） */
  taskId: string;
  /** 随任务附带的本地文件路径 */
  attachments?: string[];
  /** 追加到 system prompt 的人设文本（仅支持的适配器使用） */
  appendSystemPrompt?: string;
  /** 用户错误提示最大字符数 */
  errorMaxChars?: number;
  /** 任务启动后回调一个取消函数，用于 /stop */
  onStart?: (cancel: () => void) => void;
}

/** 一次任务投递的结果 */
export interface AgentRunResult {
  ok: boolean;
  text: string;
  sessionId?: string;
  /** 实际使用的模型（如可得） */
  modelUsed?: string;
  errorKind?: QoderErrorKind;
  /** 业务语义类别；失败时必有值 */
  errorClass?: QoderErrorClass;
  /** 归一化后的 error_code，用于日志、诊断与 status */
  errorCode?: string;
  /** 内部信号原文，仅供续接降级匹配，永不直达用户 */
  errorDetail?: string;
  /** 短错误提示，不超过 errorMaxChars */
  error?: string;
  exitCode?: number | null;
  diagnosticPath?: string;
  durationMs: number;
  /** 桌面会话的 authority endpoint（仅桌面适配器；诊断用） */
  authorityEndpointId?: string;
}

/** Agent 适配器 */
export interface AgentAdapter {
  /** 适配器 id：qoder-cli / qoder-desktop / 未来的其他 agent */
  readonly id: string;
  readonly capabilities: AgentCapabilities;
  /** 执行一次任务 */
  run(input: AgentRunInput): Promise<AgentRunResult>;
  /** 远端会话列表（需要 sessionBinding 能力） */
  listRemoteSessions?(): Promise<RemoteSessionInfo[]>;
  /** 连接/授权状态（供 /status） */
  getStatus?(): AgentStatus;
}
