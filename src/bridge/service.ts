/**
 * 桥接服务编排：收消息 → 授权 → 串行队列 → Qoder → 分片回传
 * @module bridge/service
 */
import {
  activeSession,
  applyConfigOverrides,
  clearRunInfo,
  ensureDirs,
  loadConfig,
  loadState,
  LEGACY_FLAT_KEY_MAP,
  readRunInfo,
  runInfoPath,
  saveConfig,
  saveState,
  stateDir,
  writeRunInfo,
  type Config,
  type ConfigOverrides,
  type OutboxItem,
  type OutboxItemKind,
  type State,
} from '../config.js';
import os from 'node:os';
import { log } from '../log.js';
import { listModels } from '../models.js';
import { dispatchCommand, findHandler, isUnknownCommand, type CommandContext } from '../commands.js';
import type { PendingDelete } from './commands/types.js';
import { listSessions, renameSession, deleteSession, type SessionEntry } from './sessions.js';
import { backendProfile, resolveConfigDir } from './backend.js';
import { createQoderCliAdapter } from '../adapters/qoder-cli.js';
import { resolveAdapter } from '../adapters/registry.js';
import type { AgentAdapter } from '../adapters/types.js';
import type { login } from '../weixin/login.js';
import {
  extractText,
  getTypingTicket,
  getUpdates,
  notifyClient,
  sendText,
  sendTyping,
  SESSION_EXPIRED_ERRCODE,
} from '../weixin/client.js';
import { classifySendError } from '../weixin/errors.js';
import { MessageItemType, MessageType, TypingStatus, type MessageItem, type WeixinMessage } from '../weixin/types.js';
import { downloadItemMedia, pruneInbox, type SavedMedia } from '../weixin/media.js';
import { runQoder } from './qoder.js';
import { flushOutbox, pruneOutbox, pushOutbox, type DeliveryOutcome, type OutboxPolicy } from './outbox.js';
import { OutboundSession } from './outbound.js';
import { buildAckText, buildUserErrorReply } from './failure.js';
import { ErrorDedupStore } from './error-dedup.js';
import { redactSensitive, pruneDiagnostics } from '../diagnostics.js';
import { detectNodeChange, nodeFingerprint, runPreflight, type PreflightResult } from './preflight.js';
import { acquireInstanceLock, AlreadyRunningError, type LockHandle, type LockRecord } from './instance-lock.js';
import { isAlive, isBridgeProcess, launchdLabel } from './lifecycle.js';
import { takePending } from '../notify.js';
import { loadPersona } from '../persona.js';

/** 实例锁等待窗口，覆盖 launchd 重启重叠 */
const LOCK_WAIT_MS = 5_000;

/** 退出前等待队列排空的上限，必须小于取锁窗口，避免后继实例等不到 */
const DRAIN_TIMEOUT_MS = 3_000;

/** 桥接服务句柄 */
export interface BridgeHandle {
  /**
   * 停止服务；返回时已停止接收并排空在途任务
   * 排空超时时实例锁先保留，待任务落定后补释放；同进程内立即重启会被防重入拒绝
   */
  stop: () => Promise<void>;
  /** 当前生效配置 */
  config: Config;
}

/** 可注入依赖，便于单测 */
export interface ServiceDeps {
  sendText?: typeof sendText;
  runQoder?: typeof runQoder;
  /** 适配器注入；缺省按配置解析（cli 直接可用，desktop 需 runService 预解析后注入） */
  adapter?: AgentAdapter;
  takePending?: typeof takePending;
  loadPersona?: typeof loadPersona;
  listModels?: typeof listModels;
  listSessions?: typeof listSessions;
  renameSession?: typeof renameSession;
  deleteSession?: typeof deleteSession;
  getTypingTicket?: typeof getTypingTicket;
  sendTyping?: typeof sendTyping;
  downloadItemMedia?: typeof downloadItemMedia;
  runPreflight?: typeof runPreflight;
  pruneDiagnostics?: typeof pruneDiagnostics;
  pruneInbox?: typeof pruneInbox;
  login?: typeof login;
  notifyClient?: typeof notifyClient;
  getUpdates?: typeof getUpdates;
  writeRunInfo?: typeof writeRunInfo;
  clearRunInfo?: typeof clearRunInfo;
  readRunInfo?: typeof readRunInfo;
  isAlive?: typeof isAlive;
  isBridgeProcess?: typeof isBridgeProcess;
  /** 是否处于用户主动停止流程；默认恒为 false，runService 注入停止状态 */
  isStopping?: () => boolean;
  /** 是否允许落盘；默认恒为 true，runService 在释放锁后置 false */
  canPersist?: () => boolean;
  /** 排空在途任务的等待上限，默认 3s；单测可缩短 */
  drainTimeoutMs?: number;
  nodeFingerprint?: typeof nodeFingerprint;
  now?: () => number;
  onSessionExpired?: () => void;
}

/** 桥接运行时 */
export interface BridgeRuntime {
  handleInbound: (msg: WeixinMessage) => Promise<void>;
  processTask: (
    userId: string,
    text: string,
    contextToken: string,
    attachments?: string[],
    taskId?: string,
  ) => Promise<void>;
  cancelAllTasks: () => void;
  waitForIdle: () => Promise<void>;
  prune: () => void;
  getConfig: () => Config;
  getState: () => State;
}

/**
 * 描述一个媒体项，用于失败提示
 * @param item - 消息项
 * @returns 描述文本
 */
function describeItem(item: MessageItem): string {
  if (item.type === MessageItemType.IMAGE) return '图片';
  if (item.type === MessageItemType.VIDEO) return '视频';
  if (item.type === MessageItemType.VOICE) return '语音';
  if (item.type === MessageItemType.FILE) return `文件「${item.file_item?.file_name ?? '未命名'}」`;
  return '附件';
}

/**
 * 把文本与附件说明拼成给 Qoder 的任务描述
 * @param text - 用户文本
 * @param media - 已下载附件
 * @param failures - 下载失败的附件
 * @returns 最终 prompt
 */
function buildPrompt(text: string, media: SavedMedia[], failures: string[]): string {
  const notes: string[] = [];
  if (media.length > 0) {
    const list = media.map((m) => `- ${m.name}（${m.kind}，${Math.round(m.bytes / 1024)}KB）`).join('\n');
    notes.push(`用户发来 ${media.length} 个附件，已作为附件提供：\n${list}`);
  }
  if (failures.length > 0) {
    notes.push(`部分附件无法读取：${failures.join('；')}`);
  }
  return [text, ...notes].filter(Boolean).join('\n\n').trim();
}

