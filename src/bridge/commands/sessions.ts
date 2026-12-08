/**
 * /sessions 处理器：CLI 列出工作目录会话；桌面模式列出可绑定任务
 * @module bridge/commands/sessions
 */
import { SessionError, formatSessionList } from '../sessions.js';
import type { CommandHandler } from './types.js';
import { activeSession } from '../../config.js';
import { formatAge } from '../../status.js';

/** /sessions 命令处理器（只读，不要求空闲） */
export const sessionsCommand: CommandHandler = {
  def: { name: '/sessions', usage: '/sessions', description: '列出会话（桌面模式为可绑定任务）' },
  requiresIdle: false,
  handle: async (ctx) => {
    const adapter = ctx.adapter;
    if (adapter.id !== 'qoder-cli') {
      if (!adapter.capabilities.sessionBinding || !adapter.listRemoteSessions) {
        await ctx.reply('当前后端不支持会话列表。');
        return true;
      }
      try {
        const items = await adapter.listRemoteSessions();
        const limit = Math.max(1, Math.min(ctx.config.sessionListLimit, 10));
        const shown = items.slice(0, limit);
        if (shown.length === 0) {
          await ctx.reply('桌面端暂无可绑定的任务。发送一条消息创建新任务，或先在桌面端创建任务。');
          return true;
        }
        const binding = ctx.state.bindings[ctx.userId];
        const lines = shown.map((item, index) => {
          const age = item.updatedAt > 0 ? ` · ${formatAge(Date.now() - item.updatedAt)}前` : '';
          const mark = binding?.sessionId === item.sessionId ? '（已绑定）' : '';
          return `${index + 1}) ${item.title}${age}${mark}`;
        });
        await ctx.reply(['桌面任务（回复 /bind <序号> 绑定）：', ...lines].join('\n'));
      } catch (err) {
        ctx.log.warn('桌面任务列表获取失败', { userId: ctx.userId, error: String(err) });
        await ctx.reply('无法列出桌面任务：请确认 Qoder CN 桌面端正在运行后重试。');
      }
      return true;
    }
    try {
      const catalog = ctx.deps.listSessions(ctx.config.cli.bin, ctx.workdir());
      ctx.catalogs.set(ctx.userId, catalog);
      const activeId = activeSession(ctx.state, ctx.userId, adapter.id, ctx.config.cli.bin)?.sessionId;
      await ctx.reply(formatSessionList(catalog, activeId, ctx.config.sessionListLimit));
    } catch (err) {
      const reason = err instanceof SessionError ? err.message : '列出会话失败';
      ctx.log.warn('会话清单获取失败', { userId: ctx.userId, reason });
      await ctx.reply(`无法列出会话：${reason}`);
    }
    return true;
  },
};
