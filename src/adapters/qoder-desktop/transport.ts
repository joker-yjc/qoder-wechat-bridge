/**
 * qoder-desktop 适配器：Application SDK 方法层、回复聚合、附件 staging、错误面
 * @module adapters/qoder-desktop/transport
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Config } from '../../config.js';
import { toDesktopModelId } from '../../models.js';
import { truncateGraphemes } from '../../bridge/failure.js';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentRunInput,
  AgentRunResult,
  AgentStatus,
  RemoteSessionInfo,
} from '../types.js';
import { DesktopProfileError, selectDesktopProfile, type DesktopProfile } from './profile.js';
import { ApplicationSdk, SdkError, type SdkDescriptor } from './sdk.js';
import { DesktopStartupError, TURN_TERMINAL_STATES, mapDesktopError } from './errors.js';

/** 插件在桌面端的 client displayName（凭据发现用，需与 sdk.json 一致） */
export const DESKTOP_CLIENT_NAME = 'Qoder WeChat Bridge';

/** 单发附件阈值；超过则走 chunk 上传 */
const SINGLE_SHOT_MAX = 1024 * 1024;
/** 分片大小（服务端单帧 data 上限 768KB base64 前） */
const CHUNK_SIZE = 512 * 1024;
/** 图片类附件上限 */
const IMAGE_MAX = 10 * 1024 * 1024;
/** 文本/文件类附件上限 */
const FILE_MAX = 100 * 1024 * 1024;
/** readControl 轮询间隔 */
const POLL_INTERVAL_MS = 400;

/** 桌面端 submitRich 接受的暂存附件引用 */
interface StagedAttachmentRef {
  type: 'staged';
  attachmentId: string;
  stageId: string;
}

/** 能力位 */
const CAPABILITIES: AgentCapabilities = {
  modelSwitch: 'message',
  sessionBinding: true,
  interrupt: true,
  attachments: true,
  workingDirectory: false,
};

/** 可注入依赖（单测） */
export interface DesktopAdapterDeps {
  sdkFactory?: typeof ApplicationSdk.connect;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * 发现凭据文件：显式配置/env 优先，否则扫描 CN 配置目录下的插件凭据（按 client.name 匹配、取最新）
 * @param config - 配置
 * @param profile - 桌面 Profile
 * @param env - 环境变量
 * @param platform - 平台
 * @param home - 用户目录
 * @returns 凭据路径；未找到为空串
 */
export function resolveCredentialFile(
  config: Pick<Config, 'desktop'>,
  profile: DesktopProfile,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  const explicit = config.desktop.credentialFile.trim() || env[profile.credentialEnv]?.trim() || '';
  if (explicit) return explicit;
  const candidates: Array<{ file: string; mtime: number; name: string }> = [];
  for (const dir of profile.configDirCandidates(home, platform)) {
    const root = path.join(dir, 'app', 'sdk-credentials');
    let profileKeys: fs.Dirent[];
    try {
      profileKeys = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const key of profileKeys) {
      if (!key.isDirectory()) continue;
      const dirPath = path.join(root, key.name);
      let files: fs.Dirent[];
      try {
        files = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue;
        const filePath = path.join(dirPath, file.name);
        try {
          const stat = fs.statSync(filePath);
          const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
            client?: { name?: string };
          };
          candidates.push({
            file: filePath,
            mtime: stat.mtimeMs,
            name: typeof parsed.client?.name === 'string' ? parsed.client.name : '',
          });
        } catch {
          // 单个凭据文件损坏不影响其它候选
        }
      }
    }
  }
  const ours = candidates
    .filter((item) => item.name === DESKTOP_CLIENT_NAME)
    .sort((a, b) => b.mtime - a.mtime);
  return ours[0]?.file ?? '';
}

/**
 * 权限模式映射：非法值直接报错（不静默回退）
 * @param profile - 桌面 Profile
 * @param value - 配置值
 * @returns 官方枚举
 */
export function mapPermissionMode(profile: DesktopProfile, value: string): string {
  const mapped = profile.permissionModeMap[value.trim()];
  if (!mapped) throw new DesktopStartupError('DESKTOP_PERMISSION_MODE_INVALID');
  return mapped;
}

/** 会话引用 */
interface SessionRef {
  authorityEndpointId: string;
  sessionId: string;
}

