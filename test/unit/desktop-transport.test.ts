/**
 * qoder-desktop 适配器测试：提交/续聊/事件聚合/附件/错误映射/超时
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyMessageBatch,
  createDesktopAdapter,
  extractAssistantText,
} from '../../src/adapters/qoder-desktop/transport.js';
import { makeConfig } from '../helpers/make-config.js';
import { MockSdkServer } from '../helpers/mock-sdk-server.js';

let dir = '';
let server: MockSdkServer | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-transport-'));
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 构造 assistant 消息批次（text/thinking/tool 混合） */
function upsertBatch(turnId: string, text: string, sequence = 1): Record<string, unknown> {
  return {
    type: 'batch',
    streamId: 's1',
    firstSequence: sequence,
    lastSequence: sequence,
    events: [
      {
        type: 'message-upsert',
        sequence,
        metadata: { id: 'm1', turnId, role: 'assistant' },
        replaceAllContent: true,
        patches: [
          { kind: 'replace', index: 0, content: { type: 'thinking', text: '思考…' } },
          { kind: 'replace', index: 1, content: { type: 'text', text } },
          { kind: 'replace', index: 2, content: { type: 'tool_use', name: 'Bash' } },
        ],
      },
    ],
  };
}

interface SetupOptions {
  taskId: string;
  /** 控制面脚本：每次 readControl 取一条（耗尽后重复最后一条） */
  controls: Array<Record<string, unknown>>;
  replyText?: string;
  extraHandlers?: Record<string, (input: Record<string, unknown>) => unknown>;
  submitError?: { code: string };
  authorized?: boolean;
  timeoutMs?: number;
}

/** 启动 mock 服务并构造适配器 */
async function setup(options: SetupOptions) {
  let controlIndex = 0;
  const submitInputs: Array<Record<string, unknown>> = [];
  const presentations: Array<Record<string, unknown>> = [];
  const interrupts: Array<Record<string, unknown>> = [];
  const stageInputs: Array<Record<string, unknown>> = [];
  server = await MockSdkServer.start({
    authorized: options.authorized !== false,
    handlers: {
      'chatSessions.submitRich': (input) => {
        submitInputs.push(input);
        if (options.submitError) {
          throw Object.assign(new Error('submit failed'), { code: options.submitError.code });
        }
        return { inputId: input.inputId, queuedTurnId: input.turnId };
      },
      'chatSessions.updatePresentation': (input) => {
        presentations.push(input);
        return { session: input.session, title: String(input.title ?? ''), iconName: 'x', updatedAtEpochMs: 1 };
      },
      'chatSessions.interrupt': (input) => {
        interrupts.push(input);
        return { status: 'canceled', canceledTurnIds: [String(input.expectedTurnId)], canceledInputIds: [] };
      },
      'chatSessions.readControl': () => {
        const item = options.controls[Math.min(controlIndex, options.controls.length - 1)];
        controlIndex += 1;
        return item;
      },
      'chatSessions.stageAttachment': (input) => {
        stageInputs.push(input);
        return { stageId: 'stg-1' };
      },
      'chatSessions.stageAttachmentChunk': (input) => {
        stageInputs.push(input);
        return { receivedBytes: 1, stageId: 'stg-2' };
      },
      'chatSessions.discardAttachments': (input) => ({ discarded: Array.isArray(input.stageIds) ? input.stageIds.length : 0 }),
      'chatSessions.list': () => ({
        items: [
          { session: { sessionId: 'd1' }, title: '任务一', updatedAt: '2026-12-08T08:00:00.000Z', model: 'glm-5.3' },
          { session: { sessionId: 'd2' }, title: '', updatedAt: 0 },
        ],
      }),
      ...(options.extraHandlers ?? {}),
    },
    subscribeHandlers: {
      'chatSessions.watchMessages': (_input, ctx) => {
        setTimeout(() => ctx.emit(upsertBatch(options.taskId, options.replyText ?? '你好')), 5);
      },
    },
  });
  const credentialFile = server.writeCredential();
  const config = makeConfig({
    desktop: {
      profile: 'qoder-cn',
      permissionMode: 'bypass_permissions',
      timeoutMs: options.timeoutMs ?? 2_000,
      sessionTitle: '微信 (qwb)',
      credentialFile,
    },
  });
  const adapter = await createDesktopAdapter(config, {
    env: {},
    home: path.join(dir, 'nohome'),
    platform: 'linux',
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 15))),
  });
  return { adapter, submitInputs, presentations, interrupts, stageInputs, server };
}

