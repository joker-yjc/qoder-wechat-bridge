/**
 * 桥接插件生命周期：由 Qoder CN 桌面端托管启停
 * activate → 以 desktop 后端启动桥接服务；deactivate → 停止并排空
 * 凭据仅从 QODER_SDK_CREDENTIAL_FILE 读取，不复制、不落盘
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serviceEntry = path.join(here, '..', 'dist', 'bridge', 'service.js');

let pending;
let handle;
let stopping;

/**
 * 桌面端拉升入口（幂等）
 * @returns {Promise<void>}
 */
export function activate() {
  if (stopping) return Promise.reject(new Error('PLUGIN_CHANNEL_CLOSED'));
  pending ??= (async () => {
    if (!process.env.QODER_SDK_CREDENTIAL_FILE?.trim()) {
      process.stderr.write('PLUGIN_SDK_CREDENTIAL_MISSING\n');
      throw new Error('PLUGIN_SDK_CREDENTIAL_MISSING');
    }
    const { runService } = await import(serviceEntry);
    handle = await runService({ backend: 'desktop' });
    if (stopping) {
      await handle.stop().catch(() => undefined);
      handle = undefined;
    }
  })();
  return pending;
}

/**
 * 桌面端停止入口（幂等）
 * @returns {Promise<void>}
 */
export function deactivate() {
  stopping ??= (async () => {
    try {
      await pending;
    } catch {
      // activate 失败时也允许停止
    }
    await handle?.stop().catch(() => undefined);
    handle = undefined;
  })();
  return stopping;
}