/** 追踪中的消息 */
interface TrackedMessage {
  id: string;
  turnId?: string;
  role?: string;
  blocks: unknown[];
  firstSequence: number;
}

/**
 * 应用一批消息事件到追踪表（message-upsert patch 协议）
 * @param messages - 追踪表
 * @param event - 订阅事件（batch）
 */
export function applyMessageBatch(messages: Map<string, TrackedMessage>, event: Record<string, unknown>): void {
  // 真实事件外壳为 { streamId, sequence, payload:{ type:'batch', events:[...] } }；兼容扁平 batch
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const batch = payload.type === 'batch' ? payload : event;
  if (batch.type !== 'batch') return;
  const deltas = Array.isArray(batch.events) ? batch.events : [];
  for (const raw of deltas) {
    if (!raw || typeof raw !== 'object') continue;
    const delta = raw as Record<string, unknown>;
    if (delta.type === 'history-invalidated') {
      messages.clear();
      continue;
    }
    if (delta.type === 'message-remove') {
      if (typeof delta.messageId === 'string') messages.delete(delta.messageId);
      continue;
    }
    if (delta.type !== 'message-upsert') continue;
    const metadata = (delta.metadata ?? {}) as Record<string, unknown>;
    if (typeof metadata.id !== 'string') continue;
    let entry = messages.get(metadata.id);
    if (!entry) {
      entry = {
        id: metadata.id,
        blocks: [],
        firstSequence: typeof delta.sequence === 'number' ? delta.sequence : 0,
      };
      messages.set(metadata.id, entry);
    }
    if (typeof metadata.turnId === 'string') entry.turnId = metadata.turnId;
    if (typeof metadata.role === 'string') entry.role = metadata.role;
    if (delta.replaceAllContent === true) entry.blocks = [];
    const patches = Array.isArray(delta.patches) ? delta.patches : [];
    for (const rawPatch of patches) {
      if (!rawPatch || typeof rawPatch !== 'object') continue;
      const patch = rawPatch as Record<string, unknown>;
      const index = typeof patch.index === 'number' && patch.index >= 0 ? patch.index : 0;
      if (patch.kind === 'replace') {
        entry.blocks[index] = patch.content;
      } else if (patch.kind === 'append') {
        const text = typeof patch.text === 'string' ? patch.text : '';
        const existing = entry.blocks[index];
        if (typeof existing === 'string') {
          entry.blocks[index] = existing + text;
        } else if (existing && typeof existing === 'object' && typeof (existing as { text?: unknown }).text === 'string') {
          entry.blocks[index] = { ...(existing as Record<string, unknown>), text: `${(existing as { text: string }).text}${text}` };
        } else {
          entry.blocks[index] = text;
        }
      }
    }
  }
}

/**
 * 提取指定 turn 的 assistant 顶层 text 块
 * @param messages - 追踪表
 * @param turnId - 轮次 id
 * @returns 拼接后的文本（可能为空串）
 */
export function extractAssistantText(messages: Map<string, TrackedMessage>, turnId: string): string {
  const entries = [...messages.values()]
    .filter((entry) => entry.turnId === turnId && entry.role === 'assistant')
    .sort((a, b) => a.firstSequence - b.firstSequence);
  const parts: string[] = [];
  for (const entry of entries) {
    for (const block of entry.blocks) {
      if (typeof block === 'string') {
        parts.push(block);
        continue;
      }
      if (block && typeof block === 'object') {
        const record = block as Record<string, unknown>;
        if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text);
      }
    }
  }
  return parts.join('\n').trim();
}

/**
 * 从 readHistory 的消息数组提取指定 turn 的 assistant 文本
 * @param rawMessages - history.messages
 * @param turnId - 轮次 id
 * @returns 拼接文本（可能为空串）
 */
export function extractHistoryText(
  rawMessages: unknown,
  turnId: string,
  options: { requireCompleted?: boolean } = {},
): string {
  if (!Array.isArray(rawMessages)) return '';
  const parts: string[] = [];
  for (const raw of rawMessages) {
    if (!raw || typeof raw !== 'object') continue;
    const message = raw as Record<string, unknown>;
    if (message.role !== 'assistant' || message.turnId !== turnId) continue;
    if (options.requireCompleted) {
      const attributes = (message.attributes ?? {}) as Record<string, unknown>;
      if (attributes.status !== 'completed') continue;
    }
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content) {
      if (block && typeof block === 'object') {
        const record = block as Record<string, unknown>;
        if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text);
      }
    }
  }
  return parts.join('\n').trim();
}

