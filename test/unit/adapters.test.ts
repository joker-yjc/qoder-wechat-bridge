/**
 * 适配器注册表与服务注入测试
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBridgeRuntime } from '../../src/bridge/service.js';
import { resolveAdapter } from '../../src/adapters/registry.js';
import { createQoderCliAdapter } from '../../src/adapters/qoder-cli.js';
import type { AgentAdapter } from '../../src/adapters/types.js';
import { DEFAULT_STATE } from '../../src/config.js';
import { makeConfig } from '../helpers/make-config.js';

let root = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-adapter-'));
  process.env.QWB_CONFIG_DIR = path.join(root, 'config');
  process.env.QWB_STATE_DIR = path.join(root, 'state');
  fs.mkdirSync(process.env.QWB_CONFIG_DIR, { recursive: true });
  fs.mkdirSync(process.env.QWB_STATE_DIR, { recursive: true });
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('QWB_') || key === 'QODER_SDK_CREDENTIAL_FILE') delete process.env[key];
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('resolveAdapter', () => {
  it('默认解析为 qoder-cli（auto 且无凭据 env）', async () => {
    const resolved = await resolveAdapter(makeConfig());
    expect(resolved.backend).toBe('cli');
    expect(resolved.adapter.id).toBe('qoder-cli');
  });

  it('显式 cli 优先于凭据 env', async () => {
    process.env.QODER_SDK_CREDENTIAL_FILE = '/tmp/cred.json';
    const resolved = await resolveAdapter(makeConfig({ backend: 'cli' }));
    expect(resolved.backend).toBe('cli');
  });

  it('desktop 解析成功（显式凭据路径，延迟连接）', async () => {
    const resolved = await resolveAdapter(
      makeConfig({ backend: 'desktop', desktop: { credentialFile: path.join(root, 'cred.json') } }),
      { desktop: { env: {}, home: path.join(root, 'nohome'), platform: 'linux' } },
    );
    expect(resolved.backend).toBe('desktop');
    expect(resolved.adapter.id).toBe('qoder-desktop');
  });

  it('desktop 无凭据时报 PLUGIN_SDK_CREDENTIAL_MISSING', async () => {
    await expect(
      resolveAdapter(makeConfig({ backend: 'desktop' }), {
        desktop: { env: {}, home: path.join(root, 'nohome'), platform: 'linux' },
      }),
    ).rejects.toMatchObject({ code: 'PLUGIN_SDK_CREDENTIAL_MISSING' });
  });
});

describe('qoder-cli 适配器', () => {
  it('能力位与输入映射正确', async () => {
    const runFn = vi.fn(async () => ({ ok: true, text: 'r', sessionId: 's1', durationMs: 1 }));
    const adapter = createQoderCliAdapter(
      makeConfig({ cli: { bin: 'qoderclicn', permissionMode: 'auto', model: 'm1', timeoutMs: 1234 } }),
      runFn as never,
    );
    expect(adapter.capabilities).toEqual({
      modelSwitch: 'invocation',
      sessionBinding: false,
      interrupt: true,
      attachments: true,
      workingDirectory: true,
    });
    await adapter.run({ prompt: 'hi', taskId: 't1' });
    expect(runFn).toHaveBeenCalledWith(
      expect.objectContaining({ bin: 'qoderclicn', permissionMode: 'auto', model: 'm1', timeoutMs: 1234 }),
    );
    // 配置了 cwd 时透传工作目录分支
    const withCwd = createQoderCliAdapter(makeConfig({ cli: { cwd: '/work' } }), runFn as never);
    await withCwd.run({ prompt: 'hi', taskId: 't2' });
    expect(runFn).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/work' }));
  });
});

describe('service 适配器注入', () => {
  /** 造 fake 适配器 */
  function fakeAdapter(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
    return {
      id: 'fake-agent',
      capabilities: {
        modelSwitch: 'message',
        sessionBinding: true,
        interrupt: true,
        attachments: true,
        workingDirectory: false,
      },
      run: vi.fn(async () => ({
        ok: true,
        text: 'reply',
        sessionId: 'sess-1',
        authorityEndpointId: 'ep-1',
        durationMs: 1,
      })),
      ...overrides,
    };
  }

  /** 造运行时 */
  function makeRuntime(adapter: AgentAdapter) {
    const state = structuredClone(DEFAULT_STATE);
    const sent: string[] = [];
    const runtime = createBridgeRuntime(makeConfig(), state, {
      adapter,
      sendText: vi.fn(async ({ text }: { text: string }) => {
        sent.push(text);
        return { ret: 0, message_id: `m-${sent.length}` };
      }) as never,
      getTypingTicket: vi.fn(async () => ''),
      sendTyping: vi.fn(async () => undefined),
      takePending: vi.fn(() => []),
      loadPersona: vi.fn(() => ''),
      listModels: vi.fn(() => []),
      downloadItemMedia: vi.fn(async () => null),
    });
    return { runtime, state, sent };
  }

  it('经适配器执行并记录 adapter 字段', async () => {
    const adapter = fakeAdapter();
    const { runtime, state } = makeRuntime(adapter);
    await runtime.processTask('u', 'hello', 'ctx', [], 'task-1');
    expect(adapter.run).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'hello', taskId: 'task-1', sessionId: undefined }),
    );
    expect(state.sessions.u).toMatchObject({
      sessionId: 'sess-1',
      adapter: 'fake-agent',
      authorityEndpointId: 'ep-1',
    });
    expect(state.sessions.u?.bin).toBeUndefined();
  });

  it('跨适配器旧会话指针被忽略（不复用 sessionId）', async () => {
    const adapter = fakeAdapter();
    const { runtime, state } = makeRuntime(adapter);
    state.sessions.u = { sessionId: 'cli-old', updatedAt: 1, turns: 2, adapter: 'qoder-cli', bin: 'qodercli' };
    await runtime.processTask('u', 'hello', 'ctx', [], 'task-2');
    expect(adapter.run).toHaveBeenCalledWith(expect.objectContaining({ sessionId: undefined }));
    expect(state.sessions.u?.sessionId).toBe('sess-1');
  });

  it('绑定会话优先，且失效时清除绑定并新建重试', async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        text: '',
        sessionId: 'bound-1',
        errorDetail: 'desktop: CHAT_SESSION_NOT_FOUND: session not found',
        errorClass: 'unknown',
        errorKind: 'exit',
        durationMs: 1,
      })
      .mockResolvedValueOnce({
        ok: true,
        text: 'reply',
        sessionId: 'sess-new',
        authorityEndpointId: 'ep-1',
        durationMs: 1,
      });
    const adapter = fakeAdapter({ run: run as never });
    const { runtime, state, sent } = makeRuntime(adapter);
    state.bindings.u = { sessionId: 'bound-1', title: 'T', boundAt: 1 };
    await runtime.processTask('u', 'hello', 'ctx', [], 'task-3');
    expect(run).toHaveBeenNthCalledWith(1, expect.objectContaining({ sessionId: 'bound-1' }));
    expect(run).toHaveBeenNthCalledWith(2, expect.objectContaining({ sessionId: undefined }));
    expect(state.bindings.u).toBeUndefined();
    expect(state.sessions.u?.sessionId).toBe('sess-new');
    expect(sent).toContain('reply');
    expect(sent.join('\n')).toContain('原绑定的桌面任务已不可用');
  });
});
