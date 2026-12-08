/**
 * qwb plugin status：插件安装/凭据/握手状态
 * @module plugin/status
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '../config.js';
import { ApplicationSdk, SdkError } from '../adapters/qoder-desktop/sdk.js';
import { selectDesktopProfile } from '../adapters/qoder-desktop/profile.js';
import { resolveCredentialFile } from '../adapters/qoder-desktop/transport.js';
import { mapDesktopError } from '../adapters/qoder-desktop/errors.js';

/** 插件包名 */
export const PLUGIN_NAME = 'qoder-wechat-bridge';

/** 状态查询依赖（单测） */
export interface PluginStatusDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  sdkConnect?: typeof ApplicationSdk.connect;
}

/** 安装记录摘要 */
interface InstalledRecord {
  key: string;
  installPath: string;
  version: string;
}

/**
 * 读取插件安装记录
 * @param home - 用户目录
 * @param platform - 平台
 * @returns 安装记录（未安装为空）
 */
function findInstalled(configDir: string): InstalledRecord[] {
  const file = path.join(configDir, 'plugins', 'installed_plugins_v2.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
      plugins?: Record<string, Array<{ installPath?: string; version?: string }>>;
    };
    const out: InstalledRecord[] = [];
    for (const [key, entries] of Object.entries(parsed.plugins ?? {})) {
      if (!key.startsWith(`${PLUGIN_NAME}@`)) continue;
      for (const entry of entries ?? []) {
        out.push({
          key,
          installPath: typeof entry.installPath === 'string' ? entry.installPath : '',
          version: typeof entry.version === 'string' ? entry.version : '',
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 描述插件状态（用于终端输出）
 * @param config - 配置
 * @param deps - 可注入依赖
 * @returns 输出行与连通性
 */
export async function describePluginStatus(
  config: Config,
  deps: PluginStatusDeps = {},
): Promise<{ lines: string[]; connected: boolean }> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? os.homedir();
  const sdkConnect = deps.sdkConnect ?? ApplicationSdk.connect;
  const lines: string[] = [];
  let profile;
  try {
    profile = await selectDesktopProfile(config.desktop.profile, env);
    lines.push(`桌面 Profile：${profile.id}（${profile.displayName}）`);
  } catch (err) {
    lines.push(`桌面 Profile：不可用（${String(err instanceof Error ? err.message : err)}）`);
    return { lines, connected: false };
  }
  const configDirCandidates = profile.configDirCandidates(home, platform);
  const installed = configDirCandidates.flatMap((dir) => findInstalled(dir));
  if (installed.length === 0) {
    lines.push('插件安装：未安装（执行 qwb plugin install）');
  } else {
    lines.push(`插件安装：已安装 ${installed.map((item) => `${item.key} v${item.version || '?'}`).join('；')}`);
  }
  const credentialFile = resolveCredentialFile(config, profile, env, platform, home);
  if (!credentialFile) {
    lines.push('SDK 凭据：未找到（请在桌面端完成「插件 SDK 授权确认」）');
    lines.push('提示：首次安装后需在 Qoder CN 桌面端点击授权，桌面端会生成凭据并拉起桥接插件。');
    return { lines, connected: false };
  }
  lines.push(`SDK 凭据：${credentialFile}`);
  try {
    const sdk = await sdkConnect({ credentialFile, profile, handshakeTimeoutMs: 3_000 });
    try {
      const descriptor = sdk.descriptor;
      lines.push(`SDK 连接：已连接（endpointId=${descriptor.endpointId}，product=${descriptor.productId}）`);
      const value = await sdk.invoke<{ items?: unknown[] }>(
        profile.methods.list,
        { authorityEndpointId: descriptor.endpointId, limit: 3 },
        { timeoutMs: 5_000 },
      );
      const items = Array.isArray(value?.items) ? value.items : [];
      if (items.length === 0) {
        lines.push('桌面任务：暂无');
      } else {
        lines.push('桌面任务（前 3 条）：');
        for (const item of items) {
          const record = (item ?? {}) as Record<string, unknown>;
          const title = typeof record.title === 'string' && record.title ? record.title : '未命名会话';
          const ref = (record.session ?? {}) as Record<string, unknown>;
          const id = typeof ref.sessionId === 'string' ? ref.sessionId : '';
          lines.push(`  · ${title}${id ? `（${id.slice(0, 8)}…）` : ''}`);
        }
      }
    } finally {
      await sdk.close().catch(() => undefined);
    }
    return { lines, connected: true };
  } catch (err) {
    const code = err instanceof SdkError ? err.code : 'DESKTOP_UNKNOWN';
    const failure = mapDesktopError(err, { timeoutMs: config.desktop.timeoutMs, maxChars: 200 });
    lines.push(`SDK 连接：失败（${code}）`);
    lines.push(`原因：${failure.error}`);
    return { lines, connected: false };
  }
}
