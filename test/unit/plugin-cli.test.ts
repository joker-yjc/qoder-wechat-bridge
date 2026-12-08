/**
 * 插件 CLI 测试：install/uninstall 子进程与 status 探测（全部 mock）
 */
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installPlugin, resolvePluginZip, uninstallPlugin } from '../../src/plugin/install.js';
import { describePluginStatus } from '../../src/plugin/status.js';
import { SdkError } from '../../src/adapters/qoder-desktop/sdk.js';
import { makeConfig } from '../helpers/make-config.js';

let root = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-plugin-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * 构造 fake spawn：按给定结果触发 close
 */
function fakeSpawn(result: { code: number; stdout?: string; stderr?: string }) {
  return vi.fn(() => {
    const child = new EventEmitter() as unknown as {
      stdout: EventEmitter;
      stderr: EventEmitter;
      on: (event: string, cb: (...args: unknown[]) => void) => void;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setTimeout(() => {
      if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout));
      if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr));
      (child as unknown as EventEmitter).emit('close', result.code);
    }, 0);
    return child;
  });
}

describe('plugin install（上传引导）', () => {
  it('找到 zip 时输出上传与授权步骤', async () => {
    const zipPath = path.join(root, 'qoder-wechat-bridge-9.9.9.zip');
    fs.writeFileSync(zipPath, 'zip');
    const result = await installPlugin(makeConfig(), { zipPath });
    expect(result.ok).toBe(true);
    const text = result.lines.join('\n');
    expect(text).toContain('插件包');
    expect(text).toContain('上传本地插件');
    expect(text).toContain('授权确认');
    expect(text).toContain('qwb plugin status');
  });

  it('未找到 zip 时提示先 build', async () => {
    const result = await installPlugin(makeConfig(), { searchDir: path.join(root, 'empty-dist') });
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain('npm run build');
  });

  it('resolvePluginZip 取目录下最新的插件 zip', () => {
    const dir = path.join(root, 'dist-plugin');
    fs.mkdirSync(dir, { recursive: true });
    const oldZip = path.join(dir, 'qoder-wechat-bridge-0.1.0.zip');
    const newZip = path.join(dir, 'qoder-wechat-bridge-0.2.0.zip');
    fs.writeFileSync(oldZip, 'a');
    fs.writeFileSync(newZip, 'b');
    fs.writeFileSync(path.join(dir, 'other.zip'), 'c');
    const oldTime = new Date(Date.now() - 60_000);
    fs.utimesSync(oldZip, oldTime, oldTime);
    expect(resolvePluginZip({ searchDir: dir })).toBe(newZip);
  });
});

describe('plugin uninstall', () => {
  it('首个 bin 失败时回退 qoderclicn', async () => {
    const calls: string[] = [];
    let call = 0;
    const spawnFn = vi.fn((bin: string) => {
      calls.push(bin);
      call += 1;
      return fakeSpawn({ code: call === 1 ? 2 : 0 })(bin) as never;
    });
    const result = await uninstallPlugin(makeConfig(), { spawnFn: spawnFn as never });
    expect(result.ok).toBe(true);
    expect(calls.length).toBe(2);
    expect(calls[1]).toBe('qoderclicn');
  });

  it('成功与失败路径', async () => {
    const ok = await uninstallPlugin(makeConfig(), { spawnFn: fakeSpawn({ code: 0 }) as never });
    expect(ok.ok).toBe(true);
    expect(ok.lines.join('\n')).toContain('已从注册表移除');
    const fail = await uninstallPlugin(makeConfig(), {
      spawnFn: fakeSpawn({ code: 2, stderr: 'boom' }) as never,
    });
    expect(fail.ok).toBe(false);
    expect(fail.lines.join('\n')).toContain('卸载命令失败');
  });
});

describe('plugin status', () => {
  it('无凭据时提示授权', async () => {
    const result = await describePluginStatus(makeConfig({ desktop: { credentialFile: '' } }), {
      env: {},
      home: path.join(root, 'empty'),
      platform: 'linux',
    });
    expect(result.connected).toBe(false);
    expect(result.lines.join('\n')).toContain('未找到');
  });

  it('已安装记录展示', async () => {
    const home = path.join(root, 'home2');
    const pluginsDir = path.join(home, '.qoder-cn', 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginsDir, 'installed_plugins_v2.json'),
      JSON.stringify({
        version: 2,
        plugins: { 'qoder-wechat-bridge@local': [{ installPath: '/x', version: '0.7.0' }] },
      }),
    );
    const result = await describePluginStatus(makeConfig({ desktop: { credentialFile: '' } }), {
      env: {},
      home,
      platform: 'linux',
    });
    expect(result.lines.join('\n')).toContain('已安装 qoder-wechat-bridge@local v0.7.0');
  });

  it('握手成功展示 endpoint 与任务标题', async () => {
    const credential = path.join(root, 'cred2.json');
    fs.writeFileSync(credential, '{}', { mode: 0o600 });
    const sdkConnect = vi.fn(async () => ({
      descriptor: { endpointId: 'ep-9', productId: 'qoder-cn', protocolVersion: '1' },
      invoke: vi.fn(async () => ({ items: [{ title: '任务A', session: { sessionId: 'd1' } }] })),
      close: vi.fn(async () => undefined),
    }));
    const result = await describePluginStatus(makeConfig({ desktop: { credentialFile: credential } }), {
      env: {},
      home: path.join(root, 'home3'),
      platform: 'linux',
      sdkConnect: sdkConnect as never,
    });
    expect(result.connected).toBe(true);
    const text = result.lines.join('\n');
    expect(text).toContain('已连接（endpointId=ep-9');
    expect(text).toContain('任务A');
  });

  it('连接成功但无任务时展示暂无', async () => {
    const credential = path.join(root, 'cred-empty.json');
    fs.writeFileSync(credential, '{}', { mode: 0o600 });
    const sdkConnect = vi.fn(async () => ({
      descriptor: { endpointId: 'ep-0', productId: 'qoder-cn', protocolVersion: '1' },
      invoke: vi.fn(async () => ({ items: [] })),
      close: vi.fn(async () => undefined),
    }));
    const result = await describePluginStatus(makeConfig({ desktop: { credentialFile: credential } }), {
      env: {},
      home: path.join(root, 'home5'),
      platform: 'linux',
      sdkConnect: sdkConnect as never,
    });
    expect(result.connected).toBe(true);
    expect(result.lines.join('\n')).toContain('桌面任务：暂无');
  });

  it('桌面 Profile 不支持时提示不可用', async () => {
    const result = await describePluginStatus(makeConfig({ desktop: { profile: 'qoder-intl' } }), {
      env: {},
      home: path.join(root, 'home6'),
      platform: 'linux',
    });
    expect(result.connected).toBe(false);
    expect(result.lines.join('\n')).toContain('桌面 Profile：不可用');
  });

  it('握手未授权展示错误码与指引', async () => {
    const credential = path.join(root, 'cred3.json');
    fs.writeFileSync(credential, '{}', { mode: 0o600 });
    const result = await describePluginStatus(makeConfig({ desktop: { credentialFile: credential } }), {
      env: {},
      home: path.join(root, 'home4'),
      platform: 'linux',
      sdkConnect: (async () => {
        throw new SdkError('SDK_CLIENT_UNAUTHORIZED');
      }) as never,
    });
    expect(result.connected).toBe(false);
    const text = result.lines.join('\n');
    expect(text).toContain('SDK_CLIENT_UNAUTHORIZED');
    expect(text).toContain('授权');
  });
});
