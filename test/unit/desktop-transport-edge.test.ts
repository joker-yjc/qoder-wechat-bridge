/**
 * 桌面 transport 边界测试：失败清理、控制面异常、空输出、状态迁移
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDesktopAdapter } from '../../src/adapters/qoder-desktop/transport.js';
import { makeConfig } from '../helpers/make-config.js';
import { MockSdkServer } from '../helpers/mock-sdk-server.js';

let dir = '';
let server: MockSdkServer | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-tedge-'));
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 批次消息 */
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

interface EdgeOptions {
  taskId: string;
  controls: Array<Record<string, unknown>>;
  replyText?: string;
  handlers?: Record<string, (input: Record<string, unknown>) => unknown>;
  emitMessage?: boolean;
  authorized?: boolean;
  timeoutMs?: number;
  /** 每次 readControl 前回调（计数/时序控制） */
  onControl?: () => void;
  /** 桌面默认模型（desktop.model） */
  modelDefault?: string;
}

/** 构造适配器与记录器 */
async function setup(options: EdgeOptions) {
  let controlIndex = 0;
  const submitInputs: Array<Record<string, unknown>> = [];
  const presentationCalls: Array<Record<string, unknown>> = [];
  const interruptCalls: Array<Record<string, unknown>> = [];
  server = await MockSdkServer.start({
    authorized: options.authorized !== false,
    handlers: {
      'chatSessions.submitRich': (input) => {
        submitInputs.push(input);
        return { inputId: input.inputId, queuedTurnId: input.turnId };
      },
      'chatSessions.updatePresentation': (input) => {
        presentationCalls.push(input);
        return { session: input.session, title: 'x', iconName: 'x', updatedAtEpochMs: 1 };
      },
      'chatSessions.interrupt': (input) => {
        interruptCalls.push(input);
        return { status: 'canceled', canceledTurnIds: [String(input.expectedTurnId)], canceledInputIds: [] };
      },
      'chatSessions.readControl': () => {
        options.onControl?.();
        const item = options.controls[Math.min(controlIndex, options.controls.length - 1)];
        controlIndex += 1;
        return item;
      },
      'chatSessions.stageAttachment': () => ({ stageId: 'stg-edge' }),
      'chatSessions.discardAttachments': () => ({ discarded: 1 }),
      ...(options.handlers ?? {}),
    },
    subscribeHandlers: {
      'chatSessions.watchMessages': (_input, ctx) => {
        if (options.emitMessage === false) return;
        setTimeout(() => ctx.emit(batch(options.taskId, options.replyText ?? '好的')), 5);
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
      ...(options.modelDefault ? { model: options.modelDefault } : {}),
    },
  });
  const adapter = await createDesktopAdapter(config, {
    env: {},
    home: path.join(dir, 'nohome'),
    platform: 'linux',
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 15))),
  });
  return { adapter, submitInputs, presentationCalls, interruptCalls };
}

