/**
 * 适配器注册表：按 config.backend 解析唯一适配器
 * desktop 适配器惰性动态加载，无桌面环境零成本
 * @module adapters/registry
 */
import type { Config } from '../config.js';
import { resolveBackend } from '../config.js';
import type { runQoder } from '../bridge/qoder.js';
import { createQoderCliAdapter } from './qoder-cli.js';
import type { AgentAdapter } from './types.js';

/** 解析结果 */
export interface AdapterResolution {
  adapter: AgentAdapter;
  backend: 'cli' | 'desktop';
}

/** 可注入依赖（单测） */
export interface ResolveAdapterDeps {
  runQoder?: typeof runQoder;
  /** 透传给桌面适配器的创建依赖（env/home/platform 等，单测隔离用） */
  desktop?: import('./qoder-desktop/transport.js').DesktopAdapterDeps;
}

/**
 * 解析当前应使用的适配器
 * @param config - 完整配置
 * @param deps - 可注入依赖
 * @returns 适配器与生效后端
 */
export async function resolveAdapter(config: Config, deps: ResolveAdapterDeps = {}): Promise<AdapterResolution> {
  const backend = resolveBackend(config);
  if (backend === 'cli') {
    return { backend, adapter: createQoderCliAdapter(config, deps.runQoder) };
  }
  const { createDesktopAdapter } = await import('./qoder-desktop/transport.js');
  const adapter = await createDesktopAdapter(config, deps.desktop);
  return { backend, adapter };
}
