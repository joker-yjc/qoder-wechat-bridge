/**
 * /bind 处理器：列出桌面任务并绑定到当前微信对话（仅桌面模式）
 * @module bridge/commands/bind
 */
import { formatAge } from '../../status.js';
import type { RemoteSessionInfo } from '../../adapters/types.js';
import type { CommandContext, CommandHandler } from './types.js';

/**
 * 桌面任务列表/绑定核心：/bind 与 /switch（桌面模式）共用，保证语义对齐
 * @param ctx - 命令上下文
 * @param arg - 序号（空则列出清单）
 * @returns 是否已处理
 */
export async function bindRemoteSession(ctx: CommandContext, arg: string): Promise<boolean> {
  {
    const adapter = ctx.adapter;
    if (adapter.id === 'qoder-cli' || !adapter.capabilities.sessionBinding || !adapter.listRemoteSessions) {
      await ctx.reply('当前后端不支持任务绑定（仅桌面模式可用）。');
      return true;
    }
    let items: RemoteSessionInfo[];
    try {
      items = await adapter.listRemoteSessions();
    } catch (err) {
      ctx.log.warn('绑定列表获取失败', { userId: ctx.userId, error: String(err) });
      await ctx.reply('无法获取桌面任务列表：请确认 Qoder CN 桌面端正在运行后重试。');
      return true;
    }
    const limit = Math.max(1, Math.min(ctx.config.sessionListLimit, 10));
    const shown = items.slice(0, limit);
    if (!arg) {
      if (shown.length === 0) {
        await ctx.reply('桌面端暂无可绑定的任务。发送一条消息创建新任务，或先在桌面端创建任务。');
        return true;
      }
      const lines = shown.map((item, index) => {
        const age = item.updatedAt > 0 ? ` · ${formatAge(Date.now() - item.updatedAt)}前` : '';
        return `${index + 1}) ${item.title}${age}`;
      });
      await ctx.reply(['可切换的桌面任务（回复 /switch <序号> 或 /bind <序号>）：', ...lines].join('\n'));
      return true;
    }
    const index = Number(arg);
    if (!Number.isInteger(index) || index < 1 || index > shown.length) {
      await ctx.reply(`序号无效：${arg}。先发 /bind 查看列表。`);
      return true;
    }
    const target = shown[index - 1]!;
    ctx.state.bindings[ctx.userId] = {
      sessionId: target.sessionId,
      title: target.title,
      boundAt: Date.now(),
    };
    const prev = ctx.state.sessions[ctx.userId];
    ctx.state.sessions[ctx.userId] = {
      sessionId: target.sessionId,
      updatedAt: Date.now(),
      turns: prev?.turns ?? 0,
      adapter: adapter.id,
    };
    ctx.persistState();
    ctx.log.info('已切换桌面任务', { userId: ctx.userId, sessionId: target.sessionId });
    await ctx.reply(
      `已绑定并切换到桌面任务「${target.title}」，之后的微信消息会投递到该任务。\n发送 /unbind 解除绑定。`,
    );
    return true;
  }
}

/** /bind 命令处理器（变更类，要求空闲；桌面模式与 /switch 等价） */
export const bindCommand: CommandHandler = {
  def: { name: '/bind', usage: '/bind [序号]', description: '查看并切换桌面端任务（桌面模式，/switch 同义）' },
  acceptsArgs: true,
  requiresIdle: true,
  handle: async (ctx, text) => bindRemoteSession(ctx, text.trim().slice('/bind'.length).trim()),
};
