---
name: qoder-wechat-setup
description: 引导安装/升级「微信 ↔ Qoder」桥接（桌面插件或 CLI 模式）
---

# qoder-wechat-setup

安装/升级本机「微信 ↔ Qoder」桥接。先确认目标模式，再按步骤执行；除扫码与桌面授权确认外均由 Agent 完成。

## 桌面模式（推荐）

1. 获取桌面板 zip：优先下载 GitHub Release 的 `qoder-wechat-bridge-<版本>.zip`；本地开发则 `npm run build && npm run build:plugin`，产物在 `dist-plugin/qoder-wechat-bridge-<版本>.zip`。
2. 让用户在 Qoder CN「扩展」页上传该 zip；安装器会弹出「插件 SDK 授权确认」，**请用户人工点接受**（Agent 不能代点）。
3. 运行 `qwb plugin status` 校验：凭据存在、SDK 连接成功、能列出桌面任务。
4. 切换提醒：如仍在使用旧 launchd 服务，执行 `launchctl bootout gui/$(id -u)/com.jcyao.qoder-wechat-bridge` 停掉（plist 保留）。
5. 让用户在微信里发一条消息验收：桌面端应出现「微信 (qwb)」任务并回传结果。

## CLI 模式

1. `npm i -g @jcyao/qoder-wechat-bridge`。
2. `qwb login` 扫码登录微信。
3. 常驻：`qwb run`（或按 RUNBOOK 配置 launchd / 计划任务）。
4. `qwb status` 与微信 `/status` 校验。

## 完成后必做校验

- `qwb --version` 与运行实例版本一致（防止新旧混跑）。
- 两模式互斥：确认同一时刻只有一种桥接在跑（实例锁会拒绝第二实例，日志可见）。
- 不要把 SDK 凭据复制到其他进程或文件。