/**
 * 构造一个 outbox 消息
 * @param input - 消息字段
 * @returns outbox 消息
 */
function makeOutboxItem(input: {
  id: string;
  toUserId: string;
  text: string;
  kind: OutboxItemKind;
  createdAt: number;
  failures?: number;
}): OutboxItem {
  return {
    ...input,
    bytes: Buffer.byteLength(input.text, 'utf8'),
    failures: input.failures ?? 0,
    transientFailures: 0,
  };
}

/**
 * 生成任务 id
 * @param now - 当前时间
 * @returns 任务 id
 */
function makeTaskId(now: number): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 把发送异常转换为补发队列结果
 * @param err - 原始异常
 * @returns 补发队列结果
 */
function toDeliveryOutcome(err: unknown): DeliveryOutcome {
  const failure = classifySendError(err);
  switch (failure.kind) {
    case 'quota':
      return { kind: 'quota' };
    case 'session_expired':
      return { kind: 'session_expired' };
    case 'transient':
      return { kind: 'transient', reason: failure.message };
    case 'permanent':
      return { kind: 'permanent', reason: failure.message };
    default:
      return { kind: 'unknown', reason: failure.message };
  }
}

/**
 * 创建桥接运行时
 * @param initialConfig - 初始配置
 * @param state - 运行状态
 * @param deps - 可注入依赖
 * @returns 运行时
 */
