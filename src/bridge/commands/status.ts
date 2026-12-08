/**
 * /status 处理器：查看后端、连接状态、工作目录、模型、会话/绑定与待补发
 * @module bridge/commands/status
 */
import type { CommandHandler } from './types.js';
import { activeSession } from '../../config.js';

/** /status 命令处理器 */
export const statusCommand: CommandHandler = {
  def: { name: '/status', usage: '/status', description: '查看后端、连接、模型、会话与待补发' },
  handle: async (ctx) => {
    const adapter = ctx.adapter;
    const isDesktop = adapter.id === 'qoder-desktop';
    const status = adapter.getStatus?.();
    const record = activeSession(ctx.state, ctx.userId, adapter.id, ctx.config.cli.bin);
    const binding = ctx.state.bindings[ctx.userId];
    const selectedModel = ctx.state.models[ctx.userId];
    const defaultModel = isDesktop ? ctx.config.desktop.model : ctx.config.cli.model;
    const statusState =
      status?.state === 'ready'
        ? '已连接'
        : status?.state === 'unauthorized'
          ? `未授权${status.detail ? `（${status.detail}）` : ''}`
          : status?.state === 'offline'
            ? `未连接${status.detail ? `（${status.detail}）` : ''}`
            : '未知';
    const lines: string[] = [];
    if (isDesktop) {
      lines.push(
        `后端：${adapter.id}（profile=${status?.profile ?? ctx.config.desktop.profile}）`,
        `桌面连接：${statusState}`,
        `权限模式：${ctx.config.desktop.permissionMode}（映射后透传）`,
        `模型：${selectedModel ?? defaultModel ?? '执行端默认'}（微信侧选择；桌面 UI 显示不同步）`,
      );
      if (binding) {
        lines.push(`绑定任务：「${binding.title || '未命名'}」（${binding.sessionId.slice(0, 8)}…）`);
      }
      lines.push(`桌面会话：${record ? record.sessionId : '（尚未创建）'}`, `累计轮次：${record?.turns ?? 0}`);
    } else {
      lines.push(
        `后端：${adapter.id}`,
        `工作目录：${ctx.workdir()}${ctx.config.cli.cwd.trim() ? '' : '（全局）'}`,
        `CLI：${ctx.config.cli.bin}`,
        `权限模式：${ctx.config.cli.permissionMode}`,
        `模型：${selectedModel ?? defaultModel ?? 'Auto（默认）'}`,
        `Qoder 会话：${record ? record.sessionId : '（尚未创建）'}`,
        `累计轮次：${record?.turns ?? 0}`,
      );
    }
    lines.push(
      `待补发：${ctx.state.outbox.filter((item) => item.toUserId === ctx.userId).length} 条`,
      `隔离区：${ctx.state.quarantine.length} 条`,
      `下行额度：${ctx.state.quota.streak > 0 ? `连续 ${ctx.state.quota.streak} 个窗口耗尽` : '正常'}`,
    );
    await ctx.reply(lines.join('\n'));
    return true;
  },
};