describe('失败清理与容错', () => {
  it('附件已传但提交失败时调用 discardAttachments', async () => {
    const file = path.join(dir, 'a.txt');
    fs.writeFileSync(file, 'hello');
    const ctx = await setup({
      taskId: 'tf',
      controls: [{}],
      handlers: {
        'chatSessions.submitRich': () => {
          throw Object.assign(new Error('boom'), { code: 'APPLICATION_INTERNAL' });
        },
      },
    });
    const result = await ctx.adapter.run({ prompt: 'x', attachments: [file], taskId: 'tf' });
    expect(result.ok).toBe(false);
    const discard = server!.frames.filter(
      (frame) => frame.type === 'invoke' && frame.method === 'chatSessions.discardAttachments',
    );
    expect(discard.length).toBe(1);
    expect((discard[0]!.input as Record<string, unknown>).stageIds).toEqual(['stg-edge']);
  });

  it('带附件时 APPLICATION_INVALID_REQUEST 不误判为模型拒绝', async () => {
    const file = path.join(dir, 'a.txt');
    fs.writeFileSync(file, 'hello');
    const ctx = await setup({
      taskId: 'tatt',
      controls: [{}],
      handlers: {
        'chatSessions.submitRich': () => {
          throw Object.assign(new Error('bad attachment'), { code: 'APPLICATION_INVALID_REQUEST' });
        },
      },
    });
    const result = await ctx.adapter.run({
      prompt: 'x',
      attachments: [file],
      model: 'magpie/auto/deepseek-flash',
      taskId: 'tatt',
    });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('APPLICATION_INVALID_REQUEST');
  });

  it('命名失败不影响任务结果', async () => {
    const ctx = await setup({
      taskId: 'tn',
      controls: [{ activeTurn: { turnId: 'tn', state: 'completed' } }],
      handlers: {
        'chatSessions.updatePresentation': () => {
          throw Object.assign(new Error('no'), { code: 'APPLICATION_INTERNAL' });
        },
      },
    });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tn' });
    expect(result.ok).toBe(true);
  });

  it('控制面瞬时错误后继续轮询直到完成', async () => {
    let calls = 0;
    server = await MockSdkServer.start({
      handlers: {
        'chatSessions.submitRich': (input) => ({ inputId: input.inputId, queuedTurnId: input.turnId }),
        'chatSessions.updatePresentation': () => ({}),
        'chatSessions.readControl': () => {
          calls += 1;
          if (calls === 1) throw Object.assign(new Error('flaky'), { code: 'APPLICATION_INTERNAL' });
          return { activeTurn: { turnId: 'tr', state: 'completed' } };
        },
      },
      subscribeHandlers: {
        'chatSessions.watchMessages': (_input, ctx) => {
          setTimeout(() => ctx.emit(batch('tr', '重试成功')), 5);
        },
      },
    });
    const credentialFile = server.writeCredential();
    const config = makeConfig({
      desktop: { profile: 'qoder-cn', permissionMode: 'auto', timeoutMs: 2_000, sessionTitle: 'x', credentialFile },
    });
    const adapter = await createDesktopAdapter(config, {
      env: {},
      home: path.join(dir, 'nohome'),
      platform: 'linux',
      sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 15))),
    });
    const result = await adapter.run({ prompt: 'x', taskId: 'tr' });
    expect(result.ok).toBe(true);
    expect(result.text).toContain('重试成功');
  });

  it('极快完成且无事件时用历史消息兜底（不再空等超时）', async () => {
    const ctx = await setup({
      taskId: 'thist',
      controls: [{}],
      emitMessage: false,
      handlers: {
        'chatSessions.readHistory': () => ({
          messages: [
            {
              id: 'm-h',
              turnId: 'thist',
              role: 'assistant',
              attributes: { status: 'completed' },
              content: [{ type: 'text', text: '历史兜底文本' }],
            },
          ],
        }),
      },
    });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'thist' });
    expect(result.ok).toBe(true);
    expect(result.text).toBe('历史兜底文本');
  });

  it('模型被拒仅明确码判为模型错误', async () => {
    const ctx = await setup({
      taskId: 'tmodel',
      controls: [{}],
      handlers: {
        'chatSessions.submitRich': () => {
          throw Object.assign(new Error('bad model'), { code: 'CHAT_SESSION_MODEL_UNAVAILABLE' });
        },
      },
    });
    const result = await ctx.adapter.run({ prompt: 'x', model: 'no-such-model', taskId: 'tmodel' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('DESKTOP_MODEL_REJECTED');
    expect(result.error ?? '').toContain('模型');
  });

  it('续接场景的内部错误不被误判为模型错误（保留续接降级语义）', async () => {
    const ctx = await setup({
      taskId: 'tmis',
      controls: [{}],
      handlers: {
        'chatSessions.submitRich': () => {
          throw Object.assign(new Error('boom'), { code: 'APPLICATION_INTERNAL' });
        },
      },
    });
    const result = await ctx.adapter.run({ prompt: 'x', sessionId: 's-old', model: 'glm-5.3', taskId: 'tmis' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('APPLICATION_INTERNAL');
    expect(result.errorDetail ?? '').toMatch(/session/i);
  });

  it('历史消息缺状态字段时不提前终止（W9 防御）', async () => {
    let historyCalls = 0;
    const ctx = await setup({
      taskId: 'tnoattr',
      emitMessage: false,
      controls: [{}, {}, { activeTurn: { turnId: 'tnoattr', state: 'completed' } }],
      handlers: {
        'chatSessions.readHistory': () => {
          historyCalls += 1;
          return {
            messages: [
              { id: 'm-na', turnId: 'tnoattr', role: 'assistant', content: [{ type: 'text', text: '无状态文本' }] },
            ],
          };
        },
      },
    });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tnoattr' });
    expect(result.ok).toBe(true);
    // 前两次（运行期兜底）应被跳过；最终收尾兜底允许无状态读取
    expect(historyCalls).toBeGreaterThanOrEqual(2);
  });

  it('无 session 且 APPLICATION_INTERNAL 不误判为模型错误（W10 负向）', async () => {
    const ctx = await setup({
      taskId: 'tneg',
      controls: [{}],
      handlers: {
        'chatSessions.submitRich': () => {
          throw Object.assign(new Error('boom'), { code: 'APPLICATION_INTERNAL' });
        },
      },
    });
    const result = await ctx.adapter.run({ prompt: 'x', model: 'glm-5.3', taskId: 'tneg' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('APPLICATION_INTERNAL');
  });

  it('desktop.model 在未指定时作为默认模型透传（W13）', async () => {
    const ctx = await setup({ taskId: 'tdef', controls: [{ activeTurn: { turnId: 'tdef', state: 'completed' } }], modelDefault: 'glm-9' });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tdef' });
    expect(result.ok).toBe(true);
    expect(ctx.submitInputs[0]!.model).toBe('glm-9');
  });

  it('自定义模型 id 发送前转为桌面 byok modelKey', async () => {
    const ctx = await setup({
      taskId: 'tbyok',
      controls: [{ activeTurn: { turnId: 'tbyok', state: 'completed' } }],
    });
    const result = await ctx.adapter.run({
      prompt: 'x',
      model: 'magpie/auto/deepseek-flash',
      taskId: 'tbyok',
    });
    expect(result.ok).toBe(true);
    expect(ctx.submitInputs[0]!.model).toBe('byok:magpie/auto%2Fdeepseek-flash');
  });

  it('desktop.model 里的自定义模型同样转为桌面 byok modelKey', async () => {
    const ctx = await setup({
      taskId: 'tbyokdef',
      controls: [{ activeTurn: { turnId: 'tbyokdef', state: 'completed' } }],
      modelDefault: 'magpie/group/auto-kimi-flash',
    });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tbyokdef' });
    expect(result.ok).toBe(true);
    expect(ctx.submitInputs[0]!.model).toBe('byok:magpie/group%2Fauto-kimi-flash');
  });

  it('提前历史兜底只接受已完成消息，运行中不截断（W9）', async () => {
    let historyCalls = 0;
    const ctx = await setup({
      taskId: 'tpart',
      emitMessage: false,
      controls: [{}, {}, { activeTurn: { turnId: 'tpart', state: 'completed' } }],
      handlers: {
        'chatSessions.readHistory': () => {
          historyCalls += 1;
          const done = historyCalls >= 2;
          return {
            messages: [
              {
                id: 'm-part',
                turnId: 'tpart',
                role: 'assistant',
                attributes: { status: done ? 'completed' : 'running' },
                content: [{ type: 'text', text: done ? '完整答案' : '半截' }],
              },
            ],
          };
        },
      },
    });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tpart' });
    expect(result.ok).toBe(true);
    expect(result.text).toBe('完整答案');
    expect(historyCalls).toBeGreaterThanOrEqual(2);
  });

  it('未观察到 turn 但已有文本时按空闲结束', async () => {
    const ctx = await setup({ taskId: 'tidle', controls: [{}] });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tidle' });
    expect(result.ok).toBe(true);
    expect(result.text).toBe('好的');
  });

  it('空文本且挂起交互映射为中断提示', async () => {
    const ctx = await setup({
      taskId: 'tp',
      replyText: '',
      controls: [{ activeTurn: { turnId: 'tp', state: 'completed' }, pendingInteractions: [{ type: 'permission' }] }],
    });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tp' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('DESKTOP_INTERRUPTED');
  });

  it('附件文件不存在按附件无效处理', async () => {
    const ctx = await setup({ taskId: 'tmiss', controls: [{}] });
    const result = await ctx.adapter.run({
      prompt: 'x',
      attachments: [path.join(dir, 'nope.bin')],
      taskId: 'tmiss',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('附件');
  });

  it('staging 未返回 stageId 按无效处理', async () => {
    const file = path.join(dir, 'b.txt');
    fs.writeFileSync(file, 'hi');
    const ctx = await setup({
      taskId: 'tnoStage',
      controls: [{}],
      handlers: { 'chatSessions.stageAttachment': () => ({}) },
    });
    const result = await ctx.adapter.run({ prompt: 'x', attachments: [file], taskId: 'tnoStage' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('CHAT_SESSION_ATTACHMENT_INVALID');
  });

  it('控制面模型写入 modelUsed', async () => {
    const ctx = await setup({
      taskId: 'tm',
      controls: [{ activeTurn: { turnId: 'tm', state: 'completed' }, model: 'glm-5.3' }],
    });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tm' });
    expect(result.modelUsed).toBe('glm-5.3');
  });

  it('未授权运行后 getStatus 反映 unauthorized', async () => {
    const ctx = await setup({ taskId: 'tu', controls: [{}], authorized: false });
    const result = await ctx.adapter.run({ prompt: 'x', taskId: 'tu' });
    expect(result.ok).toBe(false);
    expect(ctx.adapter.getStatus?.().state).toBe('unauthorized');
  });

  it('中断请求失败被吞掉，任务仍按控制面完成', async () => {
    const ctx = await setup({
      taskId: 'ti',
      controls: [
        { activeTurn: { turnId: 'ti', state: 'running' } },
        { activeTurn: { turnId: 'ti', state: 'completed' } },
      ],
      handlers: {
        'chatSessions.interrupt': () => {
          throw Object.assign(new Error('denied'), { code: 'APPLICATION_PERMISSION_DENIED' });
        },
      },
    });
    let cancel: (() => void) | undefined;
    const pending = ctx.adapter.run({
      prompt: 'x',
      taskId: 'ti',
      onStart: (fn) => {
        cancel = fn;
      },
    });
    setTimeout(() => cancel?.(), 10);
    const result = await pending;
    expect(result.ok).toBe(true);
  });
});
