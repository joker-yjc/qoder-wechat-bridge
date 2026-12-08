/**
 * /help 处理器：列出可用命令，并标注当前后端能力差异
 * @module bridge/commands/help
 */
import { formatHelp } from '../../commands.js';
import type { CommandHandler } from './types.js';

/** /help 命令处理器 */
export const helpCommand: CommandHandler = {
  def: { name: '/help', usage: '/help', description: '查看可用命令' },
  handle: async (ctx) => {
    const base = formatHelp();
    const adapter = ctx.adapter;
    const notes =
      adapter.id === 'qoder-desktop'
        ? [
            '',
            '当前后端：qoder-desktop（桌面端）',
            '· /switch 与 /bind 等价：列出并切换桌面任务',
            '· 不支持 /rename、/delete：请在桌面端任务列表里操作',
            '· /model 按消息生效，桌面端 UI 的模型显示不同步',
            '· 审批/追问需到桌面端处理（微信侧仅提示）',
            '· 工作目录/记忆/人设不生效；要操作本机项目请用 /bind 承接桌面任务',
          ]
        : [
            '',
            '当前后端：qoder-cli',
            '· /bind、/unbind 仅桌面模式可用',
            '· 工作目录/记忆/人设只在 CLI 模式生效',
          ];
    await ctx.reply(`${base}\n${notes.join('\n')}`);
    return true;
  },
};