export function createBridgeRuntime(initialConfig: Config, state: State, deps: ServiceDeps = {}): BridgeRuntime {
  let config = initialConfig;
  const sendTextFn = deps.sendText ?? sendText;
  const adapter: AgentAdapter = deps.adapter ?? createQoderCliAdapter(initialConfig, deps.runQoder);
  const takePendingFn = deps.takePending ?? takePending;
  const loadPersonaFn = deps.loadPersona ?? loadPersona;
  const listModelsFn = deps.listModels ?? listModels;
  const listSessionsFn = deps.listSessions ?? listSessions;
  const renameSessionFn = deps.renameSession ?? renameSession;
  const deleteSessionFn = deps.deleteSession ?? deleteSession;
  const getTypingTicketFn = deps.getTypingTicket ?? getTypingTicket;
  const sendTypingFn = deps.sendTyping ?? sendTyping;
  const downloadMediaFn = deps.downloadItemMedia ?? downloadItemMedia;
  const nodeFingerprintFn = deps.nodeFingerprint ?? nodeFingerprint;
  const now = deps.now ?? ((): number => Date.now());
  /** 错误提示去重：内存态，重启即重置（最坏是多发一条完整提示，失败方向安全） */
  const errorDedup = new ErrorDedupStore({ windowMs: config.errorDedupWindowMs, now });
  let nodeSnapshot = nodeFingerprintFn();
  /** 每个微信用户一条串行队列，避免同一会话并发 */
  const queues = new Map<string, Promise<void>>();
  /** 每个用户当前正在执行的任务句柄，用于 /stop 强制停止 */
  const runningTasks = new Map<string, { cancel: () => void; cancelled: boolean }>();
  /** 每用户最近一次 /sessions 清单缓存，供 /switch <序号> 解析（内存态，重启失效） */
  const sessionCatalogs = new Map<string, SessionEntry[]>();
  /** 每用户 /new 记录的待用显示名，创建会话时经 -n 消费（内存态，重启失效） */
  const pendingNames = new Map<string, string>();
  /** 每用户 /delete 第一步留下的待确认删除（内存态，60s 过期） */
  const pendingDeletes = new Map<string, PendingDelete>();

  /**
   * 当前队列策略
   * @returns 队列策略
   */
  const outboxPolicy = (): OutboxPolicy => ({
    maxItems: config.outboxMaxItems,
    ttlMs: config.outboxTtlMs,
    poisonMaxAttempts: config.poisonMaxAttempts,
    transientMaxAttempts: config.transientMaxAttempts,
    quarantineMaxItems: config.quarantineMaxItems,
    quarantineTtlMs: config.quarantineTtlMs,
    now,
    redact: redactSensitive,
  });

  /** 是否处于用户主动停止流程；为 true 时不再入队新任务（会话过期不算停止） */
  const isStoppingFn = deps.isStopping ?? ((): boolean => false);
  /** 是否允许落盘；实例锁释放后必须为 false，保证「释放后不再写 state.json」 */
  const canPersistFn = deps.canPersist ?? ((): boolean => true);

  /** 持久化状态 */
  const persistState = (): void => {
    if (!canPersistFn()) return;
    try {
      saveState(state);
    } catch (err) {
      log.error('保存状态失败', { error: String(err) });
    }
  };

  /**
   * 判断发送者是否被授权
   * @param userId - 发送者 ilink user id
   * @returns 是否允许驱动 Qoder
   */
  const isAllowed = (userId: string): boolean =>
    (config.ownerUserId !== '' && userId === config.ownerUserId) || config.allowFrom.includes(userId);

  /**
   * 把任务挂到该用户的串行队列
   * @param userId - 微信用户
   * @param task - 要执行的任务
   */
  const enqueue = (userId: string, task: () => Promise<void>): void => {
    const prev = queues.get(userId) ?? Promise.resolve();
    const next = prev
      .then(task)
      .catch((err) => log.error('任务执行异常', { userId, error: String(err) }))
      .finally(() => {
        if (queues.get(userId) === next) queues.delete(userId);
      });
    queues.set(userId, next);
  };

  /**
   * 直接发送一条控制类消息（不进入 outbox）
   * @param userId - 目标用户
   * @param contextToken - 上下文令牌
   * @param text - 正文
   * @returns 是否发送成功
   */
  const sendControl = async (userId: string, contextToken: string, text: string): Promise<boolean> => {
    try {
      await sendTextFn({ baseUrl: config.baseUrl, token: config.token, toUserId: userId, text, contextToken });
      return true;
    } catch (err) {
      const failure = classifySendError(err);
      log.warn('控制消息发送失败', {
        category: failure.kind,
        toUserId: userId,
        chars: text.length,
        reason: failure.message.slice(0, 120),
      });
      if (failure.kind === 'session_expired') deps.onSessionExpired?.();
      return false;
    }
  };

  /**
   * 补发 CLI 侧暂存的主动提醒
   * @param userId - 当前入站用户
   */
  const ingestPending = (userId: string): void => {
    const pending = takePendingFn();
    if (pending.length === 0) return;
    log.info('补发主动提醒', { count: pending.length, userId });
    for (const item of pending) {
      const outboxItem = makeOutboxItem({
        id: item.id,
        toUserId: item.toUserId,
        text: item.text,
        kind: 'notice',
        createdAt: item.createdAt,
      });
      const { dropped } = pushOutbox(state, outboxItem, outboxPolicy());
      if (dropped.length > 0) {
        log.warn('outbox 超限，已丢弃最旧消息', {
          count: dropped.length,
          ids: dropped.map((message) => message.id),
        });
      }
    }
    state.outbox.sort((left, right) => left.createdAt - right.createdAt);
    persistState();
  };

  /** 清理过期 / 超限消息 */
  const prune = (): void => {
    const result = pruneOutbox(state, outboxPolicy());
    if (result.expired.length > 0) {
      log.warn('outbox 消息已过期', {
        count: result.expired.length,
        ids: result.expired.map((item) => item.id),
      });
    }
    if (result.dropped.length > 0) {
      log.warn('outbox 超限，已丢弃最旧消息', {
        count: result.dropped.length,
        ids: result.dropped.map((item) => item.id),
      });
    }
    if (result.quarantineExpired.length > 0 || result.quarantineDropped.length > 0) {
      log.warn('隔离区已清理', {
        expired: result.quarantineExpired.length,
        dropped: result.quarantineDropped.length,
      });
    }
    if (
      result.expired.length > 0 ||
      result.dropped.length > 0 ||
      result.quarantineExpired.length > 0 ||
      result.quarantineDropped.length > 0
    ) {
      persistState();
    }
  };

  /**
   * 补发某个用户的 outbox
   * @param userId - 微信用户
   * @param contextToken - 本次入站的上下文令牌
   * @param budget - 本轮剩余额度
   * @returns 补发结果与剩余额度
   */
  const flushForUser = async (
    userId: string,
    contextToken: string,
    budget: number,
  ): Promise<{ budgetLeft: number; stopReason: string; sent: number }> => {
    const items = state.outbox
      .filter((item) => item.toUserId === userId)
      .sort((left, right) => left.createdAt - right.createdAt);
    if (items.length === 0) return { budgetLeft: budget, stopReason: 'done', sent: 0 };

    const result = await flushOutbox({
      items,
      budget,
      policy: outboxPolicy(),
      send: async (item) => {
        try {
          const response = await sendTextFn({
            baseUrl: config.baseUrl,
            token: config.token,
            toUserId: userId,
            text: item.text,
            contextToken,
          });
          log.info('出站消息', {
            category: 'sent',
            kind: item.kind,
            taskId: item.taskId ?? '',
            messageId: response.message_id ?? '',
            chars: item.text.length,
            bytes: item.bytes,
            attempts: item.failures + item.transientFailures,
          });
          return { kind: 'sent', messageId: response.message_id };
        } catch (err) {
          return toDeliveryOutcome(err);
        }
      },
    });

    const remainingIds = new Set(result.remaining.map((item) => item.id));
    state.outbox = state.outbox.filter((item) => item.toUserId !== userId || remainingIds.has(item.id));

    if (result.quarantined.length > 0) {
      state.quarantine.push(...result.quarantined);
      const maxQuarantine = Math.max(0, config.quarantineMaxItems);
      if (state.quarantine.length > maxQuarantine) {
        state.quarantine.splice(0, state.quarantine.length - maxQuarantine);
      }
      for (const item of result.quarantined) {
        log.warn('消息已隔离', {
          messageId: item.id,
          taskId: item.taskId ?? '',
          reason: item.reason,
          failures: item.failures,
          preview: item.preview,
        });
      }
    }

    if (result.stopReason === 'quota') {
      state.quota.streak += 1;
      state.quota.lastAt = now();
      log.warn('下行额度耗尽', {
        streak: state.quota.streak,
        remaining: result.remaining.length,
      });
    } else if (result.sent > 0) {
      state.quota.streak = 0;
    }

    if (result.stopReason === 'session_expired') {
      log.error('微信会话过期（-14），停止循环，请重新执行 login');
      deps.onSessionExpired?.();
    }

    persistState();
    return { budgetLeft: result.budgetLeft, stopReason: result.stopReason, sent: result.sent };
  };

  /**
   * 处理一条任务：补发欠账 → 调 Qoder → 回传
   * @param userId - 微信用户
   * @param text - 任务文本
   * @param contextToken - 本次入站的上下文令牌
   * @param attachments - 附件路径
   * @param taskId - 可选任务 id
   */
  const processTask = async (
    userId: string,
    text: string,
    contextToken: string,
    attachments: string[] = [],
    taskId?: string,
  ): Promise<void> => {
    // 停止后队列里尚未启动的任务不再起跑：cancelAllTasks 只覆盖已启动的任务
    if (isStoppingFn()) {
      log.info('服务已停止，跳过排队任务', { userId });
      return;
    }
    const id = taskId ?? makeTaskId(now());
    const session = new OutboundSession({
      state,
      toUserId: userId,
      policy: outboxPolicy(),
      maxChars: config.maxReplyChars,
      budget: config.maxRepliesPerTurn,
      send: async (body) => {
        const response = await sendTextFn({
          baseUrl: config.baseUrl,
          token: config.token,
          toUserId: userId,
          text: body,
          contextToken,
        });
        return { messageId: response.message_id };
      },
      now,
    });
    const typing = new TypingKeeper(userId, contextToken);
    await typing.start();
    try {
      ingestPending(userId);
      prune();

      const flushed = await flushForUser(userId, contextToken, session.budget);
      session.budget = flushed.budgetLeft;
      if (flushed.stopReason === 'quota') session.quotaExhausted = true;
      if (flushed.stopReason === 'session_expired') session.sessionExpired = true;

      // 内置命令：统一注册表分发（处理器见 bridge/commands/）
      const command = text.trim();
      const commandCtx: CommandContext = {
        userId,
        contextToken,
        state,
        config,
        adapter,
        reply: async (replyText) => {
          await session.sendSingle(replyText, { kind: 'notice', queueOnFailure: true });
        },
        workdir,
        persistState,
        catalogs: sessionCatalogs,
        pendingNames,
        pendingDeletes,
        isTaskRunning: (id) => runningTasks.has(id),
        deps: { listSessions: listSessionsFn, renameSession: renameSessionFn, deleteSession: deleteSessionFn, listModels: listModelsFn },
        log,
      };
      try {
        if (await dispatchCommand(commandCtx, command)) return;
      } catch (err) {
        // 处理器内部 catch 负责命令级语义；此处兜底未捕获异常，保证用户收到可读回复（需求 6.3）
        log.warn('命令处理异常', { userId, command, error: String(err) });
        await session.sendSingle('命令执行出错，请稍后重试。', { kind: 'notice', queueOnFailure: true });
        return;
      }

      // 未知命令给出提示，避免拼错后静默落到 Qoder
      if (isUnknownCommand(command)) {
        await session.sendSingle(`未知命令：${command}\n发送 /help 查看可用命令。`, {
          kind: 'notice',
          queueOnFailure: true,
        });
        return;
      }

      // 调 Qoder（经适配器；桌面模式优先使用 /bind 绑定的会话）
      const binding = state.bindings[userId];
      const boundSessionId = adapter.capabilities.sessionBinding && binding ? binding.sessionId : undefined;
      const rawRecord = state.sessions[userId];
      const record = activeSession(state, userId, adapter.id, config.cli.bin);
      if (rawRecord && !record && adapter.id === 'qoder-cli') {
        log.info('后端已切换，旧会话指针不可续接，将新建会话', {
          userId,
          taskId: id,
          oldBin: rawRecord.bin ?? config.cli.bin,
          newBin: config.cli.bin,
        });
      }
      const modelForTask = state.models[userId] ?? '';
      const persona = adapter.id === 'qoder-cli' ? loadPersonaFn(config.cli.personaFile) : '';
      const nextSnapshot = nodeFingerprintFn();
      const nodeChange = detectNodeChange(nodeSnapshot, nextSnapshot);
      if (nodeChange) {
        log.warn('Node 二进制已变化', {
          reason: nodeChange,
          path: nextSnapshot.path,
          ino: nextSnapshot.ino,
          version: nextSnapshot.version,
        });
        nodeSnapshot = nextSnapshot;
      }

      let taskHandle: { cancel: () => void; cancelled: boolean } | undefined;
      log.info('开始执行 Qoder 任务', {
        userId,
        taskId: id,
        adapter: adapter.id,
        sessionId: boundSessionId ?? record?.sessionId ?? '(new)',
        cwd: workdir(),
        model: modelForTask || '(default)',
        personaChars: persona.length,
      });

      const makeRunInput = (sessionId: string | undefined): Parameters<AgentAdapter['run']>[0] => ({
        prompt: text,
        sessionId,
        name: !sessionId ? pendingNames.get(userId) : undefined,
        model: modelForTask || undefined,
        taskId: id,
        attachments,
        appendSystemPrompt: persona || undefined,
        errorMaxChars: config.userErrorMaxChars,
        onStart: (cancel) => {
          taskHandle = { cancel, cancelled: false };
          runningTasks.set(userId, taskHandle);
        },
      });

      let result = await adapter.run(makeRunInput(boundSessionId ?? record?.sessionId));

      // 用户通过 /stop 主动终止
      if (taskHandle?.cancelled) {
        log.info('任务已被用户停止', { userId, taskId: id });
        runningTasks.delete(userId);
        await session.sendSingle('任务已停止。', { kind: 'notice', queueOnFailure: false });
        return;
      }

      // 会话不可续接时降级为新会话重试一次；匹配内部原文而非用户文案，避免中文模板让该路径静默失效
      if (!result.ok && (boundSessionId || record?.sessionId) && /session|resume|not found/i.test(result.errorDetail ?? '')) {
        log.warn('续接会话失败，改为新建会话重试', {
          errorDetail: redactSensitive(result.errorDetail ?? '').slice(0, 160),
          errorClass: result.errorClass ?? '',
          errorCode: result.errorCode ?? '',
          taskId: id,
          adapter: adapter.id,
        });
        if (boundSessionId) {
          delete state.bindings[userId];
          persistState();
          log.info('绑定任务不可用，已清除绑定', { userId, sessionId: boundSessionId });
          await session.sendSingle('原绑定的桌面任务已不可用，已解除绑定并改为新会话重试。', {
            kind: 'notice',
            queueOnFailure: true,
          });
        }
        result = await adapter.run(makeRunInput(undefined));
      }

      if (result.sessionId) {
        state.sessions[userId] = {
          sessionId: result.sessionId,
          updatedAt: Date.now(),
          turns: (record?.turns ?? 0) + 1,
          adapter: adapter.id,
          ...(adapter.id === 'qoder-cli' ? { bin: config.cli.bin } : {}),
          ...(result.authorityEndpointId ? { authorityEndpointId: result.authorityEndpointId } : {}),
        };
        persistState();
        // 创建成功后消费待用名，避免后续续接误带 -n
        pendingNames.delete(userId);
      }

      if (!result.ok) {
        state.lastFailure = {
          kind: result.errorKind ?? 'exit',
          errorClass: result.errorClass ?? 'unknown',
          errorCode: result.errorCode,
          exitCode: result.exitCode ?? null,
          at: now(),
          taskId: id,
        };
        persistState();
      }

      log.info('任务结束', {
        userId,
        taskId: id,
        ok: result.ok,
        errorKind: result.errorKind ?? '',
        errorClass: result.errorClass ?? '',
        errorCode: result.errorCode ?? '',
        exitCode: result.exitCode ?? null,
        durationMs: result.durationMs,
        sessionId: result.sessionId ?? record?.sessionId ?? '',
        replyChars: result.ok ? result.text.length : 0,
        model: result.modelUsed ?? modelForTask ?? '(default)',
        diagnosticPath: result.diagnosticPath ?? '',
      });

      if (!result.ok && result.errorClass === 'unknown' && (result.errorCode || result.errorDetail)) {
        log.warn('未识别的 qodercli 语义错误', {
          errorCode: result.errorCode ?? '',
          errorSummary: redactSensitive(result.errorDetail ?? '').slice(0, 160),
          taskId: id,
        });
      }

      if (result.ok) {
        const replyText = result.text.trim() || '任务执行完成，但没有文本输出。';
        await session.sendChunked(replyText, { kind: 'reply', taskId: id });
      } else {
        const errorClass = result.errorClass ?? 'unknown';
        // unknown 覆盖 timeout / spawn / empty / parse 与未收录错误码：各自的提示带不同的失败种类与退出码，
        // 归到一个桶会互相抑制并丢掉关键信息（实测第二次超时只剩「未归类同 HH:MM 那条」），故不参与去重
        const deduped = errorClass !== 'unknown';
        const decision = deduped
          ? errorDedup.plan(userId, errorClass)
          : { full: true, firstAt: now(), suppressed: 0 };
        const reply = decision.full
          ? (result.error ??
            buildUserErrorReply({
              kind: result.errorKind ?? 'exit',
              errorClass,
              exitCode: result.exitCode,
              detail: undefined,
              maxChars: config.userErrorMaxChars,
            }))
          : buildAckText({ errorClass, firstAt: decision.firstAt, suppressed: decision.suppressed });
        // 错误提示与 ack 一律不入补发队列：发送失败只写日志，避免重新堵塞队列
        const outcome = await session.sendSingle(reply, { kind: 'error', queueOnFailure: false, taskId: id });
        if (outcome === 'sent') {
          if (deduped) errorDedup.commit(userId, errorClass, decision.full);
        } else {
          log.warn('错误提示未送达，不推进去重窗口', {
            userId,
            taskId: id,
            errorClass,
            outcome,
            suppressed: decision.suppressed,
          });
        }
        if (!decision.full) {
          log.info('错误提示被去重窗口抑制', {
            category: 'suppressed',
            userId,
            taskId: id,
            errorClass,
            suppressed: decision.suppressed,
            firstAt: decision.firstAt,
          });
        }
      }
    } finally {
      runningTasks.delete(userId);
      persistState();
      await typing.stop();
    }
  };

  /** typing 保活：每 5s 续一次，结束发送取消 */
  class TypingKeeper {
    private timer?: NodeJS.Timeout;
    private ticket = '';

    constructor(
      private readonly userId: string,
      private readonly contextToken: string,
    ) {}

    /** 开始保活 */
    async start(): Promise<void> {
      this.ticket = await getTypingTicketFn({
        baseUrl: config.baseUrl,
        token: config.token,
        userId: this.userId,
        contextToken: this.contextToken,
      });
      if (!this.ticket) return;
      const beat = (): void => {
        void sendTypingFn({
          baseUrl: config.baseUrl,
          token: config.token,
          userId: this.userId,
          typingTicket: this.ticket,
          status: TypingStatus.TYPING,
        });
      };
      beat();
      this.timer = setInterval(beat, config.typingKeepAliveMs);
      this.timer.unref?.();
    }

    /** 结束保活并取消提示 */
    async stop(): Promise<void> {
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
      if (!this.ticket) return;
      await sendTypingFn({
        baseUrl: config.baseUrl,
        token: config.token,
        userId: this.userId,
        typingTicket: this.ticket,
        status: TypingStatus.CANCEL,
      });
    }
  }

  /**
   * 当前生效的工作目录：未配置时在主目录下运行全局会话（CLI 专用语义）
   * @returns 绝对路径
   */
  const workdir = (): string => config.cli.cwd.trim() || os.homedir();

  /**
   * 处理一条入站消息
   * @param msg - 微信消息
   */
  const handleInbound = async (msg: WeixinMessage): Promise<void> => {
    if (msg.message_type !== MessageType.USER) return;
    const from = msg.from_user_id;
    if (!from) return;
    const msgId = msg.message_id ?? `${from}:${msg.create_time_ms ?? Date.now()}`;
    if (state.seenMessageIds.includes(msgId)) return;
    state.seenMessageIds.push(msgId);
    if (state.seenMessageIds.length > 500) state.seenMessageIds.splice(0, state.seenMessageIds.length - 500);
    persistState();

    // 诊断：只记录字段是否存在，不落音频内容
    log.debug('入站消息项', {
      messageId: msgId,
      items: (msg.item_list ?? []).map((item) => ({
        type: item.type,
        text: Boolean(item.text_item?.text),
        voiceText: Boolean(item.voice_item?.text),
        voicePlaytime: item.voice_item?.playtime ?? null,
        hasMedia: Boolean(
          item.image_item?.media || item.voice_item?.media || item.file_item?.media || item.video_item?.media,
        ),
        hasAesKey: Boolean(
          item.image_item?.media?.aes_key ||
            item.voice_item?.media?.aes_key ||
            item.file_item?.media?.aes_key ||
            item.video_item?.media?.aes_key,
        ),
        fileName: item.file_item?.file_name ?? null,
        voiceMeta: item.voice_item
          ? {
              encode_type: item.voice_item.encode_type ?? null,
              bits_per_sample: item.voice_item.bits_per_sample ?? null,
              sample_rate: item.voice_item.sample_rate ?? null,
              playtime: item.voice_item.playtime ?? null,
              textLen: item.voice_item.text?.length ?? 0,
            }
          : null,
      })),
    });

    const text = extractText(msg);

    // 先鉴权，再下载附件，避免未授权者消耗带宽和磁盘
    if (!isAllowed(from)) {
      if (config.allowFirstSender) {
        config = { ...config, ownerUserId: from };
        saveConfig({ ...config });
        log.warn('allowFirstSender 生效，已把首个发送者设为授权账号', { from });
      } else {
        log.warn('未授权的发送者，已忽略', { from, preview: text.slice(0, 40) || '[附件]' });
        return;
      }
    }

    // 停止中不再下载附件、不写入游标、不入队新任务
    if (isStoppingFn()) {
      log.info('服务已停止，丢弃入站消息', { from, preview: text.slice(0, 40) || '[附件]' });
      return;
    }

    const contextToken = msg.context_token ?? '';
    if (contextToken) {
      state.contextTokens[from] = contextToken;
      persistState();
    }

    // 语音没有转写时给用户明确反馈，不启动 Qoder 任务
    const voiceWithoutText = (msg.item_list ?? []).some(
      (item) => item.type === MessageItemType.VOICE && !item.voice_item?.text,
    );

    // /stop 必须在入队前处理，否则会排在正在运行的任务后面
    const commandText = text.trim().toLowerCase();
    if (commandText === '/stop' || commandText === '/cancel') {
      const stopToken = msg.context_token ?? '';
      if (stopToken) {
        state.contextTokens[from] = stopToken;
        persistState();
      }
      const handle = runningTasks.get(from);
      if (handle) {
        handle.cancelled = true;
        handle.cancel();
        log.info('收到停止指令，正在终止任务', { from });
      } else if (stopToken) {
        await sendControl(from, stopToken, '当前没有正在执行的任务。');
      }
      return;
    }

    // 变更类会话命令在任务运行中拒绝；守卫由处理器 requiresIdle 元数据驱动，新增命令零改 intake
    const sessionHandler = findHandler(commandText);
    if (sessionHandler?.requiresIdle && runningTasks.has(from)) {
      if (contextToken) {
        await sendControl(from, contextToken, '任务执行中，请先 /stop 再管理会话。');
      }
      return;
    }

    // 下载图片/文件/视频，落盘后通过 --attachment 交给 Qoder
    const media: SavedMedia[] = [];
    const failures: string[] = [];
    let mediaIndex = 0;
    for (const item of msg.item_list ?? []) {
      const isMedia =
        item.type === MessageItemType.IMAGE ||
        item.type === MessageItemType.FILE ||
        item.type === MessageItemType.VIDEO ||
        // 无转写的语音也下载，便于诊断/未来接 ASR；有转写的不下载
        (item.type === MessageItemType.VOICE && !item.voice_item?.text);
      if (!isMedia) continue;
      mediaIndex += 1;
      try {
        const saved = await downloadMediaFn(item, msgId, mediaIndex, config.inboxDir);
        if (saved) media.push(saved);
        else failures.push(describeItem(item));
      } catch (err) {
        log.warn('附件下载失败', { messageId: msgId, error: String(err) });
        failures.push(`${describeItem(item)}（${String(err).slice(0, 80)}）`);
      }
    }

    // 语音文件只做诊断，不作为附件交给 Qoder
    const attachments = media.filter((m) => m.kind !== 'voice').map((m) => m.path);
    const voiceFiles = media.filter((m) => m.kind === 'voice');
    if (voiceFiles.length > 0) {
      log.info('已保存未转写语音，供诊断', { count: voiceFiles.length, path: voiceFiles[0]?.path });
    }

    // 语音没有转写且没有其它内容：直接反馈，不启动任务
    if (voiceWithoutText && !text && attachments.length === 0) {
      log.info('语音无转写，已直接反馈', { from });
      if (contextToken) {
        await sendControl(from, contextToken, '这条语音没有转写，我没法听到内容。请重发一次，或改用文字/图片。');
      }
      return;
    }
    if (voiceWithoutText) failures.push('语音（无转写）');

    const prompt = buildPrompt(
      text,
      media.filter((m) => m.kind !== 'voice'),
      failures,
    );
    if (!prompt) {
      log.info('消息无可用内容，跳过', { from });
      return;
    }
    if (isStoppingFn()) {
      log.info('服务已停止，丢弃待入队任务', { from });
      return;
    }
    log.info('收到授权消息', {
      from,
      chars: text.length,
      attachments: media.length,
      preview: text.slice(0, 60),
    });
    enqueue(from, () => processTask(from, prompt, contextToken, attachments));
  };

  /**
   * 取消所有进行中的 Qoder 任务
   */
  const cancelAllTasks = (): void => {
    for (const task of runningTasks.values()) {
      task.cancelled = true;
      task.cancel();
    }
  };

  /**
   * 等待当前排队的任务全部结束
   * @returns 全部任务结束
   */
  const waitForIdle = async (): Promise<void> => {
    while (queues.size > 0) {
      await Promise.all([...queues.values()]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };

  return {
    handleInbound,
    processTask,
    cancelAllTasks,
    waitForIdle,
    prune,
    getConfig: () => config,
    getState: () => state,
  };
}

/**
 * 生成预检失败告警
 * @param result - 预检结果
 * @param qoderBin - 当前配置的后端 bin，告警提示用户检查该 CLI
 * @returns 单条短告警
 */
export function formatPreflightAlert(result: PreflightResult, qoderBin: string): string {
  const kinds = result.failures.map((failure) => failure.kind).join(', ') || 'unknown';
  return `本机 Qoder 环境异常：${kinds}。已记录日志，请检查 Node / ${qoderBin}。`.slice(0, 300);
}

/**
 * 启动常驻桥接服务
 * @param overrides - 覆盖配置文件中的字段（不落盘；兼容旧扁平键）
 * @param deps - 可注入依赖，便于单测
 * @returns 运行句柄
 */
export async function runService(
  overrides: ConfigOverrides = {},
  deps: ServiceDeps = {},
): Promise<BridgeHandle> {
  const pruneDiagnosticsFn = deps.pruneDiagnostics ?? pruneDiagnostics;
  const pruneInboxFn = deps.pruneInbox ?? pruneInbox;
  const loginFn =
    deps.login ??
    (async (...args: Parameters<typeof login>) => {
      // login 依赖 qrcode 等外部包：仅首次需要扫码时惰性加载
      const mod = await import('../weixin/login.js');
      return mod.login(...args);
    });
  const notifyClientFn = deps.notifyClient ?? notifyClient;
  const getUpdatesFn = deps.getUpdates ?? getUpdates;
  const writeRunInfoFn = deps.writeRunInfo ?? writeRunInfo;
  const clearRunInfoFn = deps.clearRunInfo ?? clearRunInfo;
  const readRunInfoFn = deps.readRunInfo ?? readRunInfo;
  const runPreflightFn = deps.runPreflight ?? runPreflight;
  const sendTextFn = deps.sendText ?? sendText;

  ensureDirs();
  const rawOverrides = overrides;
  let config: Config = applyConfigOverrides(loadConfig(), rawOverrides);
  // 旧扁平覆盖的 deprecated 提示（仅标准输入为人工/脚本场景提示一次）
  if (
    rawOverrides &&
    typeof rawOverrides === 'object' &&
    Object.keys(rawOverrides).some((key) => key in LEGACY_FLAT_KEY_MAP)
  ) {
    log.warn('检测到旧版配置覆盖键，已自动兼容', { hint: '新结构见 config.cli / config.desktop' });
  }
  const state: State = loadState();
  try {
    pruneDiagnosticsFn(config.diagnosticRetentionDays);
  } catch (err) {
    log.warn('诊断清理失败', { error: String(err) });
  }
  try {
    pruneInboxFn(config.inboxDir);
  } catch {
    // 清理失败不影响启动
  }
  let running = true;
  /** 用于中断长轮询，保证 Ctrl+C 后立即退出 */
  const abortController = new AbortController();
  /** 已获取的实例锁；释放幂等 */
  const lockHandles: LockHandle[] = [];
  /** 锁是否已释放；释放后禁止再写 state.json */
  let lockReleased = false;
  const releaseLocks = (): void => {
    lockReleased = true;
    for (const lock of lockHandles.splice(0)) lock.release();
  };

  /** 用户主动停止流程；会话过期/循环异常不算 */
  let stopping = false;
  /** runtime 创建后才有排空能力，创建前 stop/信号无需等待 */
  let waitForIdleFn: (() => Promise<void>) | undefined;
  let drainPromise: Promise<boolean> | undefined;
  /** 真正的排空 promise；drain 超时后仍可用它在任务落定时补释放锁 */
  let idlePromise: Promise<void> | undefined;
  const drainTimeoutMs = deps.drainTimeoutMs ?? DRAIN_TIMEOUT_MS;

  /**
   * 排空消息队列
   * @returns true 表示队列已空；false 表示超时或读取失败，调用方不得释放锁
   * 多次调用共享同一个 promise，先到者未排空时后续调用不得提前释放锁
   */
  const drain = (): Promise<boolean> => {
    drainPromise ??= (async (): Promise<boolean> => {
      const waitForIdle = waitForIdleFn;
      if (!waitForIdle) return true;
      const timedOut = Symbol('timeout');
      const idle = waitForIdle();
      idlePromise = idle;
      try {
        const result = await Promise.race([
          idle.then(() => true),
          new Promise<typeof timedOut>((resolve) => {
            const timer = setTimeout(() => resolve(timedOut), drainTimeoutMs);
            timer.unref();
          }),
        ]);
        return result === true;
      } catch (err) {
        log.warn('等待任务结束失败', { error: String(err) });
        return false;
      }
    })();
    return drainPromise;
  };

  // 登录/预检阶段可能持续数十秒，主信号处理器此时尚未挂上，先挂早期处理器保证锁一定被释放
  const onEarlySignal = (): void => {
    log.info('启动期收到停止信号，释放实例锁后退出');
    releaseLocks();
    process.exit(130);
  };
  process.on('SIGINT', onEarlySignal);
  process.on('SIGTERM', onEarlySignal);

  /**
   * 查询 launchd 标签，失败不阻断
   * @param pid - 进程 id
   * @returns 标签或 null
   */
  const safeLaunchdLabel = (pid: number): string | null => {
    try {
      return launchdLabel(pid);
    } catch {
      return null;
    }
  };

  /**
   * 兼容升级窗口：旧版本实例只写 run.json、不写锁
   * 存活则拒绝启动，陈旧则清理后继续
   */
  const refuseLegacyInstance = (): void => {
    const info = readRunInfoFn();
    if (!info || info.pid === process.pid) return;
    const aliveFn = deps.isAlive ?? isAlive;
    const bridgeFn = deps.isBridgeProcess ?? isBridgeProcess;
    const runningLegacy = aliveFn(info.pid) && (process.platform === 'win32' || bridgeFn(info.pid));
    if (!runningLegacy) {
      log.warn('清理陈旧的运行记录', { pid: info.pid });
      clearRunInfoFn(info.pid);
      return;
    }
    const owner: LockRecord = {
      pid: info.pid,
      ppid: info.ppid,
      startedAt: info.startedAt,
      cwd: info.cwd,
      botId: '',
      stateDir: stateDir(),
      role: 'state',
    };
    log.error('拒绝启动：run.json 指向运行中的旧版本实例', {
      selfPid: process.pid,
      ownerPid: info.pid,
      basis: 'run.json',
      lockFile: runInfoPath(),
    });
    throw new AlreadyRunningError(owner, safeLaunchdLabel(info.pid), 0, runInfoPath());
  };

  let runtime!: BridgeRuntime;
  try {
    // 先占状态目录锁，尽早挡掉同目录重复启动；botId 未知时只做这一层
    lockHandles.push(await acquireInstanceLock({ stateDir: stateDir(), botId: '', mode: 'state' }));
    refuseLegacyInstance();

    if (!config.token) {
      log.warn('尚未登录微信，先执行扫码登录');
      const result = await loginFn();
      log.info(result.message);
      if (!result.connected) throw new Error('微信登录未完成');
      config = applyConfigOverrides(loadConfig(), rawOverrides);
    }

    if (config.botId) {
      // 扫码登录可能持续数十秒，bot 锁的等待窗口从登录结束后重新起算
      lockHandles.push(
        await acquireInstanceLock({
          stateDir: stateDir(),
          botId: config.botId,
          mode: 'bot',
          deadline: Date.now() + LOCK_WAIT_MS,
        }),
      );
    } else {
      log.warn('配置缺少 botId，跨状态目录互斥不可用', { stateDir: stateDir() });
    }

    const resolved = deps.adapter
      ? { adapter: deps.adapter, backend: deps.adapter.id === 'qoder-desktop' ? ('desktop' as const) : ('cli' as const) }
      : await resolveAdapter(config, { runQoder: deps.runQoder });
    const activeAdapter = resolved.adapter;
    if (resolved.backend === 'desktop') {
      const overrideRecord = (rawOverrides ?? {}) as Record<string, unknown>;
      const cliOverride = (overrideRecord.cli ?? {}) as Record<string, unknown>;
      const hasCliOnly =
        overrideRecord.permissionMode !== undefined ||
        overrideRecord.cwd !== undefined ||
        cliOverride.permissionMode !== undefined ||
        cliOverride.cwd !== undefined;
      if (hasCliOnly) {
        log.warn(
          '启动参数 --permission-mode / --cwd 仅作用于 CLI 后端；桌面模式请用 QWB_DESKTOP_PERMISSION_MODE 或配置文件 desktop.*',
        );
      }
    }

    runtime = createBridgeRuntime(config, state, {
      ...deps,
      adapter: activeAdapter,
      isStopping: () => stopping,
      canPersist: () => !lockReleased,
      onSessionExpired: () => {
        running = false;
        deps.onSessionExpired?.();
      },
    });
    runtime.prune();
    waitForIdleFn = runtime.waitForIdle;

    if (activeAdapter.id === 'qoder-cli') {
      const preflight = await runPreflightFn({
        qoderBin: config.cli.bin,
        versionTimeoutMs: config.cli.preflightTimeoutMs,
      });
      if (preflight.ok) {
        log.info('启动预检通过', {
          nodeVersion: preflight.node.version,
          nodePath: preflight.node.execPath,
          qoderPath: preflight.qodercli?.path ?? '',
          qoderVersion: preflight.qodercli?.version ?? '',
        });
      } else {
        log.error('启动预检失败', {
          failures: preflight.failures.map((failure) => failure.kind),
          details: preflight.failures.map((failure) => failure.detail).join('; ').slice(0, 300),
          qoderBin: config.cli.bin,
          nodeVersion: preflight.node.version,
          nodePath: preflight.node.execPath,
          qoderPath: preflight.qodercli?.path ?? '',
        });
        const owner = runtime.getConfig().ownerUserId;
        const token = owner ? runtime.getState().contextTokens[owner] ?? '' : '';
        if (token) {
          try {
            await sendTextFn({
              baseUrl: runtime.getConfig().baseUrl,
              token: runtime.getConfig().token,
              toUserId: owner,
              text: formatPreflightAlert(preflight, config.cli.bin),
              contextToken: token,
            });
          } catch (err) {
            log.warn('预检告警发送失败', { error: String(err) });
          }
        }
      }
    } else {
      log.info('桌面后端跳过 CLI 预检', {
        adapter: activeAdapter.id,
        status: activeAdapter.getStatus?.() ?? null,
      });
    }

    if (activeAdapter.id === 'qoder-cli') {
      log.info('桥接服务启动', {
        baseUrl: config.baseUrl,
        adapter: activeAdapter.id,
        cwd: config.cli.cwd,
        permissionMode: config.cli.permissionMode,
        ownerUserId: config.ownerUserId || '(未设置)',
        token: config.token ? '***' : '(empty)',
        qoderBin: config.cli.bin,
        backend: backendProfile(config.cli.bin).kind,
        memoryEnv: backendProfile(config.cli.bin).memoryEnv,
        configDir: resolveConfigDir(config.cli.bin),
      });
    } else {
      log.info('桥接服务启动', {
        baseUrl: config.baseUrl,
        adapter: activeAdapter.id,
        desktopProfile: config.desktop.profile,
        desktopPermissionMode: config.desktop.permissionMode,
        desktopSessionTitle: config.desktop.sessionTitle,
        ownerUserId: config.ownerUserId || '(未设置)',
        token: config.token ? '***' : '(empty)',
        status: activeAdapter.getStatus?.() ?? null,
      });
    }
    writeRunInfoFn();
  } catch (err) {
    process.off('SIGINT', onEarlySignal);
    process.off('SIGTERM', onEarlySignal);
    releaseLocks();
    throw err;
  }

  /** 主循环 */
  const runLoop = async (): Promise<void> => {
    await notifyClientFn({
      baseUrl: runtime.getConfig().baseUrl,
      token: runtime.getConfig().token,
      action: 'start',
    });
    let pollTimeout = config.pollTimeoutMs;
    let backoff = 1_000;
    while (running) {
      try {
        const current = runtime.getConfig();
        const resp = await getUpdatesFn({
          baseUrl: current.baseUrl,
          token: current.token,
          getUpdatesBuf: runtime.getState().getUpdatesBuf,
          timeoutMs: pollTimeout + 5_000,
          signal: abortController.signal,
        });
        if (resp.longpolling_timeout_ms && resp.longpolling_timeout_ms > 0) {
          pollTimeout = resp.longpolling_timeout_ms;
        }
        const ret = resp.ret ?? 0;
        const errcode = resp.errcode ?? 0;
        if (ret === SESSION_EXPIRED_ERRCODE || errcode === SESSION_EXPIRED_ERRCODE) {
          log.error('会话已过期（-14），停止循环，请重新执行 login');
          break;
        }
        if (ret !== 0 || errcode !== 0) {
          log.warn('getupdates 返回错误，退避重试', { ret, errcode, errmsg: resp.errmsg, backoff });
          await new Promise((r) => setTimeout(r, backoff));
          backoff = Math.min(backoff * 2, 10_000);
          continue;
        }
        backoff = 1_000;
        if (resp.get_updates_buf) {
          runtime.getState().getUpdatesBuf = resp.get_updates_buf;
          saveState(runtime.getState());
        }
        for (const msg of resp.msgs ?? []) {
          if (!running) break;
          await runtime.handleInbound(msg);
        }
      } catch (err) {
        if (!running) break;
        log.error('轮询异常，退避重试', { error: String(err), backoff });
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 10_000);
      }
    }
    await notifyClientFn({
      baseUrl: runtime.getConfig().baseUrl,
      token: runtime.getConfig().token,
      action: 'stop',
    });
  };

  let signalCount = 0;
  const onSignal = (): void => {
    signalCount += 1;
    if (signalCount > 1) {
      log.warn('再次收到停止信号，立即退出');
      saveState(runtime.getState());
      releaseLocks();
      process.exit(130);
    }
    log.info('收到停止信号，准备退出');
    stopping = true;
    running = false;
    runtime.cancelAllTasks();
    abortController.abort();
    saveState(runtime.getState());
    // 锁由 runLoop 收尾：先排空在途任务再释放，避免释放后仍回写 state.json
  };
  /** 移除信号监听，避免同进程多次启动时累积 */
  const removeSignals = (): void => {
    process.off('SIGINT', onEarlySignal);
    process.off('SIGTERM', onEarlySignal);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  };
  removeSignals();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  /** 收尾：排空在途任务；超时则保留锁，并在任务落定后补释放 */
  const shutdown = async (): Promise<void> => {
    const drained = await drain();
    if (!drained) {
      log.error('排空超时，保留实例锁交由下一次启动接管', {
        selfPid: process.pid,
        stateDir: stateDir(),
      });
      // 补释放只写锁、不写状态：canPersist 以 lockReleased 为闸，释放后写入自动止步
      idlePromise
        ?.then(() => {
          log.info('在途任务已落定，补释放实例锁', { selfPid: process.pid });
          clearRunInfoFn(process.pid);
          releaseLocks();
        })
        .catch((err) => log.warn('补释放实例锁失败', { error: String(err) }));
      return;
    }
    clearRunInfoFn(process.pid);
    releaseLocks();
  };

  const loopDone = runLoop()
    .catch((err) => log.error('主循环异常退出', { error: String(err) }))
    .finally(async () => {
      removeSignals();
      await shutdown();
    });

  return {
    stop: async (): Promise<void> => {
      stopping = true;
      running = false;
      runtime.cancelAllTasks();
      abortController.abort();
      removeSignals();
      // 等主循环收敛：finally 负责排空并释放锁，未启动的排队任务由 processTask 入口门禁丢弃
      await loopDone;
    },
    config: runtime.getConfig(),
  };
}
