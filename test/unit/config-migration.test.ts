/**
 * 配置迁移测试：旧扁平 config.json → cli.* 分组，等价性/幂等/备份/容错
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configDir, configPath, loadConfig, loadState, migrateLegacyConfig, saveConfig, statePath } from '../../src/config.js';

let root = '';
const SNAPSHOT = path.join(process.cwd(), 'test', 'fixtures', 'config.pre-v0.7.snapshot.json');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-migrate-'));
  process.env.QWB_CONFIG_DIR = path.join(root, 'config');
  process.env.QWB_STATE_DIR = path.join(root, 'state');
  fs.mkdirSync(configDir(), { recursive: true });
});

afterEach(() => {
  delete process.env.QWB_CONFIG_DIR;
  delete process.env.QWB_STATE_DIR;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('旧扁平配置迁移', () => {
  it('真实配置快照迁移后 CLI 生效值逐项一致', () => {
    fs.copyFileSync(SNAPSHOT, configPath());
    const config = loadConfig();
    expect(config.cli).toMatchObject({
      bin: 'qoderclicn',
      model: '',
      permissionMode: 'bypass_permissions',
      cwd: '',
      memory: true,
      personaFile: '/Users/example/.config/qoder-wechat-bridge/persona.md',
      timeoutMs: 600_000,
      preflightTimeoutMs: 5_000,
    });
    expect(config.backend).toBe('auto');
    expect(config.desktop.permissionMode).toBe('bypass_permissions');
    expect(config.token).toBe('REDACTED');
  });

  it('迁移会备份原文件并以新结构写回（幂等）', () => {
    fs.copyFileSync(SNAPSHOT, configPath());
    loadConfig();
    const backups = fs
      .readdirSync(configDir())
      .filter((name) => name.startsWith('config.pre-v0.7.') && name.endsWith('.json'));
    expect(backups).toHaveLength(1);
    const written = JSON.parse(fs.readFileSync(configPath(), 'utf-8')) as Record<string, unknown>;
    expect(written.cli).toBeTruthy();
    expect(written.qoderBin).toBeUndefined();
    // 再次加载不重复迁移
    loadConfig();
    const backupsAfter = fs
      .readdirSync(configDir())
      .filter((name) => name.startsWith('config.pre-v0.7.'));
    expect(backupsAfter).toHaveLength(1);
  });

  it('未知顶层字段迁移时保留', () => {
    const raw = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf-8')) as Record<string, unknown>;
    raw.customFlag = { hello: 'world' };
    fs.writeFileSync(configPath(), JSON.stringify(raw));
    loadConfig();
    const written = JSON.parse(fs.readFileSync(configPath(), 'utf-8')) as Record<string, unknown>;
    expect(written.customFlag).toEqual({ hello: 'world' });
  });

  it('非法 JSON 维持现状：使用默认值且不覆写原文件', () => {
    fs.writeFileSync(configPath(), '{not-json');
    const config = loadConfig();
    expect(config.cli.bin).toBe('qodercli');
    expect(fs.readFileSync(configPath(), 'utf-8')).toBe('{not-json');
  });

  it('异常类型字段归一：backend/非法组值回落默认', () => {
    fs.writeFileSync(
      configPath(),
      JSON.stringify({
        backend: 'weird',
        cli: { bin: 123, memory: 'yes', timeoutMs: -1, preflightTimeoutMs: 'x' },
        desktop: { profile: 'bad', permissionMode: 42, timeoutMs: 0 },
        sessionListLimit: -3,
        errorDedupWindowMs: 'NaN',
      }),
    );
    const config = loadConfig();
    expect(config.backend).toBe('auto');
    expect(config.cli.bin).toBe('qodercli');
    expect(config.cli.memory).toBe(true);
    expect(config.cli.timeoutMs).toBe(600_000);
    expect(config.cli.preflightTimeoutMs).toBe(5_000);
    expect(config.desktop.profile).toBe('auto');
    expect(config.desktop.permissionMode).toBe('bypass_permissions');
    expect(config.desktop.timeoutMs).toBe(600_000);
    expect(config.sessionListLimit).toBe(10);
    expect(config.errorDedupWindowMs).toBe(600_000);
  });

  it('migrateLegacyConfig 对非法旧文件返回 false', () => {
    const legacy = path.join(root, 'legacy-bad.json');
    fs.writeFileSync(legacy, '{oops');
    expect(migrateLegacyConfig(legacy)).toBe(false);
  });

  it('状态归一：损坏的会话/绑定/最近失败被丢弃或修正', () => {
    fs.mkdirSync(path.dirname(statePath()), { recursive: true });
    fs.writeFileSync(
      statePath(),
      JSON.stringify({
        sessions: { a: { sessionId: 's1', updatedAt: 1, turns: 2, adapter: 'qoder-desktop', authorityEndpointId: 'ep' }, b: {} },
        bindings: { u1: { sessionId: 'd1', title: 't', boundAt: 5 }, u2: {} },
        lastFailure: { kind: 'exit', errorClass: 'auth', errorCode: 'X1', exitCode: 'bad', at: 1, taskId: 't1' },
      }),
    );
    const state = loadState();
    expect(state.sessions.a).toMatchObject({ sessionId: 's1', adapter: 'qoder-desktop', authorityEndpointId: 'ep' });
    expect(state.sessions.b).toBeUndefined();
    expect(state.bindings.u1).toMatchObject({ sessionId: 'd1', title: 't', boundAt: 5 });
    expect(state.bindings.u2).toBeUndefined();
    expect(state.lastFailure).toMatchObject({ errorClass: 'auth', exitCode: null, taskId: 't1' });
    expect(state.lastFailure?.errorCode).toBe('X1');
  });

  it('组内逐字段合并：手写半个 cli 对象不丢默认字段', () => {
    saveConfig({
      backend: 'cli',
      baseUrl: 'https://example.test',
      token: '',
      botId: '',
      ownerUserId: '',
      allowFrom: [],
      allowFirstSender: false,
      inboxDir: '/tmp/inbox',
      ttsVoice: 'Tingting',
      typingKeepAliveMs: 5_000,
      maxReplyChars: 2_000,
      maxRepliesPerTurn: 9,
      pollTimeoutMs: 35_000,
      outboxMaxItems: 200,
      outboxTtlMs: 86_400_000,
      poisonMaxAttempts: 3,
      transientMaxAttempts: 10,
      quarantineMaxItems: 500,
      quarantineTtlMs: 604_800_000,
      userErrorMaxChars: 300,
      errorDedupWindowMs: 600_000,
      diagnosticMaxBytes: 65_536,
      diagnosticRetentionDays: 7,
      sessionListLimit: 10,
      cli: { bin: 'qoderclicn' } as never,
      desktop: {} as never,
    } as never);
    const config = loadConfig();
    expect(config.cli.bin).toBe('qoderclicn');
    expect(config.cli.permissionMode).toBe('dont_ask');
    expect(config.cli.timeoutMs).toBe(600_000);
    expect(config.desktop.permissionMode).toBe('bypass_permissions');
  });
});
