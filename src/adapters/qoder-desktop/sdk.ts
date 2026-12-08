/**
 * qoder.application-sdk.v1 本地客户端：帧编解码、凭据加载、握手、请求/订阅、断连处理
 * 协议以桌面端 0.6.6 app.asar 服务端实现为准（chunk D0PNkL9R / BQhGpOla）
 * @module adapters/qoder-desktop/sdk
 */
import fs from 'node:fs';
import net from 'node:net';
import { createPrivateKey, createPublicKey, randomUUID, sign, type KeyObject } from 'node:crypto';
import type { DesktopProfile } from './profile.js';

/** 协议标识 */
export const SDK_PROTOCOL = 'qoder.application-sdk.v1';

/** 单帧上限（与服务端一致） */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** endpoint/凭据文件上限 */
const MAX_ENDPOINT_BYTES = 64 * 1024;
const MAX_CREDENTIAL_BYTES = 16 * 1024;

/** SDK 错误：code 与服务端错误码对齐（SDK_CLIENT_UNAUTHORIZED 等） */
export class SdkError extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly source?: string,
  ) {
    super(message ?? code);
    this.name = 'SdkError';
  }
}

/** 凭据文件结构（桌面注入） */
export interface SdkCredential {
  schemaVersion: number;
  client: { id: string; name: string; version: string };
  endpointFile: string;
  privateKeyPkcs8Pem: string;
}

/** endpoint 文件结构 */
export interface SdkEndpoint {
  schemaVersion: number;
  protocol: string;
  serverInstanceId: string;
  address: { transport: 'unix' | 'named-pipe'; path: string };
  pid: number;
}

/** Application descriptor（hello-result 下发） */
export interface SdkDescriptor {
  endpointId: string;
  productId: string;
  protocolVersion: string;
}

/** 帧编码：4 字节小端长度 + JSON */
export function encodeFrame(frame: Record<string, unknown>): Buffer {
  const payload = Buffer.from(JSON.stringify(frame), 'utf8');
  if (payload.length < 1 || payload.length > MAX_FRAME_BYTES) throw new SdkError('SDK_FRAME_SIZE_INVALID');
  const out = Buffer.allocUnsafe(payload.length + 4);
  out.writeUInt32LE(payload.length, 0);
  payload.copy(out, 4);
  return out;
}

/** 流式帧解码：处理半帧拼接与超限 */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  accept(chunk: Buffer): Record<string, unknown>[] {
    if (chunk.length === 0) return [];
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const frames: Record<string, unknown>[] = [];
    let offset = 0;
    while (this.buffer.length - offset >= 4) {
      const length = this.buffer.readUInt32LE(offset);
      if (length < 1 || length > MAX_FRAME_BYTES) throw new SdkError('SDK_FRAME_SIZE_INVALID');
      if (this.buffer.length - offset < length + 4) break;
      const payload = this.buffer.subarray(offset + 4, offset + 4 + length);
      const parsed = JSON.parse(payload.toString('utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SdkError('SDK_FRAME_INVALID');
      frames.push(parsed as Record<string, unknown>);
      offset += length + 4;
    }
    if (offset > 0) this.buffer = this.buffer.subarray(offset);
    if (this.buffer.length > MAX_FRAME_BYTES + 4) throw new SdkError('SDK_FRAME_SIZE_INVALID');
    return frames;
  }
}

/**
 * 读取字符串字段并做边界校验
 * @param value - 原始值
 * @param field - 字段名（错误信息用）
 * @param max - 长度上限
 * @returns 字符串
 */
function readString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw new SdkError('SDK_FIELD_INVALID', `SDK_FIELD_INVALID: ${field}`);
  }
  return value;
}

/** 加载完成的凭据 */
export interface LoadedCredential {
  credential: SdkCredential;
  privateKey: KeyObject;
  /** SPKI DER 的 base64url 公钥（hello 帧 credential.publicKey） */
  publicKeyB64: string;
}

/**
 * 读取并校验插件凭据：0600、非符号链接、≤16KB、ed25519
 * @param filePath - 凭据文件路径
 * @returns 凭据与密钥对象
 */
