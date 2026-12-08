/**
 * CLI 参数解析与覆盖映射（独立模块便于单测）
 * 现有参数名保持不变，内部映射 cli.*
 * @module cli-flags
 */
import type { ConfigOverrides } from './config.js';

/**
 * 极简参数解析：支持 --key=value 与 --key value
 * @param argv - 参数数组
 * @returns 位置参数与选项
 */
export function parseArgs(argv: string[]): { positionals: string[]; flags: Map<string, string> } {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > -1) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags.set(arg.slice(2), next);
          i += 1;
        } else {
          flags.set(arg.slice(2), 'true');
        }
      }
    } else if (arg.startsWith('-') && arg.length > 1) {
      flags.set(arg.replace(/^-+/, ''), 'true');
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

/**
 * 把命令行参数转成配置覆盖（现有参数名保持不变，内部映射 cli.*）
 * @param flags - 解析后的选项
 * @returns 配置覆盖对象
 */
export function overridesFromFlags(flags: Map<string, string>): ConfigOverrides {
  const overrides: ConfigOverrides = {};
  const cli: NonNullable<ConfigOverrides['cli']> = {};
  const cwd = flags.get('cwd');
  if (cwd) cli.cwd = cwd;
  const mode = flags.get('permission-mode');
  if (mode) cli.permissionMode = mode;
  const model = flags.get('model');
  if (model) cli.model = model;
  const bin = flags.get('qoder-bin');
  if (bin) cli.bin = bin;
  const timeout = flags.get('timeout-ms');
  if (timeout && Number.isFinite(Number(timeout))) cli.timeoutMs = Number(timeout);
  if (Object.keys(cli).length > 0) overrides.cli = cli;
  const owner = flags.get('owner');
  if (owner) overrides.ownerUserId = owner;
  const allow = flags.get('allow');
  if (allow) overrides.allowFrom = allow.split(',').map((s) => s.trim()).filter(Boolean);
  const baseUrl = flags.get('base-url');
  if (baseUrl) overrides.baseUrl = baseUrl;
  const inboxDir = flags.get('inbox-dir');
  if (inboxDir) overrides.inboxDir = inboxDir;
  const token = flags.get('token');
  if (token) overrides.token = token;
  return overrides;
}
