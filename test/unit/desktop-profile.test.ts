/**
 * DesktopProfile 测试：选择、映射、平台路径
 */
import { describe, expect, it } from 'vitest';
import { DesktopProfileError, selectDesktopProfile } from '../../src/adapters/qoder-desktop/profile.js';
import { qoderCnProfile } from '../../src/adapters/qoder-desktop/profiles/qoder-cn.js';
import { mapPermissionMode } from '../../src/adapters/qoder-desktop/transport.js';

describe('Profile 选择', () => {
  it('显式 qoder-cn', async () => {
    expect((await selectDesktopProfile('qoder-cn')).id).toBe('qoder-cn');
  });

  it('auto + 产品标记 qoder-cn', async () => {
    expect((await selectDesktopProfile('auto', { QODER_PRODUCT_ID: 'qoder-cn' })).id).toBe('qoder-cn');
  });

  it('auto 无线索默认 qoder-cn', async () => {
    expect((await selectDesktopProfile('auto', {})).id).toBe('qoder-cn');
  });

  it('auto 凭据路径无 CN 特征时仍按 CN 尝试', async () => {
    expect((await selectDesktopProfile('auto', { QODER_SDK_CREDENTIAL_FILE: '/tmp/cred.json' })).id).toBe('qoder-cn');
  });

  it('auto + 未知产品报错', async () => {
    await expect(selectDesktopProfile('auto', { QODER_PRODUCT_ID: 'qoder-intl-app' })).rejects.toBeInstanceOf(
      DesktopProfileError,
    );
  });

  it('显式 qoder-intl 报不支持', async () => {
    await expect(selectDesktopProfile('qoder-intl')).rejects.toMatchObject({
      code: 'DESKTOP_PROFILE_UNSUPPORTED',
    });
  });
});

describe('权限模式映射', () => {
  it('5 个合法值映射到官方枚举', () => {
    expect(mapPermissionMode(qoderCnProfile, 'default')).toBe('default');
    expect(mapPermissionMode(qoderCnProfile, 'accept_edits')).toBe('acceptEdits');
    expect(mapPermissionMode(qoderCnProfile, 'auto')).toBe('auto');
    expect(mapPermissionMode(qoderCnProfile, 'dont_ask')).toBe('dontAsk');
    expect(mapPermissionMode(qoderCnProfile, 'bypass_permissions')).toBe('bypassPermissions');
  });

  it('非法值报错', () => {
    expect(() => mapPermissionMode(qoderCnProfile, 'yolo-x')).toThrow(/DESKTOP_PERMISSION_MODE_INVALID/);
  });
});

describe('平台路径候选', () => {
  it('darwin 配置与应用数据目录', () => {
    expect(qoderCnProfile.configDirCandidates('/h', 'darwin')).toEqual(['/h/.qoder-cn']);
    expect(qoderCnProfile.appDataDirCandidates('/h', 'darwin')).toEqual([
      '/h/Library/Application Support/com.qodercn.app.stable',
    ]);
  });
  it('win32 配置目录', () => {
    expect(qoderCnProfile.configDirCandidates('C:\\Users\\u', 'win32')).toEqual(['C:\\Users\\u\\.qoder-cn']);
  });
  it('win32 应用数据目录（APPDATA）', () => {
    const prev = process.env.APPDATA;
    process.env.APPDATA = 'C:\\AppData\\Roaming';
    try {
      expect(qoderCnProfile.appDataDirCandidates('C:\\Users\\u', 'win32')).toEqual([
        'C:\\AppData\\Roaming\\com.qodercn.app.stable',
      ]);
    } finally {
      if (prev === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = prev;
    }
  });

  it('linux 配置与应用数据目录', () => {
    expect(qoderCnProfile.configDirCandidates('/h', 'linux')).toEqual(['/h/.qoder-cn']);
    expect(qoderCnProfile.appDataDirCandidates('/h', 'linux')).toEqual(['/h/.config/com.qodercn.app.stable']);
  });
});

describe('方法映射', () => {
  it('8 个使用中的方法名齐备', () => {
    for (const key of [
      'list',
      'submitRich',
      'interrupt',
      'updatePresentation',
      'readControl',
      'watchMessages',
      'watchState',
      'readHistory',
      'stageAttachment',
      'stageAttachmentChunk',
      'discardAttachments',
    ] as const) {
      expect(qoderCnProfile.methods[key].startsWith('chatSessions.')).toBe(true);
    }
  });
});
