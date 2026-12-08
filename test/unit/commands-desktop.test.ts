/**
 * 命令层桌面模式测试：/bind /unbind /sessions /new /model /status /help 与 CLI 门禁
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STATE, type Config, type State } from '../../src/config.js';
import { log } from '../../src/log.js';
import { COMMANDS, dispatchCommand, formatHelp, type CommandContext } from '../../src/commands.js';
import { createQoderCliAdapter } from '../../src/adapters/qoder-cli.js';
import type { AgentAdapter, RemoteSessionInfo } from '../../src/adapters/types.js';
import { makeConfig } from '../helpers/make-config.js';

/** 造桌面 fake 适配器 */
function desktopAdapter(items: RemoteSessionInfo[] = []): AgentAdapter {
  return {
    id: 'qoder-desktop',
    capabilities: {
      modelSwitch: 'message',
      sessionBinding: true,
      interrupt: true,
      attachments: true,
      workingDirectory: false,
    },
    run: vi.fn(),
    listRemoteSessions: vi.fn(async () => items),
    getStatus: () => ({ state: 'ready', profile: 'qoder-cn', endpointId: 'ep-1' }),
  };
}

/** 造上下文 */
function makeCtx(adapter: AgentAdapter, overrides: Partial<CommandContext> = {}): { ctx: CommandContext; replies: string[] } {
  const replies: string[] = [];
  const state: State = structuredClone(DEFAULT_STATE);
  const config: Config = makeConfig();
  const ctx: CommandContext = {
    userId: 'u1',
    contextToken: 'tok',
    state,
    config,
    adapter,
    reply: async (text) => {
      replies.push(text);
    },
    workdir: () => '/work',
    persistState: vi.fn(),
    catalogs: new Map(),
    pendingNames: new Map(),
    pendingDeletes: new Map(),
    isTaskRunning: () => false,
    deps: {
      listSessions: vi.fn(() => []),
      renameSession: vi.fn(async () => ({ ok: true as const })),
      deleteSession: vi.fn(async () => ({ ok: true as const })),
      listModels: () => [
        { label: 'Auto', id: 'Auto', custom: false },
        { label: 'Glm 5.3', id: 'glm-5.3', custom: false },
      ],
    },
    log,
    ...overrides,
  };
  return { ctx, replies };
}

const ITEMS: RemoteSessionInfo[] = [
  { sessionId: 'd1', title: '任务一', updatedAt: Date.now() - 3_600_000, model: 'glm-5.3' },
  { sessionId: 'd2', title: '任务二', updatedAt: 0 },
];

beforeEach(() => vi.clearAllMocks());

describe('/bind 与 /unbind', () => {
  it('无参数列出任务与序号', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter(ITEMS));
    expect(await dispatchCommand(ctx, '/bind')).toBe(true);
    expect(replies[0]).toContain('1) 任务一');
    expect(replies[0]).toContain('/bind <序号>');
  });

  it('列表为空给出空状态提示', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter([]));
    expect(await dispatchCommand(ctx, '/bind')).toBe(true);
    expect(replies[0]).toContain('暂无可绑定的任务');
  });

  it('按序号绑定并写状态', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter(ITEMS));
    expect(await dispatchCommand(ctx, '/bind 2')).toBe(true);
    expect(ctx.state.bindings.u1).toMatchObject({ sessionId: 'd2', title: '任务二' });
    expect(ctx.state.sessions.u1).toMatchObject({ sessionId: 'd2', adapter: 'qoder-desktop' });
    expect(replies[0]).toContain('已绑定');
    expect(ctx.persistState).toHaveBeenCalled();
  });

  it('非法序号提示并保持未绑定', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter(ITEMS));
    expect(await dispatchCommand(ctx, '/bind 9')).toBe(true);
    expect(replies[0]).toContain('序号无效');
    expect(ctx.state.bindings.u1).toBeUndefined();
  });

  it('/unbind 清除绑定与会话指针', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter(ITEMS));
    ctx.state.bindings.u1 = { sessionId: 'd1', title: '任务一', boundAt: 1 };
    ctx.state.sessions.u1 = { sessionId: 'd1', updatedAt: 1, turns: 1, adapter: 'qoder-desktop' };
    expect(await dispatchCommand(ctx, '/unbind')).toBe(true);
    expect(ctx.state.bindings.u1).toBeUndefined();
    expect(ctx.state.sessions.u1).toBeUndefined();
    expect(replies[0]).toContain('已解除');
  });

  it('/reset 同时清绑定与会话', async () => {
    const { ctx } = makeCtx(desktopAdapter(ITEMS));
    ctx.state.bindings.u1 = { sessionId: 'd1', title: '任务一', boundAt: 1 };
    ctx.state.sessions.u1 = { sessionId: 'd1', updatedAt: 1, turns: 1, adapter: 'qoder-desktop' };
    expect(await dispatchCommand(ctx, '/reset')).toBe(true);
    expect(ctx.state.bindings.u1).toBeUndefined();
    expect(ctx.state.sessions.u1).toBeUndefined();
  });

  it('/new 同时清绑定', async () => {
    const { ctx } = makeCtx(desktopAdapter(ITEMS));
    ctx.state.bindings.u1 = { sessionId: 'd1', title: '任务一', boundAt: 1 };
    expect(await dispatchCommand(ctx, '/new')).toBe(true);
    expect(ctx.state.bindings.u1).toBeUndefined();
  });

  it('CLI 后端提示绑定仅桌面可用', async () => {
    const cli = createQoderCliAdapter(makeConfig());
    const { ctx, replies } = makeCtx(cli);
    expect(await dispatchCommand(ctx, '/bind')).toBe(true);
    expect(replies[0]).toContain('仅桌面模式可用');
  });
});

