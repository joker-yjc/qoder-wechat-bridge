/**
 * 测试用配置构造：新结构默认值 + 支持新/旧覆盖键
 * @module test/helpers/make-config
 */
import { applyConfigOverrides, DEFAULT_CONFIG, type Config, type ConfigOverrides } from '../../src/config.js';

/**
 * 构造测试配置
 * @param overrides - 新结构（cli.* / desktop.*）或旧扁平键覆盖
 * @returns 完整配置
 */
export function makeConfig(overrides: ConfigOverrides = {}): Config {
  return applyConfigOverrides(DEFAULT_CONFIG, overrides);
}