export function loadCredential(filePath: string): LoadedCredential {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new SdkError('SDK_CREDENTIAL_MISSING');
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_CREDENTIAL_BYTES) {
    throw new SdkError('SDK_CREDENTIAL_INVALID');
  }
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    throw new SdkError('SDK_CREDENTIAL_INVALID');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
  } catch {
    throw new SdkError('SDK_CREDENTIAL_INVALID');
  }
  if (!parsed || parsed.schemaVersion !== 1) throw new SdkError('SDK_CREDENTIAL_INVALID');
  const client = parsed.client as Record<string, unknown> | undefined;
  if (!client || typeof client !== 'object') throw new SdkError('SDK_CREDENTIAL_INVALID');
  const credential: SdkCredential = {
    schemaVersion: 1,
    client: {
      id: readString(client.id, 'client.id', 128),
      name: readString(client.name, 'client.name', 128),
      version: readString(client.version, 'client.version', 64),
    },
    endpointFile: readString(parsed.endpointFile, 'endpointFile', 4096),
    privateKeyPkcs8Pem: readString(parsed.privateKeyPkcs8Pem, 'privateKeyPkcs8Pem', MAX_CREDENTIAL_BYTES),
  };
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({ key: credential.privateKeyPkcs8Pem, format: 'pem', type: 'pkcs8' });
  } catch {
    throw new SdkError('SDK_CREDENTIAL_INVALID');
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new SdkError('SDK_CREDENTIAL_INVALID');
  const spki = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }) as Buffer;
  return { credential, privateKey, publicKeyB64: spki.toString('base64url') };
}

/**
 * 读取并校验 endpoint 文件
 * @param filePath - endpoint 文件路径
 * @returns endpoint
 */
export function loadEndpoint(filePath: string): SdkEndpoint {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new SdkError('SDK_ENDPOINT_STALE');
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ENDPOINT_BYTES) {
    throw new SdkError('SDK_ENDPOINT_INVALID');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
  } catch {
    throw new SdkError('SDK_ENDPOINT_INVALID');
  }
  if (parsed.schemaVersion !== 1) throw new SdkError('SDK_ENDPOINT_INVALID');
  if (parsed.protocol !== SDK_PROTOCOL) throw new SdkError('SDK_ENDPOINT_INVALID');
  const address = parsed.address as Record<string, unknown> | undefined;
  if (!address) throw new SdkError('SDK_ENDPOINT_INVALID');
  const transport = address.transport;
  if (transport !== 'unix' && transport !== 'named-pipe') throw new SdkError('SDK_ENDPOINT_INVALID');
  return {
    schemaVersion: 1,
    protocol: SDK_PROTOCOL,
    serverInstanceId: readString(parsed.serverInstanceId, 'serverInstanceId', 256),
    address: { transport, path: readString(address.path, 'address.path', 4096) },
    pid: typeof parsed.pid === 'number' && parsed.pid > 0 ? parsed.pid : 0,
  };
}

/**
 * 归一化 descriptor.protocolVersion：官方为 {major,minor} 对象，也兼容字符串
 * @param value - 原始值
 * @returns 形如 "1.0" 的字符串
 */
function formatProtocolVersion(value: unknown): string {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.major === 'number' && typeof record.minor === 'number') {
      return `${record.major}.${record.minor}`;
    }
  }
  throw new SdkError('SDK_FIELD_INVALID', 'SDK_FIELD_INVALID: descriptor.protocolVersion');
}

/**
 * 生成挑战签名的待签名载荷
 * @param fields - 证明字段
 * @returns 待签名字节
 */
export function encodeClientProof(fields: {
  serverInstanceId: string;
  nonce: string;
  clientId: string;
  publicKey: string;
}): Buffer {
  return Buffer.from(
    JSON.stringify([
      `${SDK_PROTOCOL}/client-proof`,
      fields.serverInstanceId,
      fields.nonce,
      fields.clientId,
      fields.publicKey,
    ]),
    'utf8',
  );
}

/** 订阅句柄 */
export interface SubscriptionHandle {
  subscriptionId: string;
  release: () => Promise<void>;
}

/** 连接选项 */
export interface ApplicationSdkOptions {
  credentialFile: string;
  profile: DesktopProfile;
  handshakeTimeoutMs?: number;
  invokeTimeoutMs?: number;
}

/** 内部 pending 请求 */
interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  cleanup?: () => void;
}

/** 内部订阅 */
interface ActiveSubscription {
  subscriptionId: string;
  onEvent: (event: Record<string, unknown>) => void;
}

/**
 * 本地 Application SDK 客户端（单连接）
 */
