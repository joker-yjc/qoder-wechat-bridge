/**
 * 桌面适配器错误映射：SDK 错误码 → AgentRunResult 失败面与可读提示
 * @module adapters/qoder-desktop/errors
 */
import { truncateGraphemes, type QoderErrorKind } from '../../bridge/failure.js';
import type { QoderErrorClass } from '../../bridge/error-class.js';
import { SdkError } from './sdk.js';

/** 适配器启动失败（创建阶段，要求服务启动即失败） */
export class DesktopStartupError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'DesktopStartupError';
  }
}

/** 失败面（供 run 返回） */
export interface DesktopFailure {
  errorKind: QoderErrorKind;
  errorClass: QoderErrorClass;
  errorCode?: string;
  errorDetail?: string;
  error: string;
}

/** 固定提示文案（按错误码） */
const MESSAGES: Record<string, string> = {
  PLUGIN_SDK_CREDENTIAL_MISSING:
    '未找到桥接插件的 SDK 凭据：请在 Qoder CN 桌面端安装并授权本插件（qwb plugin install），授权后重试。',
  SDK_CREDENTIAL_MISSING:
    '未找到桥接插件的 SDK 凭据：请重新安装并授权本插件（qwb plugin install）。',
  SDK_CREDENTIAL_INVALID:
    '插件 SDK 凭据无效或权限异常：请在 Qoder CN 桌面端重新启用/授权本插件后重试。',
  SDK_CLIENT_UNAUTHORIZED:
    '桥接插件未获授权或授权已被撤销：请在 Qoder CN 桌面端的插件页重新启用并确认 SDK 授权。',
  SDK_VERSION_TOO_OLD: 'Qoder CN 桌面端版本过低：请升级桌面端后重试。',
  SDK_ENDPOINT_STALE: '桌面端连接信息已过期（可能已重启）：请稍后重试，桥接会自动重连。',
  SDK_ENDPOINT_INVALID: '桌面端连接信息不可用：请确认 Qoder CN 桌面端正在运行，稍后重试。',
  SDK_HANDSHAKE_TIMEOUT: '与 Qoder CN 桌面端握手超时：请确认桌面端正常登录后重试。',
  SDK_HANDSHAKE_INVALID: '与 Qoder CN 桌面端握手失败：请升级桌面端或重新授权插件后重试。',
  DESKTOP_OFFLINE:
    'Qoder CN 桌面端未运行或连接已断开：请启动桌面端后重新发送该条消息；也可设置 QWB_BACKEND=cli 切回 CLI 后端。',
  SDK_CONNECTION_CLOSED: '与 Qoder CN 桌面端的连接已断开：请稍后重试（桥接会自动重连）。',
  SDK_NOT_CONNECTED: '尚未连接 Qoder CN 桌面端：请稍后重试。',
  DESKTOP_PROFILE_UNSUPPORTED: '当前桌面发行版暂不支持（desktop.profile）：目前仅支持 qoder-cn。',
  SDK_FRAME_INVALID: '桌面端返回了无法识别的数据：请确认 Qoder CN 桌面端版本后重试。',
  SDK_FRAME_SIZE_INVALID: '桌面端返回了超限数据：请确认 Qoder CN 桌面端版本后重试。',
  SDK_METHOD_NOT_AVAILABLE: '桌面端不支持该方法：请升级 Qoder CN 桌面端后重试。',
  SDK_REQUEST_TIMEOUT: '桌面端操作超时：请稍后重试。',
  APPLICATION_CANCELLED: '操作已取消。',
  DESKTOP_PERMISSION_MODE_INVALID:
    'desktop.permissionMode 配置值非法：可选 default / accept_edits / auto / dont_ask / bypass_permissions。',
  CHAT_SESSION_ATTACHMENT_UNSUPPORTED: '桌面端不支持该附件类型：请改用文本或常见图片/文件。',
  CHAT_SESSION_ATTACHMENT_TOO_LARGE: '附件超过桌面端大小限制：请压缩或拆分后重试。',
  CHAT_SESSION_ATTACHMENT_INVALID: '附件内容无效：请更换文件后重试。',
  CHAT_SESSION_ATTACHMENT_CONFLICT: '附件上传冲突：请重试。',
  CHAT_SESSION_ATTACHMENT_EXPIRED: '附件上传已过期：请重试。',
  APPLICATION_INVALID_REQUEST: '桌面端拒绝了本次请求参数：请确认桌面端与桥接版本匹配，或查看本机日志。',
  APPLICATION_INTERNAL: '桌面端内部错误：请稍后重试，或查看 Qoder CN 桌面端日志。',
  DESKTOP_MODEL_REJECTED: '所选模型在桌面端不可用（可能未启用或受策略限制）：请换个模型后重试，微信侧选择已保留。',
  DESKTOP_INTERRUPTED: '桌面端任务已被中断。',
  DESKTOP_EMPTY_OUTPUT: '桌面端任务已结束，但没有可回传的文本输出。',
};

/** 终态集合（activeTurn.state） */
export const TURN_TERMINAL_STATES = new Set(['completed', 'failed', 'canceled', 'interrupted']);

/**
 * 把错误映射为失败面
 * @param err - 原始错误
 * @param options - 超时与限长
 * @returns 失败面
 */
export function mapDesktopError(
  err: unknown,
  options: { timeoutMs: number; maxChars: number },
): DesktopFailure {
  const code = err instanceof SdkError || err instanceof DesktopStartupError ? err.code : 'DESKTOP_UNKNOWN';
  const detail = err instanceof Error ? err.message : String(err);
  const timeoutMs = options.timeoutMs;
  let errorKind: QoderErrorKind = 'exit';
  let errorClass: QoderErrorClass = 'unknown';
  let text = MESSAGES[code];
  if (!text) {
    if (code === 'DESKTOP_UNKNOWN') {
      text = '桌面端调用失败：详见本机日志。';
    } else {
      text = `桌面端调用失败（${code}）：详见本机日志。`;
    }
  }
  if (code === 'SDK_REQUEST_TIMEOUT') {
    errorKind = 'timeout';
    text = `执行失败：桌面端任务超过 ${Math.round(timeoutMs / 1000)} 秒仍未完成，已请求中断。详见本机日志。`;
  } else if (
    code === 'DESKTOP_OFFLINE' ||
    code === 'SDK_CONNECTION_CLOSED' ||
    code === 'SDK_NOT_CONNECTED' ||
    code === 'SDK_ENDPOINT_STALE' ||
    code === 'SDK_ENDPOINT_INVALID'
  ) {
    errorKind = 'spawn';
  } else if (code === 'CHAT_SESSION_NOT_FOUND') {
    // 供 service 既有降级分支识别（errorDetail 含 session 关键字）
    errorKind = 'exit';
    text = '桌面会话已不存在：将自动新建会话重试。';
  }
  return {
    errorKind,
    errorClass,
    errorCode: code,
    errorDetail: `desktop: ${code}: ${detail}`,
    error: truncateGraphemes(text, options.maxChars),
  };
}
