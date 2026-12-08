/**
 * 桌面错误映射与凭据发现边界测试
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mapDesktopError } from '../../src/adapters/qoder-desktop/errors.js';
import { resolveCredentialFile } from '../../src/adapters/qoder-desktop/transport.js';
import { qoderCnProfile } from '../../src/adapters/qoder-desktop/profiles/qoder-cn.js';
import { SdkError } from '../../src/adapters/qoder-desktop/sdk.js';
import { redactSensitive } from '../../src/diagnostics.js';
import { makeConfig } from '../helpers/make-config.js';

let root = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qwb-derr-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('mapDesktopError', () => {
  const opts = { timeoutMs: 120_000, maxChars: 300 };

  it('超时映射为 timeout 与秒数文案', () => {
    const failure = mapDesktopError(new SdkError('SDK_REQUEST_TIMEOUT'), opts);
    expect(failure.errorKind).toBe('timeout');
    expect(failure.error).toContain('120 秒');
    expect(failure.errorCode).toBe('SDK_REQUEST_TIMEOUT');
  });

  it('连接类错误映射为 spawn', () => {
    for (const code of ['DESKTOP_OFFLINE', 'SDK_CONNECTION_CLOSED', 'SDK_NOT_CONNECTED', 'SDK_ENDPOINT_STALE', 'SDK_ENDPOINT_INVALID']) {
      expect(mapDesktopError(new SdkError(code), opts).errorKind).toBe('spawn');
    }
  });

  it('会话不存在保留 session 关键字供降级', () => {
    const failure = mapDesktopError(new SdkError('CHAT_SESSION_NOT_FOUND'), opts);
    expect(failure.errorDetail).toMatch(/session/i);
    expect(failure.error).toContain('自动新建会话');
  });

  it('已知错误码使用固定文案', () => {
    expect(mapDesktopError(new SdkError('SDK_CLIENT_UNAUTHORIZED'), opts).error).toContain('授权');
    expect(mapDesktopError(new SdkError('SDK_VERSION_TOO_OLD'), opts).error).toContain('升级');
    expect(mapDesktopError(new SdkError('CHAT_SESSION_ATTACHMENT_TOO_LARGE'), opts).error).toContain('大小');
    expect(mapDesktopError(new SdkError('DESKTOP_EMPTY_OUTPUT'), opts).error).toContain('没有可回传');
    expect(mapDesktopError(new SdkError('DESKTOP_MODEL_REJECTED'), opts).error).toContain('模型');
    const offline = mapDesktopError(new SdkError('DESKTOP_OFFLINE'), opts).error;
    expect(offline).toContain('QWB_BACKEND=cli');
    expect(offline).toContain('重新发送');
  });

  it('脱敏覆盖凭据字段关键字', () => {
    const text = 'privateKeyPkcs8Pem: "-----BEGIN..." nonce=abc123456 sig;signature: "zzz999"';
    const redacted = redactSensitive(text);
    expect(redacted).not.toContain('BEGIN');
    expect(redacted).toContain('privateKeyPkcs8Pem=[REDACTED]');
    expect(redacted).not.toContain('abc123456');
  });

  it('未知错误码与非 SdkError 走兜底文案', () => {
    const unknownCode = mapDesktopError(new SdkError('WEIRD_CODE'), opts);
    expect(unknownCode.errorCode).toBe('WEIRD_CODE');
    expect(unknownCode.error).toContain('WEIRD_CODE');
    const unknownError = mapDesktopError(new Error('boom'), opts);
    expect(unknownError.errorCode).toBe('DESKTOP_UNKNOWN');
    expect(unknownError.error).toContain('桌面端调用失败');
  });

  it('错误文案按 maxChars 截断', () => {
    const failure = mapDesktopError(new SdkError('WEIRD_CODE'), { ...opts, maxChars: 10 });
    expect(failure.error.length).toBeLessThanOrEqual(10);
  });
});

describe('resolveCredentialFile', () => {
  const makeCredentialDir = (home: string, clientName: string, mtime?: number): string => {
    const dir = path.join(home, '.qoder-cn', 'app', 'sdk-credentials', 'pk1');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${clientName.replace(/\W+/g, '-')}-${Math.random()}.json`);
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, client: { id: 'i', name: clientName, version: '1' } }), {
      mode: 0o600,
    });
    if (mtime) fs.utimesSync(file, mtime, mtime);
    return file;
  };

  it('显式路径优先于发现', () => {
    const explicit = path.join(root, 'explicit.json');
    expect(
      resolveCredentialFile(makeConfig({ desktop: { credentialFile: explicit } }), qoderCnProfile, {}, 'linux', root),
    ).toBe(explicit);
    expect(
      resolveCredentialFile(makeConfig(), qoderCnProfile, { QODER_SDK_CREDENTIAL_FILE: explicit }, 'linux', root),
    ).toBe(explicit);
  });

  it('按 client.name 匹配并取最新，忽略损坏与非目标文件', () => {
    const home = path.join(root, 'home');
    makeCredentialDir(home, 'WeChat', 1);
    fs.writeFileSync(path.join(home, '.qoder-cn', 'app', 'sdk-credentials', 'pk1', 'broken.json'), '{bad');
    const oursOld = makeCredentialDir(home, 'Qoder WeChat Bridge', 1_000_000);
    const oursNew = makeCredentialDir(home, 'Qoder WeChat Bridge', 2_000_000);
    expect(resolveCredentialFile(makeConfig(), qoderCnProfile, {}, 'linux', home)).toBe(oursNew);
    void oursOld;
  });

  it('无匹配返回空串', () => {
    const home = path.join(root, 'home-none');
    fs.mkdirSync(home, { recursive: true });
    expect(resolveCredentialFile(makeConfig(), qoderCnProfile, {}, 'linux', home)).toBe('');
  });
});
