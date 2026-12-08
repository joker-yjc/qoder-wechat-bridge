/**
 * Qoder CN 桌面 Profile：0.6.x Application SDK 实测参数
 * @module adapters/qoder-desktop/profiles/qoder-cn
 */
import type { DesktopMethodMap, DesktopProfile } from '../profile.js';

/** 方法名映射（当前与官方契约同名） */
const METHODS: DesktopMethodMap = {
  list: 'chatSessions.list',
  submitRich: 'chatSessions.submitRich',
  interrupt: 'chatSessions.interrupt',
  updatePresentation: 'chatSessions.updatePresentation',
  readControl: 'chatSessions.readControl',
  watchMessages: 'chatSessions.watchMessages',
  watchState: 'chatSessions.watchState',
  readHistory: 'chatSessions.readHistory',
  stageAttachment: 'chatSessions.stageAttachment',
  stageAttachmentChunk: 'chatSessions.stageAttachmentChunk',
  discardAttachments: 'chatSessions.discardAttachments',
};

/** Qoder CN 桌面 Profile */
export const qoderCnProfile: DesktopProfile = {
  id: 'qoder-cn',
  displayName: 'Qoder CN 桌面',
  credentialEnv: 'QODER_SDK_CREDENTIAL_FILE',
  protocol: 'qoder.application-sdk.v1',
  sdkVersion: '0.2.0-development.0',
  permissionModeMap: {
    default: 'default',
    accept_edits: 'acceptEdits',
    auto: 'auto',
    dont_ask: 'dontAsk',
    bypass_permissions: 'bypassPermissions',
    // 已是对齐写法时原样传递（配置可能直接写 camelCase）
    acceptEdits: 'acceptEdits',
    dontAsk: 'dontAsk',
    bypassPermissions: 'bypassPermissions',
    yolo: 'bypassPermissions',
  },
  methods: METHODS,
  configDirCandidates(home, platform) {
    if (platform === 'win32') return [`${home}\\.qoder-cn`];
    return [`${home}/.qoder-cn`];
  },
  appDataDirCandidates(home, platform) {
    if (platform === 'darwin') {
      return [`${home}/Library/Application Support/com.qodercn.app.stable`];
    }
    if (platform === 'win32') {
      const appData = process.env.APPDATA?.trim();
      return appData ? [`${appData}\\com.qodercn.app.stable`] : [];
    }
    return [`${home}/.config/com.qodercn.app.stable`];
  },
};
