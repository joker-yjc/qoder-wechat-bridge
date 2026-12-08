/**
 * Mock Application SDK server：unix socket + 握手校验 + 脚本化方法/订阅
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from 'node:crypto';
import { encodeFrame, FrameDecoder, SDK_PROTOCOL } from '../../src/adapters/qoder-desktop/sdk.js';
import { qoderCnProfile } from '../../src/adapters/qoder-desktop/profiles/qoder-cn.js';

/** 方法处理器 */
export type MockHandler = (
  input: Record<string, unknown>,
  ctx: MockServerContext,
) => unknown | Promise<unknown>;

/** 订阅处理器 */
export type MockSubscribeHandler = (
  input: Record<string, unknown>,
  ctx: MockServerContext & { emit: (event: Record<string, unknown>) => void },
) => unknown | Promise<unknown>;

/** 服务端上下文 */
export interface MockServerContext {
  sockets: net.Socket[];
  /** 记录收到的全部帧 */
  frames: Array<Record<string, unknown>>;
  /** 记录 ack */
  acks: Array<Record<string, unknown>>;
  /** 记录 release */
  releases: Array<Record<string, unknown>>;
}

/** 启动选项 */
export interface MockServerOptions {
  handlers?: Record<string, MockHandler>;
  subscribeHandlers?: Record<string, MockSubscribeHandler>;
  /** false 时握手返回 SDK_CLIENT_UNAUTHORIZED */
  authorized?: boolean;
  /** true 时订阅结果不带 lease（用于校验客户端防御） */
  subscribeWithoutLease?: boolean;
  /** true 时在订阅建立后发送畸形事件帧（用于校验客户端断连防御） */
  emitMalformedEvent?: boolean;
  descriptor?: { endpointId: string; productId: string; protocolVersion: unknown };
}

/**
 * Mock 服务端实例
 */
export class MockSdkServer {
  readonly frames: Array<Record<string, unknown>> = [];
  readonly acks: Array<Record<string, unknown>> = [];
  readonly releases: Array<Record<string, unknown>> = [];
  readonly sockets: net.Socket[] = [];
  readonly serverInstanceId = randomUUID();
  descriptor: { endpointId: string; productId: string; protocolVersion: unknown };

  private socket!: net.Socket.Server;
  private dir!: string;
  private socketPath!: string;

  private constructor(private readonly options: MockServerOptions) {
    this.descriptor = options.descriptor ?? {
      endpointId: 'ep-test-1',
      productId: 'qoder-cn',
      protocolVersion: { major: 1, minor: 0 },
    };
  }

  /** 启动服务并返回实例 */
  static async start(options: MockServerOptions = {}): Promise<MockSdkServer> {
    const server = new MockSdkServer(options);
    await server.listen();
    return server;
  }

