/**
 * Application SDK 客户端测试：帧编解码、凭据校验、握手、请求/订阅、断连
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ApplicationSdk,
  encodeClientProof,
  encodeFrame,
  FrameDecoder,
  loadCredential,
  loadEndpoint,
  MAX_FRAME_BYTES,
  SdkError,
} from '../../src/adapters/qoder-desktop/sdk.js';
import { qoderCnProfile } from '../../src/adapters/qoder-desktop/profiles/qoder-cn.js';
import { MockSdkServer } from '../helpers/mock-sdk-server.js';

let dir = '';
let server: MockSdkServer | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-sdk-test-'));
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('帧编解码', () => {
  it('正常往返', () => {
    const decoder = new FrameDecoder();
    const frames = decoder.accept(encodeFrame({ protocol: 'p', type: 'hello' }));
    expect(frames).toEqual([{ protocol: 'p', type: 'hello' }]);
  });

  it('半帧拼接与多帧切分', () => {
    const a = encodeFrame({ protocol: 'p', n: 1 });
    const b = encodeFrame({ protocol: 'p', n: 2 });
    const merged = Buffer.concat([a, b]);
    const decoder = new FrameDecoder();
    expect(decoder.accept(merged.subarray(0, 3))).toEqual([]);
    const out = decoder.accept(merged.subarray(3));
    expect(out).toEqual([
      { protocol: 'p', n: 1 },
      { protocol: 'p', n: 2 },
    ]);
  });

  it('超限长度直接报错', () => {
    const bad = Buffer.alloc(8);
    bad.writeUInt32LE(MAX_FRAME_BYTES + 1, 0);
    expect(() => new FrameDecoder().accept(bad)).toThrow(SdkError);
  });

  it('非法 JSON 抛错', () => {
    const payload = Buffer.from('not-json');
    const frame = Buffer.alloc(4 + payload.length);
    frame.writeUInt32LE(payload.length, 0);
    payload.copy(frame, 4);
    expect(() => new FrameDecoder().accept(frame)).toThrow();
  });
});

describe('凭据加载', () => {
  const writeCred = (mode: number, mutate?: (json: Record<string, unknown>) => void): string => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const json: Record<string, unknown> = {
      schemaVersion: 1,
      client: { id: 'x', name: 'n', version: '1' },
      endpointFile: path.join(dir, 'ep.json'),
      privateKeyPkcs8Pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    };
    mutate?.(json);
    const file = path.join(dir, `cred-${Date.now()}-${Math.random()}.json`);
    fs.writeFileSync(file, JSON.stringify(json), { mode });
    return file;
  };

  it('合法凭据返回公钥', () => {
    const loaded = loadCredential(writeCred(0o600));
    expect(loaded.publicKeyB64.length).toBeGreaterThan(10);
    expect(loaded.credential.client.id).toBe('x');
  });

  it('schema/字段缺失/私钥格式错误均报错', () => {
    const badSchema = writeCred(0o600, (json) => {
      json.schemaVersion = 2;
    });
    expect(() => loadCredential(badSchema)).toThrow(/SDK_CREDENTIAL_INVALID/);
    const badClient = writeCred(0o600, (json) => {
      delete json.client;
    });
    expect(() => loadCredential(badClient)).toThrow(/SDK_CREDENTIAL_INVALID/);
    const badEndpoint = writeCred(0o600, (json) => {
      json.endpointFile = '';
    });
    expect(() => loadCredential(badEndpoint)).toThrow(/SDK_FIELD_INVALID/);
    const badPem = writeCred(0o600, (json) => {
      json.privateKeyPkcs8Pem = '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----';
    });
    expect(() => loadCredential(badPem)).toThrow(/SDK_CREDENTIAL_INVALID/);
  });

  it('权限过宽报错', () => {
    expect(() => loadCredential(writeCred(0o644))).toThrow(/SDK_CREDENTIAL/);
  });

  it('缺失文件报错', () => {
    expect(() => loadCredential(path.join(dir, 'nope.json'))).toThrow(/SDK_CREDENTIAL_MISSING/);
  });

  it('非 ed25519 私钥报错', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const file = path.join(dir, 'rsa.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        client: { id: 'x', name: 'n', version: '1' },
        endpointFile: path.join(dir, 'ep.json'),
        privateKeyPkcs8Pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
      { mode: 0o600 },
    );
    expect(() => loadCredential(file)).toThrow(/SDK_CREDENTIAL_INVALID/);
  });

  it('符号链接报错', () => {
    if (process.platform === 'win32') return;
    const target = writeCred(0o600);
    const link = path.join(dir, 'link.json');
    fs.symlinkSync(target, link);
    expect(() => loadCredential(link)).toThrow(/SDK_CREDENTIAL_INVALID/);
  });
});

describe('endpoint 加载', () => {
  const writeEndpoint = (json: unknown): string => {
    const file = path.join(dir, `ep-${Date.now()}-${Math.random()}.json`);
    fs.writeFileSync(file, JSON.stringify(json));
    return file;
  };

  it('合法 endpoint（unix）', () => {
    const ep = loadEndpoint(
      writeEndpoint({
        schemaVersion: 1,
        protocol: 'qoder.application-sdk.v1',
        serverInstanceId: 's',
        address: { transport: 'unix', path: '/tmp/x.sock' },
        pid: 1,
      }),
    );
    expect(ep.address).toEqual({ transport: 'unix', path: '/tmp/x.sock' });
  });

  it('schemaVersion 非法与缺 pid 的处理', () => {
    expect(() =>
      loadEndpoint(
        writeEndpoint({
          schemaVersion: 2,
          protocol: 'qoder.application-sdk.v1',
          serverInstanceId: 's',
          address: { transport: 'unix', path: '/tmp/x.sock' },
          pid: 1,
        }),
      ),
    ).toThrow(/SDK_ENDPOINT_INVALID/);
    const ep = loadEndpoint(
      writeEndpoint({
        schemaVersion: 1,
        protocol: 'qoder.application-sdk.v1',
        serverInstanceId: 's',
        address: { transport: 'named-pipe', path: '\\\\.\\pipe\\qwb-test' },
      }),
    );
    expect(ep.pid).toBe(0);
  });

  it('缺失/协议不符/地址非法分别报错', () => {
    expect(() => loadEndpoint(path.join(dir, 'nope.json'))).toThrow(/SDK_ENDPOINT_STALE/);
    expect(() =>
      loadEndpoint(writeEndpoint({ schemaVersion: 1, protocol: 'x', serverInstanceId: 's', address: {}, pid: 1 })),
    ).toThrow(/SDK_ENDPOINT_INVALID/);
    expect(() =>
      loadEndpoint(
        writeEndpoint({
          schemaVersion: 1,
          protocol: 'qoder.application-sdk.v1',
          serverInstanceId: 's',
          address: { transport: 'bogus', path: 'x' },
          pid: 1,
        }),
      ),
    ).toThrow(/SDK_ENDPOINT_INVALID/);
    expect(() =>
      loadEndpoint(writeEndpoint({ schemaVersion: 1, protocol: 'qoder.application-sdk.v1', serverInstanceId: 's', pid: 1 })),
    ).toThrow(/SDK_ENDPOINT_INVALID/);
  });
});

describe('endpoint 文件防御', () => {
  it('非法 JSON / 超大 / 符号链接被拒绝', () => {
    const bad = path.join(dir, 'bad-ep.json');
    fs.writeFileSync(bad, '{oops');
    expect(() => loadEndpoint(bad)).toThrow(/SDK_ENDPOINT_INVALID/);
    const big = path.join(dir, 'big-ep.json');
    fs.writeFileSync(big, 'x'.repeat(70 * 1024));
    expect(() => loadEndpoint(big)).toThrow(/SDK_ENDPOINT_INVALID/);
    if (process.platform !== 'win32') {
      const link = path.join(dir, 'link-ep.json');
      fs.symlinkSync(bad, link);
      expect(() => loadEndpoint(link)).toThrow(/SDK_ENDPOINT_INVALID/);
    }
  });
});

describe('凭据文件防御', () => {
  it('超大凭据被拒绝', () => {
    const file = path.join(dir, 'huge.json');
    fs.writeFileSync(file, 'x'.repeat(20 * 1024), { mode: 0o600 });
    expect(() => loadCredential(file)).toThrow(/SDK_CREDENTIAL_INVALID/);
  });
});

describe('连接与协议防御', () => {
  it('socket 路径不存在映射为 DESKTOP_OFFLINE', async () => {
    const endpointFile = path.join(dir, 'ghost-ep.json');
    fs.writeFileSync(
      endpointFile,
      JSON.stringify({
        schemaVersion: 1,
        protocol: 'qoder.application-sdk.v1',
        serverInstanceId: 's',
        address: { transport: 'unix', path: path.join(dir, 'ghost.sock') },
        pid: 1,
      }),
    );
    const { privateKey } = generateKeyPairSync('ed25519');
    const credentialFile = path.join(dir, 'ghost-cred.json');
    fs.writeFileSync(
      credentialFile,
      JSON.stringify({
        schemaVersion: 1,
        client: { id: 'c', name: 'n', version: '1' },
        endpointFile,
        privateKeyPkcs8Pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
      { mode: 0o600 },
    );
    await expect(
      ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 500 }),
    ).rejects.toMatchObject({ code: 'DESKTOP_OFFLINE' });
  });

  it('重复 challenge 视为握手非法', async () => {
    const net = await import('node:net');
    const sock = path.join(dir, 'dup.sock');
    const { encodeFrame, FrameDecoder } = await import('../../src/adapters/qoder-desktop/sdk.js');
    const raw = net.createServer((socket) => {
      const decoder = new FrameDecoder();
      socket.on('data', (chunk: Buffer) => {
        for (const frame of decoder.accept(chunk)) {
          const type = frame.type;
          if (type === 'hello') {
            socket.write(encodeFrame({ protocol: 'qoder.application-sdk.v1', type: 'hello-challenge', nonce: 'n1' }));
          } else if (type === 'hello-proof') {
            socket.write(encodeFrame({ protocol: 'qoder.application-sdk.v1', type: 'hello-challenge', nonce: 'n2' }));
          }
        }
      });
    });
    await new Promise<void>((resolve) => raw.listen(sock, resolve));
    const endpointFile = path.join(dir, 'dup-ep.json');
    fs.writeFileSync(
      endpointFile,
      JSON.stringify({
        schemaVersion: 1,
        protocol: 'qoder.application-sdk.v1',
        serverInstanceId: 's',
        address: { transport: 'unix', path: sock },
        pid: 1,
      }),
    );
    const { privateKey } = generateKeyPairSync('ed25519');
    const credentialFile = path.join(dir, 'dup-cred.json');
    fs.writeFileSync(
      credentialFile,
      JSON.stringify({
        schemaVersion: 1,
        client: { id: 'c', name: 'n', version: '1' },
        endpointFile,
        privateKeyPkcs8Pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
      { mode: 0o600 },
    );
    await expect(
      ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 500 }),
    ).rejects.toBeTruthy();
    raw.close();
  });

  it('畸形订阅事件触发断连并拒绝后续请求', async () => {
    server = await MockSdkServer.start({ emitMalformedEvent: true });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    await sdk.subscribe('chatSessions.watchMessages', {}, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sdk.connected).toBe(false);
    await expect(sdk.invoke('chatSessions.list', {})).rejects.toBeTruthy();
  });

  it('socket 已被销毁时发送失败路径', async () => {
    server = await MockSdkServer.start();
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    (sdk as unknown as { socket?: { destroy: () => void } }).socket?.destroy();
    await expect(sdk.invoke('chatSessions.list', {})).rejects.toBeTruthy();
  });
});

describe('握手', () => {
  it('完成握手并拿到 descriptor，proof 载荷与约定一致', async () => {
    server = await MockSdkServer.start();
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    expect(sdk.descriptor.endpointId).toBe('ep-test-1');
    expect(sdk.connected).toBe(true);
    const hello = server.frames.find((frame) => frame.type === 'hello');
    expect(hello?.sdkVersion).toBe(qoderCnProfile.sdkVersion);
    expect(hello?.expectedServerInstanceId).toBe(server.serverInstanceId);
    const proof = server.frames.find((frame) => frame.type === 'hello-proof');
    expect(typeof proof?.signature).toBe('string');
    await sdk.close();
  });

  it('未授权返回 SDK_CLIENT_UNAUTHORIZED', async () => {
    server = await MockSdkServer.start({ authorized: false });
    const credentialFile = server.writeCredential();
    await expect(
      ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 }),
    ).rejects.toMatchObject({ code: 'SDK_CLIENT_UNAUTHORIZED' });
  });

  it('descriptor 的 protocolVersion 兼容对象形态（真实桌面）', async () => {
    server = await MockSdkServer.start({
      descriptor: { endpointId: 'ep-obj', productId: 'qoder-cn', protocolVersion: { major: 1, minor: 0 } },
    });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    expect(sdk.descriptor.protocolVersion).toBe('1.0');
    await sdk.close();
  });

  it('descriptor 缺字段时拒绝而不是挂起', async () => {
    server = await MockSdkServer.start({
      descriptor: { endpointId: '', productId: 'qoder-cn', protocolVersion: '1' },
    });
    const credentialFile = server.writeCredential();
    await expect(
      Promise.race([
        ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('hang')), 1_500)),
      ]),
    ).rejects.toBeTruthy();
  });

  it('握手超时（服务端沉默）', async () => {
    const net = await import('node:net');
    const silentPath = path.join(dir, 'silent.sock');
    const silent = net.createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(silentPath, resolve));
    const endpointFile = path.join(dir, 'silent-ep.json');
    fs.writeFileSync(
      endpointFile,
      JSON.stringify({
        schemaVersion: 1,
        protocol: 'qoder.application-sdk.v1',
        serverInstanceId: 's',
        address: { transport: 'unix', path: silentPath },
        pid: 1,
      }),
    );
    const { privateKey } = generateKeyPairSync('ed25519');
    const credentialFile = path.join(dir, 'silent-cred.json');
    fs.writeFileSync(
      credentialFile,
      JSON.stringify({
        schemaVersion: 1,
        client: { id: 'c', name: 'n', version: '1' },
        endpointFile,
        privateKeyPkcs8Pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
      { mode: 0o600 },
    );
    await expect(
      ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 80 }),
    ).rejects.toMatchObject({ code: 'SDK_HANDSHAKE_TIMEOUT' });
    (silent as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    silent.close();
  });

  it('proof 载荷编码稳定', () => {
    const payload = encodeClientProof({ serverInstanceId: 's', nonce: 'n', clientId: 'c', publicKey: 'k' });
    expect(payload.toString('utf8')).toBe(
      JSON.stringify(['qoder.application-sdk.v1/client-proof', 's', 'n', 'c', 'k']),
    );
  });
});

describe('请求与订阅', () => {
  it('invoke 成功与失败解包', async () => {
    server = await MockSdkServer.start({
      handlers: {
        'chatSessions.list': () => ({ items: [{ title: 'x' }] }),
        'chatSessions.interrupt': () => {
          throw Object.assign(new Error('boom'), { code: 'APPLICATION_PERMISSION_DENIED' });
        },
      },
    });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    await expect(sdk.invoke('chatSessions.list', {})).resolves.toEqual({ items: [{ title: 'x' }] });
    await expect(sdk.invoke('chatSessions.interrupt', {})).rejects.toMatchObject({
      code: 'APPLICATION_PERMISSION_DENIED',
    });
    await sdk.close();
  });

  it('invoke 超时发送 cancel 帧', async () => {
    server = await MockSdkServer.start({
      handlers: {
        'chatSessions.readControl': () => new Promise(() => undefined),
      },
    });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    await expect(sdk.invoke('chatSessions.readControl', {}, { timeoutMs: 80 })).rejects.toMatchObject({
      code: 'SDK_REQUEST_TIMEOUT',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.frames.some((frame) => frame.type === 'cancel')).toBe(true);
    await sdk.close();
  });

  it('订阅事件自动 ack，release 后不再接收', async () => {
    let emitted = false;
    server = await MockSdkServer.start({
      subscribeHandlers: {
        'chatSessions.watchMessages': (_input, ctx) => {
          emitted = true;
          setTimeout(() => {
            ctx.emit({ type: 'batch', streamId: 's1', firstSequence: 1, lastSequence: 1, events: [] });
          }, 10);
        },
      },
    });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    const events: Array<Record<string, unknown>> = [];
    const handle = await sdk.subscribe('chatSessions.watchMessages', {}, (event) => {
      events.push(event);
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(emitted).toBe(true);
    expect(events.length).toBe(1);
    expect(server.acks.length).toBeGreaterThan(0);
    await handle.release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.releases.length).toBe(1);
    await sdk.close();
  });

  it('invoke 中止触发 cancel 帧', async () => {
    server = await MockSdkServer.start({
      handlers: { 'chatSessions.readControl': () => new Promise(() => undefined) },
    });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    const controller = new AbortController();
    const pending = sdk.invoke('chatSessions.readControl', {}, { signal: controller.signal, timeoutMs: 5_000 });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ code: 'APPLICATION_CANCELLED' });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(server.frames.some((frame) => frame.type === 'cancel')).toBe(true);
    await sdk.close();
  });

  it('订阅结果缺少 lease 时报错', async () => {
    server = await MockSdkServer.start({ subscribeWithoutLease: true });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    await expect(sdk.subscribe('chatSessions.watchMessages', {}, () => undefined)).rejects.toMatchObject({
      code: 'SDK_FRAME_INVALID',
    });
    await sdk.close();
    await sdk.close();
  });

  it('close 会拒绝未完成请求，订阅 release 在断开后静默', async () => {
    server = await MockSdkServer.start({
      handlers: { 'chatSessions.readControl': () => new Promise(() => undefined) },
      subscribeHandlers: { 'chatSessions.watchMessages': () => undefined },
    });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    const handle = await sdk.subscribe('chatSessions.watchMessages', {}, () => undefined);
    const pending = sdk.invoke('chatSessions.readControl', {}, { timeoutMs: 5_000 });
    await sdk.close();
    await expect(pending).rejects.toMatchObject({ code: 'SDK_CONNECTION_CLOSED' });
    await expect(handle.release()).resolves.toBeUndefined();
  });

  it('socket 关闭时拒绝 pending', async () => {
    server = await MockSdkServer.start({
      handlers: {
        'chatSessions.readControl': () => new Promise(() => undefined),
      },
    });
    const credentialFile = server.writeCredential();
    const sdk = await ApplicationSdk.connect({ credentialFile, profile: qoderCnProfile, handshakeTimeoutMs: 2_000 });
    const pending = sdk.invoke('chatSessions.readControl', {}, { timeoutMs: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await server.stop();
    server = undefined;
    await expect(pending).rejects.toMatchObject({ code: 'SDK_CONNECTION_CLOSED' });
  });
});