export class ApplicationSdk {
  private socket: net.Socket | undefined;
  private decoder = new FrameDecoder();
  private pending = new Map<string, PendingRequest>();
  private subscriptions = new Map<string, ActiveSubscription>();
  private handshake:
    | {
        resolve: (descriptor: SdkDescriptor) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
        clientId: string;
        privateKey: KeyObject;
        publicKey: string;
        serverInstanceId: string;
        phase: 'waiting-challenge' | 'waiting-result';
      }
    | undefined;
  private closed = false;
  private authenticated = false;
  private _descriptor: SdkDescriptor | undefined;
  private handshakeTimeoutMs: number;
  private invokeTimeoutMs: number;

  private constructor(
    private readonly profile: DesktopProfile,
    private readonly credentialFile: string,
  ) {
    this.handshakeTimeoutMs = 5_000;
    this.invokeTimeoutMs = 30_000;
  }

  /**
   * 建立连接并完成握手
   * @param options - 凭据、Profile 与超时
   * @returns 已认证客户端
   */
  static async connect(options: ApplicationSdkOptions): Promise<ApplicationSdk> {
    const instance = new ApplicationSdk(options.profile, options.credentialFile);
    if (options.handshakeTimeoutMs) instance.handshakeTimeoutMs = options.handshakeTimeoutMs;
    if (options.invokeTimeoutMs) instance.invokeTimeoutMs = options.invokeTimeoutMs;
    await instance.open();
    return instance;
  }

  /** descriptor（握手后可用） */
  get descriptor(): SdkDescriptor {
    if (!this._descriptor) throw new SdkError('SDK_NOT_CONNECTED');
    return this._descriptor;
  }

  /** 是否已认证 */
  get connected(): boolean {
    return this.authenticated && !this.closed;
  }

