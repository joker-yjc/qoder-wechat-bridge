/**
 * /unbind 处理器：解除桌面任务绑定（仅桌面模式）
 * @module bridge/commands/unbind
 */
import type { CommandHandler } from './types.js';

/** /unbind 命令处理器（变更类，要求空闲） */
export const unbindCommand: CommandHandler = {
  def: { name: '/unbind', usage: '/unbind', description: '解除当前桌面任务绑定（桌面模式）' },
  requiresIdle: true,
  handle: async (ctx) => {
    const adapter = ctx.adapter;
    if (adapter.id === 'qoder-cli' || !adapter.capabilities.sessionBinding) {
      await ctx.reply('当前后端不支持任务绑定。');
      return true;
    }
    const binding = ctx.state.bindings[ctx.userId];
    if (!binding) {
      await ctx.reply('当前没有绑定桌面任务。');
      return true;
    }
    delete ctx.state.bindings[ctx.userId];
    delete ctx.state.sessions[ctx.userId];
    ctx.persistState();
    ctx.log.info('已解除桌面任务绑定', { userId: ctx.userId, sessionId: binding.sessionId });
    await ctx.reply(`已解除与「${binding.title || '未命名任务'}」的绑定，下一条消息将开始新的桌面会话。`);
    return true;
  },
};