  private async listen(): Promise<void> {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-sdk-'));
    this.socketPath = path.join(this.dir, 'sdk.sock');
    this.socket = net.createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.listen(this.socketPath, () => resolve());
    });
  }

  /**
   * 写一份测试凭据（0600），供客户端连接
   * @param client - client 信息
   * @returns 凭据文件路径
   */
  writeCredential(client = { id: 'bridge-test', name: 'Qoder WeChat Bridge', version: '0.0.1' }): string {
    const { privateKey } = generateKeyPairSync('ed25519');
    const endpointFile = path.join(this.dir, 'application-sdk.json');
    fs.writeFileSync(
      endpointFile,
      JSON.stringify({
        schemaVersion: 1,
        protocol: SDK_PROTOCOL,
        serverInstanceId: this.serverInstanceId,
        address: {
          transport: process.platform === 'win32' ? 'named-pipe' : 'unix',
          path: this.socketPath,
        },
        pid: process.pid,
      }),
    );
    const credentialFile = path.join(this.dir, 'credential.json');
    fs.writeFileSync(
      credentialFile,
      JSON.stringify({
        schemaVersion: 1,
        client,
        endpointFile,
        privateKeyPkcs8Pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      }),
      { mode: 0o600 },
    );
    return credentialFile;
  }

  /** 关闭服务并清理临时目录 */
  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.socket.close(() => resolve()));
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  private accept(socket: net.Socket): void {
    this.sockets.push(socket);
    const decoder = new FrameDecoder();
    let phase: 'waiting-hello' | 'waiting-proof' | 'authenticated' = 'waiting-hello';
    let nonce = '';
    let client: { id: string; name: string; version: string } | undefined;
    let publicKey = '';
    const subscriptions = new Map<string, { emit: (event: Record<string, unknown>) => void }>();
    const send = (frame: Record<string, unknown>): void => {
      socket.write(encodeFrame({ protocol: SDK_PROTOCOL, ...frame }));
    };
    const ctx: MockServerContext = {
      sockets: this.sockets,
      frames: this.frames,
      acks: this.acks,
      releases: this.releases,
    };
    socket.on('data', (chunk: Buffer) => {
      for (const frame of decoder.accept(chunk)) {
        this.frames.push(frame);
        const type = frame.type;
        if (type === 'hello') {
          client = frame.client as { id: string; name: string; version: string };
          publicKey = String((frame.credential as Record<string, unknown>)?.publicKey ?? '');
          nonce = randomBytes(32).toString('base64url');
          phase = 'waiting-proof';
          send({ type: 'hello-challenge', nonce });
          continue;
        }
        if (type === 'hello-proof') {
          if (phase !== 'waiting-proof' || !client) {
            send({ type: 'hello-result', ok: false, error: { code: 'SDK_HANDSHAKE_INVALID' } });
            continue;
          }
          const signature = Buffer.from(String(frame.signature ?? ''), 'base64url');
          const key = Buffer.from(publicKey, 'base64url');
          const payload = Buffer.from(
            JSON.stringify([`${SDK_PROTOCOL}/client-proof`, this.serverInstanceId, nonce, client.id, publicKey]),
            'utf8',
          );
          const okSignature = verify(
            null,
            payload,
            createPublicKey({ key, format: 'der', type: 'spki' }),
            signature,
          );
          if (!okSignature) {
            send({ type: 'hello-result', ok: false, error: { code: 'SDK_HANDSHAKE_INVALID' } });
            continue;
          }
          if (this.options.authorized === false) {
            send({ type: 'hello-result', ok: false, error: { code: 'SDK_CLIENT_UNAUTHORIZED' } });
            continue;
          }
          phase = 'authenticated';
          send({ type: 'hello-result', ok: true, serverInstanceId: this.serverInstanceId, descriptor: this.descriptor });
          continue;
        }
        if (type === 'invoke') {
          void this.handleInvoke(send, String(frame.requestId), String(frame.method), (frame.input ?? {}) as Record<string, unknown>, ctx);
          continue;
        }
        if (type === 'subscribe') {
          void this.handleSubscribe(send, String(frame.requestId), String(frame.method), (frame.input ?? {}) as Record<string, unknown>, ctx, subscriptions);
          continue;
        }
        if (type === 'ack') {
          this.acks.push(frame);
          send({ type: 'result', requestId: frame.requestId, result: { ok: true, value: {} } });
          continue;
        }
        if (type === 'release') {
          this.releases.push(frame);
          subscriptions.delete(String(frame.subscriptionId));
          send({ type: 'result', requestId: frame.requestId, result: { ok: true, value: {} } });
          continue;
        }
        if (type === 'cancel') {
          send({ type: 'result', requestId: frame.requestId, result: { ok: true, value: {} } });
          continue;
        }
        // close 等帧忽略
      }
    });
    socket.on('error', () => undefined);
  }

  private async handleInvoke(
    send: (frame: Record<string, unknown>) => void,
    requestId: string,
    method: string,
    input: Record<string, unknown>,
    ctx: MockServerContext,
  ): Promise<void> {
    const handler = this.options.handlers?.[method];
    try {
      const value = handler ? await handler(input, ctx) : {};
      send({ type: 'result', requestId, result: { ok: true, value } });
    } catch (err) {
      const failure = err as { code?: string; message?: string; source?: string };
      send({
        type: 'result',
        requestId,
        result: {
          ok: false,
          // 与服务端真实形态一致：failure:{ source, error:{ code, domain, recoverable, message? } }
          failure: {
            source: failure.source ?? 'application',
            error: {
              domain: failure.source ?? 'application',
              code: failure.code ?? 'APPLICATION_INTERNAL',
              recoverable: true,
              message: failure.message ?? 'mock failure',
            },
          },
        },
      });
    }
  }

  private async handleSubscribe(
    send: (frame: Record<string, unknown>) => void,
    requestId: string,
    method: string,
    input: Record<string, unknown>,
    ctx: MockServerContext,
    subscriptions: Map<string, { emit: (event: Record<string, unknown>) => void }>,
  ): Promise<void> {
    const subscriptionId = `sub-${randomUUID()}`;
    let sequence = 0;
    const emit = (payload: Record<string, unknown>): void => {
      sequence += 1;
      // 与真实桌面一致：外壳带 streamId/sequence/cursor，批次放在 payload
      send({
        type: 'subscription-event',
        subscriptionId,
        event: {
          subscriptionId,
          streamId: 'evt-stream',
          sequence,
          cursor: `event:${sequence}`,
          payload,
        },
      });
    };
    subscriptions.set(subscriptionId, { emit });
    send({
      type: 'result',
      requestId,
      result: {
        ok: true,
        value: this.options.subscribeWithoutLease
          ? {}
          : { lease: { subscriptionId }, cursor: '0', snapshot: { messageStream: { streamId: 's1', sequence: 0 } } },
      },
    });
    if (this.options.emitMalformedEvent) {
      send({ type: 'subscription-event', subscriptionId });
      return;
    }
    const handler = this.options.subscribeHandlers?.[method];
    if (handler) void handler(input, { ...ctx, emit });
  }
}