describe('提交与回复', () => {
  it('新建会话：newSession + 命名 + 权限透传 + 文本提取', async () => {
    const ctx = await setup({
      taskId: 't1',
      controls: [
        { activeTurn: { turnId: 't1', state: 'running' } },
        { activeTurn: { turnId: 't1', state: 'completed' } },
      ],
    });
    const result = await ctx.adapter.run({ prompt: 'hi', taskId: 't1' });
    expect(result.ok).toBe(true);
    expect(result.text).toBe('你好');
    expect(result.sessionId).toBeTruthy();
    expect(result.authorityEndpointId).toBe('ep-test-1');
    const submit = ctx.submitInputs[0]!;
    expect(submit.newSession).toBe(true);
    expect(submit.permissionMode).toBe('bypassPermissions');
    expect(submit.agentId).toBe('agent:default');
    expect(submit.inputSource).toBe('peer_control');
    expect(submit.model).toBeUndefined();
    expect(ctx.presentations[0]).toMatchObject({ title: '微信 (qwb)' });
    // 订阅必须发生在会话提交之后
    const frames = ctx.server.frames;
    const submitIndex = frames.findIndex((f) => f.type === 'invoke' && f.method === 'chatSessions.submitRich');
    const subscribeIndex = frames.findIndex((f) => f.type === 'subscribe' && f.method === 'chatSessions.watchMessages');
    expect(submitIndex).toBeGreaterThan(-1);
    expect(subscribeIndex).toBeGreaterThan(submitIndex);
  });

  it('续聊复用 sessionId 且不重复命名', async () => {
    const ctx = await setup({
      taskId: 't2',
      controls: [{ activeTurn: { turnId: 't2', state: 'completed' } }],
    });
    const result = await ctx.adapter.run({ prompt: 'again', sessionId: 's-old', taskId: 't2' });
    expect(result.ok).toBe(true);
    const submit = ctx.submitInputs[0]!;
    expect(submit.newSession).toBe(false);
    expect((submit.session as Record<string, unknown>).sessionId).toBe('s-old');
    expect(ctx.presentations).toHaveLength(0);
  });

  it('模型选择透传', async () => {
    const ctx = await setup({
      taskId: 't3',
      controls: [{ activeTurn: { turnId: 't3', state: 'completed' } }],
    });
    await ctx.adapter.run({ prompt: 'hi', model: 'glm-5.3', taskId: 't3' });
    expect(ctx.submitInputs[0]!.model).toBe('glm-5.3');
  });

  it('5 个权限模式映射逐一透传', async () => {
    for (const [input, mapped] of [
      ['default', 'default'],
      ['accept_edits', 'acceptEdits'],
      ['auto', 'auto'],
      ['dont_ask', 'dontAsk'],
      ['bypass_permissions', 'bypassPermissions'],
    ] as const) {
      const ctx = await setup({
        taskId: `p-${input}`,
        controls: [{ activeTurn: { turnId: `p-${input}`, state: 'completed' } }],
      });
      const config = makeConfig({
        desktop: {
          profile: 'qoder-cn',
          permissionMode: input,
          timeoutMs: 2_000,
          sessionTitle: 'x',
          credentialFile: ctx.server.writeCredential(),
        },
      });
      const adapter = await createDesktopAdapter(config, {
        env: {},
        home: path.join(dir, 'nohome'),
        platform: 'linux',
        sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 15))),
      });
      await adapter.run({ prompt: 'hi', taskId: `p-${input}` });
      expect(ctx.submitInputs[0]!.permissionMode).toBe(mapped);
      await ctx.server.stop();
      server = undefined;
    }
  });

  it('非终态控制面导致超时并触发中断', async () => {
    const ctx = await setup({
      taskId: 'tt',
      timeoutMs: 120,
      controls: [{ activeTurn: { turnId: 'tt', state: 'running' } }],
    });
    const result = await ctx.adapter.run({ prompt: 'hi', taskId: 'tt' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('SDK_REQUEST_TIMEOUT');
    expect(ctx.interrupts.length).toBeGreaterThan(0);
  });

  it('会话不存在错误写入 session 关键字供降级', async () => {
    const ctx = await setup({
      taskId: 'tn',
      controls: [{}],
      submitError: { code: 'CHAT_SESSION_NOT_FOUND' },
    });
    const result = await ctx.adapter.run({ prompt: 'hi', sessionId: 'gone', taskId: 'tn' });
    expect(result.ok).toBe(false);
    expect(result.errorDetail ?? '').toMatch(/session/i);
  });

  it('未授权握手映射为可读错误', async () => {
    const ctx = await setup({ taskId: 'tu', controls: [{}], authorized: false });
    const result = await ctx.adapter.run({ prompt: 'hi', taskId: 'tu' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('SDK_CLIENT_UNAUTHORIZED');
    expect(result.error ?? '').toContain('授权');
  });

  it('挂起交互在成功文本后追加提示', async () => {
    const ctx = await setup({
      taskId: 'tp',
      controls: [
        { activeTurn: { turnId: 'tp', state: 'waiting-user' }, pendingInteractions: [{ type: 'permission' }] },
        { activeTurn: { turnId: 'tp', state: 'completed' }, pendingInteractions: [{ type: 'permission' }] },
      ],
    });
    const result = await ctx.adapter.run({ prompt: 'hi', taskId: 'tp' });
    expect(result.ok).toBe(true);
    expect(result.text).toContain('桌面端正在等待处理');
  });
});

describe('排队、空输出与主动取消', () => {
  it('排队中的 turn 会等待直到完成', async () => {
    const ctx = await setup({
      taskId: 'tq',
      controls: [
        { queuedTurns: [{ turnId: 'tq' }], activeTurn: null },
        { activeTurn: { turnId: 'tq', state: 'completed' } },
      ],
    });
    const result = await ctx.adapter.run({ prompt: 'hi', taskId: 'tq' });
    expect(result.ok).toBe(true);
    expect(result.text).toBe('你好');
  });

  it('无文本输出时给出空输出错误', async () => {
    const ctx = await setup({
      taskId: 'te',
      replyText: '',
      controls: [{ activeTurn: { turnId: 'te', state: 'completed' } }],
    });
    const result = await ctx.adapter.run({ prompt: 'hi', taskId: 'te' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('DESKTOP_EMPTY_OUTPUT');
  });

  it('用户取消触发 interrupt 帧', async () => {
    const ctx = await setup({
      taskId: 'tc',
      controls: [
        { activeTurn: { turnId: 'tc', state: 'running' } },
        { activeTurn: { turnId: 'tc', state: 'completed' } },
      ],
    });
    let cancel: (() => void) | undefined;
    const runPromise = ctx.adapter.run({
      prompt: 'hi',
      taskId: 'tc',
      onStart: (fn) => {
        cancel = fn;
      },
    });
    setTimeout(() => cancel?.(), 10);
    const result = await runPromise;
    expect(result.ok).toBe(true);
    expect(ctx.interrupts.length).toBeGreaterThan(0);
  });
});

describe('附件 staging', () => {
  it('大文件走分片上传', async () => {
    const file = path.join(dir, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(1_300_000, 1));
    const ctx = await setup({
      taskId: 'tchunk',
      controls: [{ activeTurn: { turnId: 'tchunk', state: 'completed' } }],
    });
    const result = await ctx.adapter.run({ prompt: '大文件', attachments: [file], taskId: 'tchunk' });
    expect(result.ok).toBe(true);
    const chunkCalls = ctx.stageInputs.filter((input) => typeof input.offset === 'number');
    expect(chunkCalls.length).toBe(3);
    expect(chunkCalls[0]!.kind).toBe('file');
    expect(chunkCalls[0]!.name).toBe('big.bin');
    expect(ctx.submitInputs[0]!.attachments).toEqual([
      { type: 'staged', attachmentId: chunkCalls[0]!.attachmentId, stageId: 'stg-2' },
    ]);
  });
  it('小图片走单发并携带 base64/sha256', async () => {
    const file = path.join(dir, 'a.png');
    fs.writeFileSync(file, Buffer.from('png-bytes'));
    const ctx = await setup({
      taskId: 'ta',
      controls: [{ activeTurn: { turnId: 'ta', state: 'completed' } }],
    });
    const result = await ctx.adapter.run({ prompt: '看图', attachments: [file], taskId: 'ta' });
    expect(result.ok).toBe(true);
    const stage = ctx.stageInputs[0]!;
    expect(stage.kind).toBe('image');
    expect(stage.name).toBe('a.png');
    expect(stage.size).toBe(9);
    expect(String(stage.sha256)).toMatch(/^[0-9a-f]{64}$/);
    expect(String(stage.data)).toBe(Buffer.from('png-bytes').toString('base64'));
    expect(ctx.submitInputs[0]!.attachments).toEqual([
      { type: 'staged', attachmentId: stage.attachmentId, stageId: 'stg-1' },
    ]);
  });

  it('staging 失败不提交并映射附件错误', async () => {
    const file = path.join(dir, 'b.bin');
    fs.writeFileSync(file, Buffer.from('xx'));
    const ctx = await setup({
      taskId: 'tb',
      controls: [{}],
      extraHandlers: {
        'chatSessions.stageAttachment': () => {
          throw Object.assign(new Error('bad'), { code: 'CHAT_SESSION_ATTACHMENT_INVALID' });
        },
      },
    });
    const result = await ctx.adapter.run({ prompt: '看', attachments: [file], taskId: 'tb' });
    expect(result.ok).toBe(false);
    expect(result.error ?? '').toContain('附件');
    expect(ctx.submitInputs).toHaveLength(0);
  });
});

describe('会话列表与纯函数聚合', () => {
  it('listRemoteSessions 解析标题/时间/模型并兜底', async () => {
    const ctx = await setup({ taskId: 'tl', controls: [{}] });
    const items = await ctx.adapter.listRemoteSessions!();
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ sessionId: 'd1', title: '任务一', model: 'glm-5.3' });
    expect(items[0]!.updatedAt).toBe(Date.parse('2026-12-08T08:00:00.000Z'));
    expect(items[1]).toMatchObject({ sessionId: 'd2', title: '未命名会话', updatedAt: 0 });
  });

  it('patch 聚合：replace/append/移除/失效与 turn 过滤', () => {
    const messages = new Map<string, { id: string; turnId?: string; role?: string; blocks: unknown[]; firstSequence: number }>();
    applyMessageBatch(messages, {
      type: 'batch',
      streamId: 's',
      firstSequence: 1,
      lastSequence: 3,
      events: [
        { type: 'message-upsert', sequence: 1, metadata: { id: 'a', turnId: 't1', role: 'assistant' }, replaceAllContent: true, patches: [{ kind: 'replace', index: 0, content: { type: 'text', text: '你' } }] },
        { type: 'message-upsert', sequence: 2, metadata: { id: 'a' }, patches: [{ kind: 'append', index: 0, contentId: 'c', baseLength: 1, text: '好' }] },
        { type: 'message-upsert', sequence: 3, metadata: { id: 'b', turnId: 't2', role: 'assistant' }, replaceAllContent: true, patches: [{ kind: 'replace', index: 0, content: { type: 'text', text: '别' } }] },
      ],
    });
    expect(extractAssistantText(messages as never, 't1')).toBe('你好');
    expect(extractAssistantText(messages as never, 't2')).toBe('别');
    applyMessageBatch(messages, { type: 'batch', streamId: 's', firstSequence: 4, lastSequence: 4, events: [{ type: 'message-remove', sequence: 4, messageId: 'b' }] });
    expect(extractAssistantText(messages as never, 't2')).toBe('');
    applyMessageBatch(messages, { type: 'batch', streamId: 's', firstSequence: 5, lastSequence: 5, events: [{ type: 'history-invalidated', sequence: 5 }] });
    expect(extractAssistantText(messages as never, 't1')).toBe('');
  });
});