describe('/sessions（桌面）', () => {
  it('列出任务并在已绑定时标记', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter(ITEMS));
    ctx.state.bindings.u1 = { sessionId: 'd1', title: '任务一', boundAt: 1 };
    expect(await dispatchCommand(ctx, '/sessions')).toBe(true);
    expect(replies[0]).toContain('1) 任务一');
    expect(replies[0]).toContain('（已绑定）');
    expect(replies[0]).toContain('2) 任务二');
  });
});

describe('/sessions（桌面）异常与空态', () => {
  it('空列表提示', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter([]));
    expect(await dispatchCommand(ctx, '/sessions')).toBe(true);
    expect(replies[0]).toContain('暂无可绑定的任务');
  });

  it('适配器缺少远端列表能力时提示不支持', async () => {
    const adapter = desktopAdapter([]);
    delete (adapter as { listRemoteSessions?: unknown }).listRemoteSessions;
    const { ctx, replies } = makeCtx(adapter);
    expect(await dispatchCommand(ctx, '/sessions')).toBe(true);
    expect(replies[0]).toContain('不支持会话列表');
  });

  it('列表失败提示桌面端检查', async () => {
    const adapter = desktopAdapter([]);
    (adapter.listRemoteSessions as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'));
    const { ctx, replies } = makeCtx(adapter);
    expect(await dispatchCommand(ctx, '/sessions')).toBe(true);
    expect(replies[0]).toContain('无法列出桌面任务');
  });
});

describe('/model（桌面）', () => {
  it('不支持模型选择的后端给出提示', async () => {
    const adapter = desktopAdapter();
    (adapter as { capabilities: { modelSwitch: string } }).capabilities.modelSwitch = 'none';
    const { ctx, replies } = makeCtx(adapter);
    expect(await dispatchCommand(ctx, '/model')).toBe(true);
    expect(replies[0]).toContain('不支持在微信侧选择模型');
  });
  it('列表带桌面模式语义说明', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter());
    expect(await dispatchCommand(ctx, '/model')).toBe(true);
    expect(replies[0]).toContain('桌面模式');
    expect(replies[0]).toContain('不会同步');
  });

  it('选择模型写入 state 并提示按消息生效', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter());
    expect(await dispatchCommand(ctx, '/model 2')).toBe(true);
    expect(ctx.state.models.u1).toBe('glm-5.3');
    expect(replies[0]).toContain('已切换模型');
    expect(replies[0]).toContain('桌面模式');
  });
});

describe('/status 与 /help（桌面）', () => {
  it('status 展示桌面连接、权限与绑定', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter());
    ctx.state.bindings.u1 = { sessionId: 'd1', title: '任务一', boundAt: 1 };
    expect(await dispatchCommand(ctx, '/status')).toBe(true);
    expect(replies[0]).toContain('qoder-desktop');
    expect(replies[0]).toContain('桌面连接：已连接');
    expect(replies[0]).toContain('绑定任务');
  });

  it('help 标注桌面能力差异与不兼容命令', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter());
    expect(await dispatchCommand(ctx, '/help')).toBe(true);
    expect(replies[0]).toContain('当前后端：qoder-desktop');
    expect(replies[0]).toContain('/switch 与 /bind 等价');
    expect(replies[0]).toContain('不支持 /rename、/delete');
    expect(formatHelp()).toContain('/bind');
  });

  it('CLI help 标注 /bind /unbind 仅桌面可用', async () => {
    const cli = createQoderCliAdapter(makeConfig());
    const { ctx, replies } = makeCtx(cli);
    expect(await dispatchCommand(ctx, '/help')).toBe(true);
    expect(replies[0]).toContain('/bind、/unbind 仅桌面模式可用');
  });
});

describe('桌面模式下 /switch 与 /bind 对齐', () => {
  it('/switch 无参数列出桌面任务（与 /bind 一致）', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter(ITEMS));
    expect(await dispatchCommand(ctx, '/switch')).toBe(true);
    expect(replies[0]).toContain('可切换的桌面任务');
    expect(replies[0]).toContain('1) 任务一');
  });

  it('/switch <序号> 绑定并切换桌面任务', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter(ITEMS));
    expect(await dispatchCommand(ctx, '/switch 2')).toBe(true);
    expect(ctx.state.bindings.u1).toMatchObject({ sessionId: 'd2', title: '任务二' });
    expect(replies[0]).toContain('已绑定并切换到桌面任务');
  });

  it('/switch 非法序号提示', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter(ITEMS));
    expect(await dispatchCommand(ctx, '/switch 9')).toBe(true);
    expect(replies[0]).toContain('序号无效');
  });
});

describe('CLI 专属命令门禁（桌面）', () => {
  it('/rename /delete 仍提示不支持', async () => {
    const { ctx, replies } = makeCtx(desktopAdapter());
    expect(await dispatchCommand(ctx, '/rename x')).toBe(true);
    expect(await dispatchCommand(ctx, '/delete 1')).toBe(true);
    expect(replies.join('\n')).toContain('/rename 仅 CLI 后端可用');
    expect(replies.join('\n')).toContain('/delete 仅 CLI 后端可用');
  });

  it('命令注册表包含 /bind 与 /unbind', () => {
    expect(COMMANDS.some((command) => command.name === '/bind')).toBe(true);
    expect(COMMANDS.some((command) => command.name === '/unbind')).toBe(true);
  });
});
