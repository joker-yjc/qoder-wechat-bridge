/**
 * qwb plugin install/uninstall：桌面插件包引导与注册表清理
 * 说明：CLI 目录安装不会触发桌面端「插件 SDK 安装/授权」事务，install 只做 zip 定位与上传引导；
 * 真正的桌面安装必须经 Qoder CN 扩展页上传 zip（安装器会弹授权确认）。
 * @module plugin/install
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'cross-spawn';
import type { Config } from '../config.js';
import { PLUGIN_NAME } from './status.js';

/** 安装/卸载依赖（单测） */
export interface PluginInstallDeps {
  /** 直接指定 zip 路径（单测/自定义分发） */
  zipPath?: string;
  /** 搜索 dist-plugin 的目录覆盖（单测） */
  searchDir?: string;
  spawnFn?: typeof spawn;
}

/**
 * 包根目录（dist/plugin/ → 包根）
 * @returns 绝对路径
 */
function packageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/**
 * 定位可上传的插件 zip：优先 deps 指定，其次包根 dist-plugin 下最新的 qoder-wechat-bridge-*.zip
 * @param deps - 可注入依赖
 * @returns zip 绝对路径；未找到为空串
 */
export function resolvePluginZip(deps: PluginInstallDeps = {}): string {
  if (deps.zipPath) return deps.zipPath;
  const dir = deps.searchDir ?? path.join(packageRoot(), 'dist-plugin');
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return '';
  }
  const zips = entries
    .filter((name) => /^qoder-wechat-bridge-.*\.zip$/.test(name))
    .map((name) => {
      const full = path.join(dir, name);
      let mtime = 0;
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch {
        // 忽略无法 stat 的文件
      }
      return { full, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return zips[0]?.full ?? '';
}

/**
 * 桌面插件安装引导：定位 zip 并输出上传/授权步骤（不写注册表、不触发授权）
 * @param _config - 配置（保留签名兼容）
 * @param deps - 可注入依赖
 * @returns 输出行与成功标记
 */
export async function installPlugin(
  _config: Config,
  deps: PluginInstallDeps = {},
): Promise<{ ok: boolean; lines: string[] }> {
  const zip = resolvePluginZip(deps);
  const lines: string[] = [];
  if (!zip || !fs.existsSync(zip)) {
    lines.push('未找到桌面插件 zip。');
    lines.push('请先执行 npm run build（会自动产出 dist-plugin/qoder-wechat-bridge-<版本>.zip），');
    lines.push('或从 GitHub Release 下载同名 zip。');
    return { ok: false, lines };
  }
  lines.push(`插件包：${zip}`);
  lines.push('桌面安装（推荐，且是唯一能完成 SDK 授权的方式）：');
  lines.push('  1. 打开 Qoder CN → 扩展/插件页');
  lines.push('  2. 选择「上传本地插件」，选中上面的 zip');
  lines.push('  3. 在「插件 SDK 授权确认」弹窗点接受（人工操作，Agent 不能代点）');
  lines.push('  4. 运行 qwb plugin status 校验凭据与握手');
  lines.push('提示：CLI 的目录安装只写注册表、不会触发授权，已不再使用。');
  return { ok: true, lines };
}

/**
 * 卸载桥接插件（清理 CLI 注册表中的本地安装记录）
 * @param config - 配置（决定 CLI bin）
 * @param deps - 可注入依赖
 * @returns 输出行与成功标记
 */
export async function uninstallPlugin(
  config: Config,
  deps: PluginInstallDeps = {},
): Promise<{ ok: boolean; lines: string[] }> {
  const spawnFn = deps.spawnFn ?? spawn;
  const lines: string[] = [];
  // 桌面插件安装在 CN 桌面注册表：优先配置 bin，失败再尝试 qoderclicn
  const bins = Array.from(new Set([config.cli.bin, 'qoderclicn']));
  let result: { code: number | null; stdout: string; stderr: string } = { code: null, stdout: '', stderr: '' };
  for (const bin of bins) {
    result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawnFn(bin, ['plugins', 'uninstall', PLUGIN_NAME], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (buf: Buffer) => {
      stdout += buf.toString('utf-8');
    });
    child.stderr?.on('data', (buf: Buffer) => {
      stderr += buf.toString('utf-8');
    });
    child.on('error', (err) => resolve({ code: null, stdout, stderr: `${stderr}${String(err)}` }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
    if (result.code === 0) break;
  }
  if (result.code !== 0) {
    lines.push(`卸载命令失败（退出码 ${result.code === null ? '未知' : result.code}）`);
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(-3).join('\n');
    if (detail) lines.push(detail);
    return { ok: false, lines };
  }
  lines.push('插件已从注册表移除；桌面端会随之停止桥接插件进程。');
  lines.push(
    '如需回到 CLI 模式：launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.jcyao.qoder-wechat-bridge.plist，并设置 QWB_BACKEND=cli。',
  );
  return { ok: true, lines };
}