/** 解析会话摘要（list 返回项） */
function parseSessionSummary(item: unknown): RemoteSessionInfo | null {
  if (!item || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;
  const ref = (record.session ?? {}) as Record<string, unknown>;
  const sessionId =
    typeof ref.sessionId === 'string' ? ref.sessionId : typeof record.sessionId === 'string' ? record.sessionId : '';
  if (!sessionId) return null;
  const title = typeof record.title === 'string' && record.title.trim() ? record.title : '未命名会话';
  const updatedRaw = record.updatedAt;
  let updatedAt = 0;
  if (typeof updatedRaw === 'number' && Number.isFinite(updatedRaw)) updatedAt = updatedRaw;
  else if (typeof updatedRaw === 'string') {
    const parsed = Date.parse(updatedRaw);
    if (Number.isFinite(parsed)) updatedAt = parsed;
  }
  const model = typeof record.model === 'string' && record.model ? record.model : undefined;
  return { sessionId, title, updatedAt, model };
}

/** 按扩展名推断 mime */
function guessMime(filePath: string): { mime: string; image: boolean } {
  const ext = path.extname(filePath).toLowerCase();
  const imageMap: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.tif': 'image/tiff',
    '.tiff': 'image/tiff',
    '.svg': 'image/svg+xml',
  };
  if (imageMap[ext]) return { mime: imageMap[ext], image: true };
  const otherMap: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.json': 'application/json',
    '.zip': 'application/zip',
  };
  return { mime: otherMap[ext] ?? 'application/octet-stream', image: false };
}

/**
 * 上传附件（单发或分片），返回 stageId 列表
 * @param sdk - 已连接 SDK
 * @param profile - 桌面 Profile
 * @param session - 会话引用
 * @param inputId - 本次输入 id
 * @param files - 本地文件路径
 * @returns stageId 列表
 */
async function stageAttachments(
  sdk: ApplicationSdk,
  profile: DesktopProfile,
  session: SessionRef,
  inputId: string,
  files: string[],
): Promise<StagedAttachmentRef[]> {
  const staged: StagedAttachmentRef[] = [];
  for (const file of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new SdkError('CHAT_SESSION_ATTACHMENT_INVALID');
    }
    if (!stat.isFile()) throw new SdkError('CHAT_SESSION_ATTACHMENT_UNSUPPORTED');
    const { mime, image } = guessMime(file);
    const maxSize = image ? IMAGE_MAX : FILE_MAX;
    if (stat.size > maxSize) throw new SdkError('CHAT_SESSION_ATTACHMENT_TOO_LARGE');
    const data = fs.readFileSync(file);
    const sha256 = createHash('sha256').update(data).digest('hex');
    const base = {
      session,
      inputId,
      attachmentId: randomUUID(),
      name: path.basename(file),
      kind: image ? 'image' : 'file',
      mimeType: mime,
      size: stat.size,
      sha256,
    };
    if (stat.size <= SINGLE_SHOT_MAX) {
      const out = await sdk.invoke<{ stageId?: unknown }>(
        profile.methods.stageAttachment,
        { ...base, data: data.toString('base64') },
        { timeoutMs: 120_000 },
      );
      if (typeof out.stageId !== 'string') throw new SdkError('CHAT_SESSION_ATTACHMENT_INVALID');
      staged.push({ type: 'staged', attachmentId: base.attachmentId, stageId: out.stageId });
      continue;
    }
    let offset = 0;
    let stageId = '';
    while (offset < stat.size) {
      const chunk = data.subarray(offset, offset + CHUNK_SIZE);
      const out = await sdk.invoke<{ receivedBytes?: unknown; stageId?: unknown }>(
        profile.methods.stageAttachmentChunk,
        { ...base, offset, data: chunk.toString('base64') },
        { timeoutMs: 120_000 },
      );
      offset += chunk.length;
      if (typeof out.stageId === 'string') stageId = out.stageId;
    }
    if (!stageId) throw new SdkError('CHAT_SESSION_ATTACHMENT_INVALID');
    staged.push({ type: 'staged', attachmentId: base.attachmentId, stageId });
  }
  return staged;
}

