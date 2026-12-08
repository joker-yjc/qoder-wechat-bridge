/**
 * qoder-cli 适配器：包装现有 headless 调用（spawn qodercli），行为与历史版本一致
 * @module adapters/qoder-cli
 */
import type { Config } from '../config.js';
import { runQoder } from '../bridge/qoder.js';
import type { AgentAdapter, AgentCapabilities } from './types.js';

/** qoder-cli 能力位 */
const CAPABILITIES: AgentCapabilities = {
  modelSwitch: 'invocation',
  sessionBinding: false,
  interrupt: true,
  attachments: true,
  workingDirectory: true,
};

/**
 * 创建 qoder-cli 适配器
 * @param config - 完整配置（读取 cli.* 组）
 * @param runFn - 可注入的底层执行函数（单测用）
 * @returns 适配器
 */
export function createQoderCliAdapter(config: Config, runFn: typeof runQoder = runQoder): AgentAdapter {
  return {
    id: 'qoder-cli',
    capabilities: CAPABILITIES,
    async run(input) {
      return runFn({
        prompt: input.prompt,
        cwd: config.cli.cwd.trim() ? config.cli.cwd : undefined,
        sessionId: input.sessionId,
        name: input.name,
        timeoutMs: config.cli.timeoutMs,
        bin: config.cli.bin,
        permissionMode: config.cli.permissionMode,
        model: input.model || config.cli.model || undefined,
        memory: config.cli.memory,
        appendSystemPrompt: input.appendSystemPrompt,
        attachments: input.attachments,
        taskId: input.taskId,
        errorMaxChars: input.errorMaxChars,
        onStart: input.onStart,
      });
    },
  };
}
