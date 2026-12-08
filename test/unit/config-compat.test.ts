/**
 * 配置四入口兼容测试：旧 env、CLI 参数映射、旧扁平覆盖、DEFAULT_CONFIG getter
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyConfigOverrides,
  DEFAULT_CONFIG,
  loadConfig,
  resolveBackend,
  type Config,
} from '../../src/config.js';
import { overridesFromFlags, parseArgs } from '../../src/cli-flags.js';

let root = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-compat-'));
  process.env.QWB_CONFIG_DIR = path.join(root, 'config');
  process.env.QWB_STATE_DIR = path.join(root, 'state');
  fs.mkdirSync(process.env.QWB_CONFIG_DIR, { recursive: true });
});

afterEach(() => {
  const keys = Object.keys(process.env).filter(
    (key) => key.startsWith('QWB_') || key === 'QODER_SDK_CREDENTIAL_FILE',
  );
  for (const key of keys) delete process.env[key];
  fs.rmSync(root, { recursive: true, force: true });
});

describe('旧环境变量兼容', () => {
  it('8 个旧名全部生效', () => {
    process.env.QWB_QODER_BIN = 'qoderclicn';
    process.env.QWB_MODEL = 'glm-5.3';
    process.env.QWB_PERMISSION_MODE = 'auto';
    process.env.QWB_CWD = '/work';
    process.env.QWB_MEMORY = '0';
    process.env.QWB_PERSONA_FILE = '/tmp/p.md';
    process.env.QWB_TIMEOUT_MS = '1234';
    process.env.QWB_PREFLIGHT_VERSION_TIMEOUT_MS = '1500';
    const config = loadConfig();
    expect(config.cli).toMatchObject({
      bin: 'qoderclicn',
      model: 'glm-5.3',
      permissionMode: 'auto',
      cwd: '/work',
      memory: false,
      personaFile: '/tmp/p.md',
      timeoutMs: 1234,
      preflightTimeoutMs: 1500,
    });
  });

  it('新名优先于旧名', () => {
    process.env.QWB_QODER_BIN = 'old-bin';
    process.env.QWB_CLI_BIN = 'new-bin';
    process.env.QWB_PERMISSION_MODE = 'auto';
    process.env.QWB_CLI_PERMISSION_MODE = 'default';
    const config = loadConfig();
    expect(config.cli.bin).toBe('new-bin');
    expect(config.cli.permissionMode).toBe('default');
  });

  it('桌面组环境变量生效', () => {
    process.env.QWB_DESKTOP_PROFILE = 'qoder-cn';
    process.env.QWB_DESKTOP_MODEL = 'glm-5.3';
    process.env.QWB_DESKTOP_PERMISSION_MODE = 'auto';
    process.env.QWB_DESKTOP_TIMEOUT_MS = '30000';
    process.env.QWB_DESKTOP_SESSION_TITLE = '我的桥接';
    process.env.QWB_DESKTOP_CREDENTIAL_FILE = '/tmp/cred.json';
    const config = loadConfig();
    expect(config.desktop).toMatchObject({
      profile: 'qoder-cn',
      model: 'glm-5.3',
      permissionMode: 'auto',
      timeoutMs: 30_000,
      sessionTitle: '我的桥接',
      credentialFile: '/tmp/cred.json',
    });
  });
});

describe('CLI 参数映射（参数名保持）', () => {
  it('现有 run 参数全部映射到 cli.*', () => {
    const { flags } = parseArgs([
      '--cwd',
      '/work',
      '--permission-mode',
      'auto',
      '--model',
      'glm-5.3',
      '--qoder-bin',
      'qoderclicn',
      '--timeout-ms',
      '1234',
    ]);
    expect(overridesFromFlags(flags)).toEqual({
      cli: { cwd: '/work', permissionMode: 'auto', model: 'glm-5.3', bin: 'qoderclicn', timeoutMs: 1234 },
    });
  });

  it('支持 --key=value、短参数与位置参数', () => {
    const { positionals, flags } = parseArgs(['run', '--owner=u9', '-v']);
    expect(positionals).toEqual(['run']);
    expect(flags.get('owner')).toBe('u9');
    expect(flags.get('v')).toBe('true');
    expect(overridesFromFlags(parseArgs(['--owner=u9']).flags)).toEqual({ ownerUserId: 'u9' });
  });

  it('共享参数映射不变', () => {
    const { flags } = parseArgs(['--owner', 'u1', '--allow', 'a,b', '--base-url', 'https://x', '--inbox-dir', '/i']);
    expect(overridesFromFlags(flags)).toEqual({
      ownerUserId: 'u1',
      allowFrom: ['a', 'b'],
      baseUrl: 'https://x',
      inboxDir: '/i',
    });
  });
});

describe('旧扁平覆盖与默认值视图', () => {
  it('applyConfigOverrides 接受旧扁平覆盖', () => {
    const config = applyConfigOverrides(DEFAULT_CONFIG, { qoderBin: 'qoderclicn', memoryEnabled: false } as never);
    expect(config.cli.bin).toBe('qoderclicn');
    expect(config.cli.memory).toBe(false);
  });

  it('空覆盖不会重置已加载的 cli 组（Block 回归）', () => {
    const base = applyConfigOverrides(DEFAULT_CONFIG, { cli: { bin: 'qoderclicn', cwd: '/w' } });
    const kept = applyConfigOverrides(base, {});
    expect(kept.cli.bin).toBe('qoderclicn');
    expect(kept.cli.cwd).toBe('/w');
    const partial = applyConfigOverrides(base, { cli: { permissionMode: 'auto' } });
    expect(partial.cli.bin).toBe('qoderclicn');
    expect(partial.cli.permissionMode).toBe('auto');
    const legacyOnly = applyConfigOverrides(base, { qoderBin: 'qodercli' } as never);
    expect(legacyOnly.cli.bin).toBe('qodercli');
    expect(legacyOnly.cli.cwd).toBe('/w');
  });

  it('DEFAULT_CONFIG 旧键 getter 返回 cli.* 等效值', () => {
    expect(DEFAULT_CONFIG.qoderBin).toBe(DEFAULT_CONFIG.cli.bin);
    expect(DEFAULT_CONFIG.permissionMode).toBe(DEFAULT_CONFIG.cli.permissionMode);
    expect(DEFAULT_CONFIG.qoderTimeoutMs).toBe(DEFAULT_CONFIG.cli.timeoutMs);
    expect(DEFAULT_CONFIG.preflightVersionTimeoutMs).toBe(DEFAULT_CONFIG.cli.preflightTimeoutMs);
    // getter 不参与序列化
    expect(JSON.parse(JSON.stringify(DEFAULT_CONFIG)).qoderBin).toBeUndefined();
  });
});

describe('后端解析', () => {
  const base = (backend: Config['backend']): Pick<Config, 'backend'> => ({ backend });
  it('显式配置优先', () => {
    expect(resolveBackend(base('cli'), { QODER_SDK_CREDENTIAL_FILE: '/x' })).toBe('cli');
    expect(resolveBackend(base('desktop'), {})).toBe('desktop');
  });
  it('auto 按凭据 env 探测', () => {
    expect(resolveBackend(base('auto'), {})).toBe('cli');
    expect(resolveBackend(base('auto'), { QODER_SDK_CREDENTIAL_FILE: '/x' })).toBe('desktop');
  });
});
