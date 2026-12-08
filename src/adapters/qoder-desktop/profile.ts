/**
 * Desktop Profile：桌面发行版参数集（凭据 env、协议常量、方法/权限映射、路径候选）
 * 多桌面发行版通过新增 Profile 接入，不改 transport/SDK 主体
 * @module adapters/qoder-desktop/profile
 */
import type { DesktopProfileKind } from '../../config.js';

/** 桌面协议方法名映射（逻辑名 → 实际方法名；当前同名，预留差异） */
export interface DesktopMethodMap {
  list: string;
  submitRich: string;
  interrupt: string;
  updatePresentation: string;
  readControl: string;
  watchMessages: string;
  watchState: string;
  readHistory: string;
  stageAttachment: string;
  stageAttachmentChunk: string;
  discardAttachments: string;
}

/** 桌面发行版参数集 */
export interface DesktopProfile {
  id: 'qoder-cn' | 'qoder-intl';
  displayName: string;
  /** 桌面注入凭据的环境变量名 */
  credentialEnv: string;
  protocol: string;
  sdkVersion: string;
  /** 权限模式映射（snake_case → 官方枚举） */
  permissionModeMap: Record<string, string>;
  methods: DesktopMethodMap;
  /** 凭据所在配置目录候选（相对用户目录） */
  configDirCandidates(home: string, platform: NodeJS.Platform): string[];
  /** 桌面应用数据目录候选（endpoint 文件所在根） */
  appDataDirCandidates(home: string, platform: NodeJS.Platform): string[];
}

/** Profile 选择/不支持错误 */
export class DesktopProfileError extends Error {
  constructor(message: string, readonly code = 'DESKTOP_PROFILE_UNSUPPORTED') {
    super(message);
    this.name = 'DesktopProfileError';
  }
}

/**
 * 选择桌面 Profile
 * @param value - 配置值（auto/qoder-cn/qoder-intl）
 * @param env - 环境变量
 * @param platform - 平台
 * @returns Profile
 */
export async function selectDesktopProfile(
  value: DesktopProfileKind,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<DesktopProfile> {
  const { qoderCnProfile } = await import('./profiles/qoder-cn.js');
  if (value === 'qoder-intl') {
    throw new DesktopProfileError('Qoder 国际版桌面的 Application SDK 契约尚未核实，暂不支持（desktop.profile=qoder-intl）');
  }
  if (value === 'qoder-cn') return qoderCnProfile;
  // auto：按产品标记/凭据路径识别；无线索时默认 CN
  const productId = env.QODER_PRODUCT_ID?.trim() ?? '';
  const credential = env[qoderCnProfile.credentialEnv]?.trim() ?? '';
  if (productId && productId !== 'qoder-cn') {
    throw new DesktopProfileError(`未识别的桌面产品：${productId}（当前仅支持 qoder-cn）`);
  }
  if (credential && !/com\.qodercn|\.qoder-cn/u.test(credential) && productId !== 'qoder-cn') {
    // 有凭据但路径特征不属于 CN：不猜测为 intl（契约未核实），仍按 CN 尝试并在握手失败时给出升级提示
    return qoderCnProfile;
  }
  return qoderCnProfile;
}
