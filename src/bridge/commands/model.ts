/**
 * /model 处理器：列出可用模型；带参数则切换，default 恢复 Auto
 * 桌面模式按消息携带 model（桌面 UI 显示不同步）
 * @module bridge/commands/model
 */
import { formatModelList, resolveModel } from '../../models.js';
import type { CommandHandler } from './types.js';

/** /model 命令处理器 */
export const modelCommand: CommandHandler = {
  def: {
    name: '/model',
    usage: '/model [序号|名称|default]',
    description: '列出可用模型；带参数则切换，default 恢复默认',
  },
  acceptsArgs: true,
  handle: async (ctx, text) => {
    const adapter = ctx.adapter;
    if (adapter.capabilities.modelSwitch === 'none') {
      await ctx.reply('当前后端不支持在微信侧选择模型。');
      return true;
    }
    const isDesktop = adapter.capabilities.modelSwitch === 'message';
    const defaultModel = isDesktop ? ctx.config.desktop.model : ctx.config.cli.model;
    const suffix = isDesktop ? '\n桌面模式：模型按消息生效，桌面端 UI 的模型显示不会同步。' : '';
    const arg = text.trim().slice('/model'.length).trim();
    if (!arg) {
      const catalog = ctx.deps.listModels(ctx.config.cli.bin);
      await ctx.reply(`${formatModelList(catalog, ctx.state.models[ctx.userId] ?? defaultModel)}${suffix}`);
      return true;
    }
    if (['default', 'auto', '默认'].includes(arg.toLowerCase())) {
      delete ctx.state.models[ctx.userId];
      ctx.persistState();
      await ctx.reply(`已恢复默认模型。${suffix}`);
      return true;
    }
    const catalog = ctx.deps.listModels(ctx.config.cli.bin);
    const resolved = resolveModel(arg, catalog);
    if (!resolved.ok) {
      await ctx.reply(`未找到模型：${arg}\n发送 /model 查看可用列表。`);
      return true;
    }
    ctx.state.models[ctx.userId] = resolved.option.id;
    ctx.persistState();
    await ctx.reply(`已切换模型：${resolved.option.label}\n下一条任务起生效。${suffix}`);
    return true;
  },
};