/**
 * 创建 qoder-desktop 适配器
 * @param config - 完整配置
 * @param deps - 可注入依赖
 * @returns 适配器
 */
export async function createDesktopAdapter(
  config: Config,
  deps: DesktopAdapterDeps = {},
): Promise<AgentAdapter> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? os.homedir();
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const nowFn = deps.now ?? ((): number => Date.now());
  let profile: DesktopProfile;
  try {
    profile = await selectDesktopProfile(config.desktop.profile, env);
  } catch (err) {
    if (err instanceof DesktopProfileError) throw new DesktopStartupError(err.code, err.message);
    throw err;
  }
  const permissionMode = mapPermissionMode(profile, config.desktop.permissionMode);
  const credentialFile = resolveCredentialFile(config, profile, env, platform, home);
  if (!credentialFile) {
    throw new DesktopStartupError(
      'PLUGIN_SDK_CREDENTIAL_MISSING',
      '未找到桥接插件的 SDK 凭据：请先在 Qoder CN 桌面端安装并授权本插件（qwb plugin install）。',
    );
  }
  const sdkFactory = deps.sdkFactory ?? ApplicationSdk.connect;
  let sdk: ApplicationSdk | undefined;
  let nextAttemptAt = 0;
  let backoffMs = 1_000;
  let lastStatus: AgentStatus = { state: 'offline', detail: '尚未连接' };

  /**
   * 确保连接可用（失败退避；成功后重置）
   * @returns 已连接 SDK
   */
  const ensure = async (): Promise<ApplicationSdk> => {
    if (sdk?.connected) return sdk;
    sdk = undefined;
    const now = nowFn();
    if (now < nextAttemptAt) throw new SdkError('DESKTOP_OFFLINE');
    try {
      sdk = await sdkFactory({ credentialFile, profile });
      nextAttemptAt = 0;
      backoffMs = 1_000;
      lastStatus = {
        state: 'ready',
        profile: profile.id,
        endpointId: sdk.descriptor.endpointId,
      };
      return sdk;
    } catch (err) {
      nextAttemptAt = now + backoffMs;
      backoffMs = Math.min(backoffMs * 2, 30_000);
      const code = err instanceof SdkError ? err.code : 'DESKTOP_OFFLINE';
      lastStatus = {
        state: code === 'SDK_CLIENT_UNAUTHORIZED' || code === 'SDK_CREDENTIAL_INVALID' ? 'unauthorized' : 'offline',
        detail: code,
        profile: profile.id,
      };
      throw err;
    }
  };

  /**
   * 中断指定 turn（尽力而为）
   * @param conn - SDK
   * @param session - 会话引用
   * @param turnId - 目标轮次
   */
  const interruptTurn = async (
    conn: ApplicationSdk,
    session: SessionRef,
    turnId: string | undefined,
  ): Promise<void> => {
    try {
      await conn.invoke(
        profile.methods.interrupt,
        { session, ...(turnId ? { expectedTurnId: turnId } : {}) },
        { timeoutMs: 10_000 },
      );
    } catch {
      // 中断失败不覆盖原始错误
    }
  };

  const adapter: AgentAdapter = {
    id: 'qoder-desktop',
    capabilities: CAPABILITIES,
    getStatus(): AgentStatus {
      return { ...lastStatus, profile: profile.id };
    },
    async listRemoteSessions(): Promise<RemoteSessionInfo[]> {
      const conn = await ensure();
      const value = await conn.invoke<{ items?: unknown[] }>(
        profile.methods.list,
        { authorityEndpointId: conn.descriptor.endpointId, limit: config.sessionListLimit },
        { timeoutMs: 30_000 },
      );
      const items = Array.isArray(value?.items) ? value.items : [];
      return items.map(parseSessionSummary).filter((item): item is RemoteSessionInfo => item !== null);
    },
    async run(input: AgentRunInput): Promise<AgentRunResult> {
      const startedAt = nowFn();
      const maxChars = input.errorMaxChars ?? config.userErrorMaxChars;
      let conn: ApplicationSdk;
      try {
        conn = await ensure();
      } catch (err) {
        return { ok: false, text: '', ...mapDesktopError(err, { timeoutMs: config.desktop.timeoutMs, maxChars }), durationMs: nowFn() - startedAt };
      }
      const descriptor: SdkDescriptor = conn.descriptor;
      // 需求 5.10：桌面默认模型在未指定 /model 时生效
      const rawModel = (input.model || config.desktop.model || '').trim();
      const effectiveModel = rawModel ? toDesktopModelId(rawModel) : undefined;
      const session: SessionRef = {
        authorityEndpointId: descriptor.endpointId,
        sessionId: input.sessionId || randomUUID(),
      };
      const messages = new Map<string, TrackedMessage>();
      let subscription: Awaited<ReturnType<ApplicationSdk['subscribe']>> | undefined;
      let turnId: string | undefined;
      let staged: StagedAttachmentRef[] = [];
      try {
        staged = await stageAttachments(conn, profile, session, input.taskId, input.attachments ?? []);
        input.onStart?.(() => {
          void interruptTurn(conn, session, turnId);
        });
        const acceptance = await conn
          .invoke<Record<string, unknown>>(
            profile.methods.submitRich,
            {
            session,
            newSession: !input.sessionId,
            inputId: input.taskId,
            turnId: input.taskId,
            agentId: 'agent:default',
            inputSource: 'peer_control',
            dispatchMode: 'queued',
            prompt: input.prompt,
            ...(effectiveModel ? { model: effectiveModel } : {}),
            permissionMode,
            attachments: staged,
            selectedSkillNames: [],
            selectedPluginIds: [],
            selectedConnectorIds: [],
            selectedAgentNames: [],
            selectedCapabilityCommands: [],
            referencedChatSessionIds: [],
            },
            { timeoutMs: 30_000 },
          )
          .catch((err: unknown) => {
            if (err instanceof SdkError) {
              if (
                effectiveModel &&
                (err.code === 'CHAT_SESSION_MODEL_UNAVAILABLE' ||
                  (err.code === 'APPLICATION_INVALID_REQUEST' && staged.length === 0))
              ) {
                // 需求 4.4：仅明确码判为模型拒绝，保留用户选择；先于续接降级，避免误清新绑定
                // 带附件时 APPLICATION_INVALID_REQUEST 也可能来自附件校验，不能误判为模型拒绝
                throw new SdkError('DESKTOP_MODEL_REJECTED', `model rejected: ${effectiveModel}`, err.source);
              }
              if (input.sessionId) {
                // 供 service 既有降级分支识别：续接失败 → 清绑定/指针并新建重试
                throw new SdkError(err.code, `session resume failed: ${err.message ?? err.code}`, err.source);
              }
            }
            throw err;
          });
        const pickId = (value: unknown): string | undefined =>
          typeof value === 'string' && value ? value : undefined;
        turnId =
          pickId(acceptance.queuedTurnId) ?? pickId(acceptance.turnId) ?? pickId(acceptance.activeTurnId) ?? input.taskId;
        // 订阅必须在会话创建之后：官方客户端的 watchMessages 依赖已存在的会话
        subscription = await conn.subscribe<Record<string, unknown>>(
          profile.methods.watchMessages,
          { session },
          (event) => applyMessageBatch(messages, event),
        );
        if (!input.sessionId) {
          try {
            await conn.invoke(
              profile.methods.updatePresentation,
              { session, title: config.desktop.sessionTitle },
              { timeoutMs: 5_000 },
            );
          } catch {
            // 命名失败不影响任务
          }
        }
        // 轮询控制面直到终态
        const deadline = startedAt + config.desktop.timeoutMs;
        let seenTurn = false;
        let terminated = false;
        let idlePolls = 0;
        let pendingInteractions = false;
        let historyText = '';
        let lastControl: Record<string, unknown> | undefined;
        while (nowFn() < deadline) {
          await sleep(POLL_INTERVAL_MS);
          let control: Record<string, unknown>;
          try {
            control = await conn.invoke<Record<string, unknown>>(
              profile.methods.readControl,
              { session },
              { timeoutMs: 10_000 },
            );
          } catch (err) {
            if (
              err instanceof SdkError &&
              (err.code === 'SDK_CONNECTION_CLOSED' || err.code === 'DESKTOP_OFFLINE' || err.code === 'SDK_NOT_CONNECTED')
            ) {
              throw err;
            }
            continue;
          }
          lastControl = control;
          const interactions = control.pendingInteractions;
          if (Array.isArray(interactions) && interactions.length > 0) pendingInteractions = true;
          const active = control.activeTurn as Record<string, unknown> | null | undefined;
          const activeId = typeof active?.turnId === 'string' ? active.turnId : undefined;
          const state = typeof active?.state === 'string' ? active.state : undefined;
          if (activeId === turnId) {
            seenTurn = true;
            idlePolls = 0;
            if (state && TURN_TERMINAL_STATES.has(state)) {
              terminated = true;
              break;
            }
            continue;
          }
          if (seenTurn) {
            terminated = true;
            break;
          }
          const queued = Array.isArray(control.queuedTurns) ? control.queuedTurns : [];
          if (
            queued.some(
              (item) =>
                item && typeof item === 'object' && (item as Record<string, unknown>).turnId === turnId,
            )
          ) {
            idlePolls = 0;
            continue;
          }
          idlePolls += 1;
          // 极快完成的轮次可能既无事件也未捕捉到 activeTurn：提前用历史消息兜底，避免空等到超时
          if (idlePolls >= 2) {
            try {
              const early = await conn.invoke<{ messages?: unknown[] }>(
                profile.methods.readHistory,
                { session },
                { timeoutMs: 10_000 },
              );
              const earlyText = extractHistoryText(early?.messages, turnId, { requireCompleted: true });
              if (earlyText) {
                historyText = earlyText;
                terminated = true;
                break;
              }
            } catch {
              // 历史读取失败时继续轮询
            }
          }
          if (idlePolls >= 3 && extractAssistantText(messages, turnId) !== '') {
            terminated = true;
            break;
          }
        }
        if (!terminated) {
          await interruptTurn(conn, session, turnId);
          return {
            ok: false,
            text: '',
            ...mapDesktopError(new SdkError('SDK_REQUEST_TIMEOUT'), {
              timeoutMs: config.desktop.timeoutMs,
              maxChars,
            }),
            durationMs: nowFn() - startedAt,
          };
        }
        let text = extractAssistantText(messages, turnId);
        if (!text && historyText) text = historyText;
        if (!text) {
          // 订阅可能错过增量（如订阅建立前的块）：以历史消息为准兜底
          try {
            const history = await conn.invoke<{ messages?: unknown[] }>(
              profile.methods.readHistory,
              { session },
              { timeoutMs: 10_000 },
            );
            const fromHistory = extractHistoryText(history?.messages, turnId);
            if (fromHistory) text = fromHistory;
          } catch {
            // 历史读取失败时保持空文本路径
          }
        }
        if (!text) {
          return {
            ok: false,
            text: '',
            ...mapDesktopError(
              new SdkError(pendingInteractions ? 'DESKTOP_INTERRUPTED' : 'DESKTOP_EMPTY_OUTPUT'),
              { timeoutMs: config.desktop.timeoutMs, maxChars },
            ),
            durationMs: nowFn() - startedAt,
          };
        }
        if (pendingInteractions) {
          text += '\n\n提示：桌面端正在等待处理（审批/追问），请打开桌面会话操作。';
        }
        const modelUsed =
          lastControl &&
          typeof (lastControl as Record<string, unknown>).model === 'string'
            ? ((lastControl as Record<string, unknown>).model as string)
            : undefined;
        lastStatus = { state: 'ready', profile: profile.id, endpointId: descriptor.endpointId };
        return {
          ok: true,
          text,
          sessionId: session.sessionId,
          authorityEndpointId: descriptor.endpointId,
          modelUsed,
          durationMs: nowFn() - startedAt,
        };
      } catch (err) {
        if (staged.length > 0) {
          try {
            await conn.invoke(
              profile.methods.discardAttachments,
              { session, inputId: input.taskId, stageIds: staged.map((item) => item.stageId) },
              { timeoutMs: 10_000 },
            );
          } catch {
            // 清理失败不覆盖原始错误
          }
        }
        return {
          ok: false,
          text: '',
          ...mapDesktopError(err, { timeoutMs: config.desktop.timeoutMs, maxChars }),
          durationMs: nowFn() - startedAt,
        };
      } finally {
        await subscription?.release().catch(() => undefined);
      }
    },
  };
  return adapter;
}
