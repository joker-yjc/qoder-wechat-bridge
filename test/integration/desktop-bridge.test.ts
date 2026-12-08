/**
 * service × qoder-desktop 集成测试（mock unix SDK server，无真实桌面依赖）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBridgeRuntime, runService } from '../../src/bridge/service.js';
import { createDesktopAdapter } from '../../src/adapters/qoder-desktop/transport.js';
import { DEFAULT_STATE, saveConfig, type State } from '../../src/config.js';
import { MockSdkServer } from '../helpers/mock-sdk-server.js';
import { makeConfig } from '../helpers/make-config.js';

let root = '';
let server: MockSdkServer | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-int-'));
  process.env.QWB_CONFIG_DIR = path.join(root, 'config');
  process.env.QWB_STATE_DIR = path.join(root, 'state');
  fs.mkdirSync(process.env.QWB_CONFIG_DIR, { recursive: true });
  fs.mkdirSync(process.env.QWB_STATE_DIR, { recursive: true });
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('QWB_') || key === 'QODER_SDK_CREDENTIAL_FILE') delete process.env[key];
  }
  fs.rmSync(root, { recursive: true, force: true });
});

/** 构造 assistant 批次 */
function batch(turnId: string, text: string): Record<string, unknown> {
  return {
    type: 'batch',
    streamId: 's1',
    firstSequence: 1,
    lastSequence: 1,
    events: [
      {
        type: 'message-upsert',
        sequence: 1,
        metadata: { id: `m-${turnId}`, turnId, role: 'assistant' },
        replaceAllContent: true,
        patches: [{ kind: 'replace', index: 0, content: { type: 'text', text } }],
      },
    ],
  };
}

/** 启动 mock 服务与桌面适配器 */
async function setupDesktop(taskId: string) {
  const submitInputs: Array<Record<string, unknown>> = [];
  server = await MockSdkServer.start({
    handlers: {
      'chatSessions.submitRich': (input) => {
        submitInputs.push(input);
        return { inputId: input.inputId, queuedTurnId: input.turnId };
      },
      'chatSessions.updatePresentation': (input) => ({
        session: input.session,
        title: String(input.title ?? ''),
        iconName: 'x',
        updatedAtEpochMs: 1,
      }),
      'chatSessions.readControl': () => ({ activeTurn: { turnId: taskId, state: 'completed' } }),
    },
    subscribeHandlers: {
      'chatSessions.watchMessages': (_input, ctx) => {
        setTimeout(() => ctx.emit(batch(taskId, '桌面回复')), 5);
      },
    },
  });
  const credentialFile = server.writeCredential();
  const config = makeConfig({
    desktop: {
      profile: 'qoder-cn',
      permissionMode: 'bypass_permissions',
      timeoutMs: 2_000,
      sessionTitle: '微信 (qwb)',
      credentialFile,
    },
  });
  const adapter = await createDesktopAdapter(config, {
    env: {},
    home: path.join(root, 'nohome'),
    platform: 'linux',
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 15))),
  });
  return { adapter, submitInputs, config };
}

/** 造运行时 */
function makeRuntime(adapter: Awaited<ReturnType<typeof setupDesktop>>['adapter'], state?: State) {
  const sent: string[] = [];
  const st = state ?? structuredClone(DEFAULT_STATE);
  const runtime = createBridgeRuntime(makeConfig(), st, {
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
  return { runtime, state: st, sent };
}

describe('桌面后端消息链路', () => {
  it('消息 → submitRich(newSession) → 桌面回复 → 微信发送', async () => {
    const { adapter, submitInputs } = await setupDesktop('t1');
    const { runtime, state, sent } = makeRuntime(adapter);
    await runtime.processTask('u', 'hello', 'ctx', [], 't1');
    expect(submitInputs[0]!.newSession).toBe(true);
    expect(submitInputs[0]!.permissionMode).toBe('bypassPermissions');
    expect(sent.join('\n')).toContain('桌面回复');
    expect(state.sessions.u).toMatchObject({ adapter: 'qoder-desktop', authorityEndpointId: 'ep-test-1' });
    expect(state.outbox).toHaveLength(0);
  });

  it('旧 CLI 会话记录不用于桌面后端（新建而非续聊）', async () => {
    const { adapter, submitInputs } = await setupDesktop('t2');
    const state = structuredClone(DEFAULT_STATE);
    state.sessions.u = { sessionId: 'cli-old', updatedAt: 1, turns: 3, adapter: 'qoder-cli', bin: 'qodercli' };
    const { runtime } = makeRuntime(adapter, state);
    await runtime.processTask('u', 'hello', 'ctx', [], 't2');
    expect(submitInputs[0]!.newSession).toBe(true);
    expect((submitInputs[0]!.session as Record<string, unknown>).sessionId).not.toBe('cli-old');
  });

  it('绑定任务后消息投递到绑定会话', async () => {
    const { adapter, submitInputs } = await setupDesktop('t3');
    const state = structuredClone(DEFAULT_STATE);
    state.bindings.u = { sessionId: 'bound-9', title: '任务B', boundAt: 1 };
    const { runtime } = makeRuntime(adapter, state);
    await runtime.processTask('u', 'hello', 'ctx', [], 't3');
    expect(submitInputs[0]!.newSession).toBe(false);
    expect((submitInputs[0]!.session as Record<string, unknown>).sessionId).toBe('bound-9');
  });

  it('桌面后端启动失败（profile 不支持）会拒绝启动', async () => {
    saveConfig(
      makeConfig({
        backend: 'desktop',
        token: 't',
        ownerUserId: 'u',
        desktop: { profile: 'qoder-intl' },
      }),
    );
    await expect(
      runService(undefined, {
        login: vi.fn() as never,
        getUpdates: vi.fn(async () => ({ ret: 0 })) as never,
      }),
    ).rejects.toMatchObject({ code: 'DESKTOP_PROFILE_UNSUPPORTED' });
  });
});