  /**
   * 打开 socket 并完成 hello 握手
   */
  private async open(): Promise<void> {
    const loaded = loadCredential(this.credentialFile);
    const endpoint = loadEndpoint(loaded.credential.endpointFile);
    const socket = net.connect(endpoint.address.path);
    this.socket = socket;
    socket.setNoDelay?.(true);
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        reject(new SdkError('DESKTOP_OFFLINE', `connect failed: ${err.message}`));
      };
      socket.once('error', onError);
      socket.once('connect', () => {
        socket.off('error', onError);
        resolve();
      });
    });
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', () => this.onSocketClosed());
    socket.on('close', () => this.onSocketClosed());
    this._descriptor = await this.doHandshake(loaded, endpoint.serverInstanceId);
    this.authenticated = true;
  }

  /**
   * 握手：hello → challenge → proof → result
   * @param loaded - 凭据
   * @param serverInstanceId - endpoint 中的服务实例 id
   * @returns descriptor
   */
  private doHandshake(loaded: LoadedCredential, serverInstanceId: string): Promise<SdkDescriptor> {
    return new Promise<SdkDescriptor>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.handshake = undefined;
        reject(new SdkError('SDK_HANDSHAKE_TIMEOUT'));
        this.destroy();
      }, this.handshakeTimeoutMs);
      timer.unref?.();
      this.handshake = {
        resolve,
        reject,
        timer,
        clientId: loaded.credential.client.id,
        privateKey: loaded.privateKey,
        publicKey: loaded.publicKeyB64,
        serverInstanceId,
        phase: 'waiting-challenge',
      };
      this.send({
        type: 'hello',
        sdkVersion: this.profile.sdkVersion,
        expectedServerInstanceId: serverInstanceId,
        client: loaded.credential.client,
        credential: { publicKey: loaded.publicKeyB64 },
      });
    });
  }

  /**
   * 处理服务端帧
   * @param chunk - 原始字节
   */
  private onData(chunk: Buffer): void {
    let frames: Record<string, unknown>[];
    try {
      frames = this.decoder.accept(chunk);
    } catch {
      this.destroy();
      return;
    }
    for (const frame of frames) {
      try {
        this.routeFrame(frame);
      } catch {
        this.destroy();
        return;
      }
    }
  }

  /**
   * 帧路由：握手帧 / 结果帧 / 订阅事件
   * @param frame - 服务端帧
   */
  private routeFrame(frame: Record<string, unknown>): void {
    if (frame.protocol !== SDK_PROTOCOL) throw new SdkError('SDK_FRAME_INVALID');
    const type = frame.type;
    const handshake = this.handshake;
    if (type === 'hello-challenge' && handshake) {
      if (handshake.phase !== 'waiting-challenge') throw new SdkError('SDK_HANDSHAKE_INVALID');
      const nonce = readString(frame.nonce, 'nonce', 512);
      const signature = sign(
        null,
        encodeClientProof({
          serverInstanceId: handshake.serverInstanceId,
          nonce,
          clientId: handshake.clientId,
          publicKey: handshake.publicKey,
        }),
        handshake.privateKey,
      ).toString('base64url');
      handshake.phase = 'waiting-result';
      this.send({ type: 'hello-proof', signature });
      return;
    }
    if (type === 'hello-result' && handshake) {
      clearTimeout(handshake.timer);
      this.handshake = undefined;
      if (frame.ok === true) {
        try {
          const descriptor = frame.descriptor as Record<string, unknown> | undefined;
          handshake.resolve({
            endpointId: readString(descriptor?.endpointId, 'descriptor.endpointId', 256),
            productId: readString(descriptor?.productId, 'descriptor.productId', 64),
            protocolVersion: formatProtocolVersion(descriptor?.protocolVersion),
          });
        } catch (err) {
          // 手摇帧已清空 handshake，必须显式拒绝，否则 connect 永久挂起；同时断开连接
          handshake.reject(err instanceof Error ? err : new SdkError('SDK_FRAME_INVALID'));
          this.destroy();
        }
      } else {
        const error = frame.error as Record<string, unknown> | undefined;
        handshake.reject(new SdkError(typeof error?.code === 'string' ? error.code : 'SDK_HANDSHAKE_INVALID'));
        // 握手失败主动断开，避免重试时遗留连接
        this.destroy();
      }
      return;
    }
    if (type === 'result') {
      const requestId = frame.requestId;
      if (typeof requestId !== 'string') throw new SdkError('SDK_FRAME_INVALID');
      const pending = this.pending.get(requestId);
      if (!pending) return; // ack 等无等待者的结果帧直接忽略
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
      pending.cleanup?.();
      const result = frame.result as Record<string, unknown> | undefined;
      if (result?.ok === true) {
        pending.resolve(result.value);
      } else {
        // 服务端失败帧：{ ok:false, failure:{ source, error:{ code, domain, recoverable, message? } } }
        // 兼容扁平形状（failure.code / error.code）
        const failure = ((result?.failure ?? result?.error ?? {}) as Record<string, unknown>);
        const inner = (failure.error ?? {}) as Record<string, unknown>;
        pending.reject(
          new SdkError(
            typeof inner.code === 'string'
              ? inner.code
              : typeof failure.code === 'string'
                ? failure.code
                : 'SDK_REQUEST_FAILED',
            typeof inner.message === 'string'
              ? inner.message
              : typeof failure.message === 'string'
                ? failure.message
                : undefined,
            typeof failure.source === 'string'
              ? failure.source
              : typeof inner.domain === 'string'
                ? inner.domain
                : typeof failure.domain === 'string'
                  ? failure.domain
                  : undefined,
          ),
        );
      }
      return;
    }
    if (type === 'subscription-event') {
      const subscriptionId = frame.subscriptionId;
      const event = frame.event;
      if (typeof subscriptionId !== 'string' || !event || typeof event !== 'object') {
        throw new SdkError('SDK_FRAME_INVALID');
      }
      this.subscriptions.get(subscriptionId)?.onEvent(event as Record<string, unknown>);
      this.autoAck(subscriptionId, event as Record<string, unknown>);
      return;
    }
    if (type === 'subscription-closed') {
      const subscriptionId = frame.subscriptionId;
      if (typeof subscriptionId === 'string') this.subscriptions.delete(subscriptionId);
      return;
    }
    // 未知帧忽略（向前兼容）
  }

  /**
   * 事件自动 ack（服务端按 streamId/sequence 管理水位）
   * @param subscriptionId - 订阅 id
   * @param event - 事件
   */
  private autoAck(subscriptionId: string, event: Record<string, unknown>): void {
    // 事件外壳带 streamId + sequence；批次在 event.payload 内（payload.lastSequence 为批次水位）
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const streamId = event.streamId;
    const sequence =
      typeof event.sequence === 'number'
        ? event.sequence
        : typeof payload.lastSequence === 'number'
          ? payload.lastSequence
          : undefined;
    if (typeof streamId !== 'string' || typeof sequence !== 'number') return;
    try {
      this.send({
        type: 'ack',
        requestId: randomUUID(),
        subscriptionId,
        streamId,
        sequence,
      });
    } catch {
      // 已断连时由 close 流程统一处理
    }
  }

  /**
   * 发送帧（补充 protocol）
   * @param frame - 除 protocol 外的帧字段
   */
  private send(frame: Record<string, unknown>): void {
    if (!this.socket || this.socket.destroyed) throw new SdkError('SDK_CONNECTION_CLOSED');
    this.socket.write(encodeFrame({ protocol: SDK_PROTOCOL, ...frame }));
  }

  /**
   * 调用一个方法
   * @param method - 方法名
   * @param input - 入参
   * @param options - 超时与取消
   * @returns 方法结果
   */
  async invoke<T>(method: string, input: unknown, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    return this.request<T>('invoke', method, input, options);
  }

  /**
   * 发送 invoke/subscribe 请求并等待 result 帧
   * @param frameType - 帧类型
   * @param method - 方法名
   * @param input - 入参
   * @param options - 超时与取消
   * @returns result.value
   */
  private request<T>(
    frameType: 'invoke' | 'subscribe',
    method: string,
    input: unknown,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    if (!this.connected) throw new SdkError('SDK_NOT_CONNECTED');
    const requestId = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(requestId);
        if (!pending) return;
        this.pending.delete(requestId);
        try {
          this.send({ type: 'cancel', requestId });
        } catch {
          // socket 已关闭
        }
        reject(new SdkError('SDK_REQUEST_TIMEOUT'));
      }, options.timeoutMs ?? this.invokeTimeoutMs);
      timer.unref?.();
      const onAbort = (): void => {
        const pending = this.pending.get(requestId);
        if (!pending) return;
        this.pending.delete(requestId);
        clearTimeout(pending.timer);
        try {
          this.send({ type: 'cancel', requestId });
        } catch {
          // 忽略
        }
        reject(new SdkError('APPLICATION_CANCELLED'));
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) {
        clearTimeout(timer);
        reject(new SdkError('APPLICATION_CANCELLED'));
        return;
      }
      this.pending.set(requestId, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        cleanup: () => options.signal?.removeEventListener('abort', onAbort),
      });
      try {
        this.send({ type: frameType, requestId, method, input });
      } catch (err) {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new SdkError('SDK_CONNECTION_CLOSED'));
      }
    });
  }

  /**
   * 订阅一个方法的事件流
   * @param method - 订阅方法名
   * @param input - 入参
   * @param onEvent - 事件回调
   * @returns 订阅句柄
   */
  async subscribe<T extends Record<string, unknown>>(
    method: string,
    input: unknown,
    onEvent: (event: T) => void,
  ): Promise<SubscriptionHandle> {
    const value = await this.request<Record<string, unknown>>('subscribe', method, input);
    const lease = value?.lease as Record<string, unknown> | undefined;
    const subscriptionId =
      typeof lease?.subscriptionId === 'string'
        ? lease.subscriptionId
        : typeof value?.subscriptionId === 'string'
          ? value.subscriptionId
          : '';
    if (!subscriptionId) throw new SdkError('SDK_FRAME_INVALID', 'missing subscriptionId');
    this.subscriptions.set(subscriptionId, {
      subscriptionId,
      onEvent: onEvent as (event: Record<string, unknown>) => void,
    });
    return {
      subscriptionId,
      release: async (): Promise<void> => {
        this.subscriptions.delete(subscriptionId);
        if (!this.socket || this.socket.destroyed) return;
        try {
          this.send({ type: 'release', requestId: randomUUID(), subscriptionId });
        } catch {
          // 断连后无需释放
        }
      },
    };
  }

  /**
   * socket 关闭/错误：拒绝全部 pending 与握手
   */
  private onSocketClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.authenticated = false;
    this.subscriptions.clear();
    const error = new SdkError('SDK_CONNECTION_CLOSED');
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.cleanup?.();
      pending.reject(error);
    }
    this.pending.clear();
    const handshake = this.handshake;
    if (handshake) {
      clearTimeout(handshake.timer);
      this.handshake = undefined;
      handshake.reject(error);
    }
  }

  /** 强制销毁 socket */
  private destroy(): void {
    try {
      this.socket?.destroy();
    } catch {
      // 忽略
    }
    this.onSocketClosed();
  }

  /**
   * 优雅关闭：发送 close 帧后销毁；未完成的请求统一以 SDK_CONNECTION_CLOSED 拒绝
   */
  async close(): Promise<void> {
    if (this.closed) return;
    try {
      this.send({ type: 'close' });
    } catch {
      // 已断开
    }
    this.destroy();
  }
}
