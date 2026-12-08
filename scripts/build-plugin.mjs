/**
 * 组装桌面插件包：plugin/* + dist/** → dist-plugin/qoder-wechat-bridge/
 * 版本号与主包同步；产物自包含，供 qwb plugin install 与 npm 分发
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
const out = path.join(root, 'dist-plugin', 'qoder-wechat-bridge');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(root, 'plugin'), out, { recursive: true });
fs.cpSync(path.join(root, 'dist'), path.join(out, 'dist'), { recursive: true });

for (const rel of ['.qoder-plugin/plugin.json', 'package.json']) {
  const target = path.join(out, rel);
  const json = JSON.parse(fs.readFileSync(target, 'utf-8'));
  json.version = pkg.version;
  fs.writeFileSync(target, `${JSON.stringify(json, null, 2)}\n`);
}

let files = 0;
let bytes = 0;
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else {
      files += 1;
      bytes += fs.statSync(full).size;
    }
  }
};
walk(out);
console.log(`[build:plugin] ${out} 就绪：${files} 个文件 / ${(bytes / 1024).toFixed(0)}KB（v${pkg.version}）`);

// 产出可直接上传/发布的版本化 zip（GitHub Release 资产 / 桌面扩展页上传）
const zipName = `qoder-wechat-bridge-${pkg.version}.zip`;
const zipPath = path.join(root, 'dist-plugin', zipName);
fs.rmSync(zipPath, { force: true });
const { spawnSync } = await import('node:child_process');
const isWin = process.platform === 'win32';
const zipResult = isWin
  ? spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        `Compress-Archive -Path '${out}\*' -DestinationPath '${zipPath}' -Force`],
      { stdio: 'inherit' },
    )
  : spawnSync('zip', ['-qr', zipPath, 'qoder-wechat-bridge'], {
      cwd: path.join(root, 'dist-plugin'),
      stdio: 'inherit',
    });
if (zipResult.status !== 0) {
  console.error('[build:plugin] zip 打包失败，可手动执行：cd dist-plugin && zip -qr ' + zipName + ' qoder-wechat-bridge');
} else {
  console.log(`[build:plugin] zip: ${zipPath}`);
}
