---
name: qoder-wechat
description: 管理本机「微信 ↔ Qoder」桥接服务（0.7+ 双后端）。当用户说微信机器人、微信接 Qoder、桥接状态、扫码登录、微信发不出消息、切换后端、安装/升级桌面插件时使用。
---

# Qoder WeChat 桥接运维（0.7+）

本插件不实现消息通道，只负责在 Qoder 里操作 `@jcyao/qoder-wechat-bridge`。
先确认版本再套用：`<qwb> --version`（启动器见文末）。

## 两种运行模式

- **桌面模式（默认推荐）**：桥接作为 Qoder CN 桌面插件运行，微信消息投递为桌面端可见任务。
  - 安装：在 Qoder CN「扩展」页上传 `qoder-wechat-bridge-<版本>.zip`（桌面安装器会完成安装、SDK 授权确认与凭据发放；**必须人工点接受**）。
  - 安装后由桌面端托管：桌面启动即拉起，退出即停止，无需 launchd。
  - 状态：`<qwb> plugin status`（凭据 / 握手 / 桌面任务前 3 条）。
  - 卸载：`<qwb> plugin uninstall`（或桌面端移除插件）。
  - 与旧 launchd 服务互斥：切换前停旧服务
    `launchctl bootout gui/$(id -u)/com.jcyao.qoder-wechat-bridge`
    （plist 保留；恢复：`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.jcyao.qoder-wechat-bridge.plist`）
- **CLI 模式**：无桌面/无头环境使用。
  - `npm i -g @jcyao/qoder-wechat-bridge` → `<qwb> login`（扫码）→ `<qwb> run`（或 launchd 托管）。
  - 配置在 `~/.config/qoder-wechat-bridge/config.json`（权限 600）。

后端选择：`backend=auto|cli|desktop`；`auto` 检测到 `QODER_SDK_CREDENTIAL_FILE` 即桌面，否则 CLI。

## 配置（0.7 分组）

- 共享项在顶层；CLI 专属 `cli.*`（bin/model/permissionMode/cwd/memory/personaFile/timeoutMs/preflightTimeoutMs）；桌面专属 `desktop.*`（profile/model/permissionMode/timeoutMs/sessionTitle/credentialFile）。
- 旧扁平键与旧 `QWB_*` 环境变量永久兼容；首次加载自动迁移并备份 `config.pre-v0.7.<ts>.json`。
- 新环境变量前缀：`QWB_CLI_*` / `QWB_DESKTOP_*`；新名优先。
- 桌面权限默认 `bypassPermissions`（完全访问）；收紧：`QWB_DESKTOP_PERMISSION_MODE=auto|accept_edits`。

## 常用命令

- 会话/任务：`/sessions` 列表；`/switch <序号>` 切换（桌面模式等价 `/bind <序号>`）；`/unbind` 解除；`/new` 新会话。
- `/model`：CLI 模式启动参数级；桌面模式按消息携带 `model`（桌面端 UI 显示不同步）。
- `/stop`：中断当前任务（桌面模式走 `chatSessions.interrupt`）。
- `/status`：后端、连接、模型、会话/绑定与待补发。

## 排错要点

- 微信收不到回复但桌面任务在跑：看 `<qwb> plugin status` 与桥接日志
  `~/.local/state/qoder-wechat-bridge/logs/bridge-$(date +%F).jsonl`（桌面模式也会写这里）。
- `SDK_CLIENT_UNAUTHORIZED`：插件授权被撤销/禁用 → 桌面端重新启用并授权。
- `SDK_VERSION_TOO_OLD`：升级 Qoder CN 桌面端。
- `DESKTOP_OFFLINE` / `SDK_ENDPOINT_STALE`：桌面未运行或重启中，桥接会自动重连。
- 启动日志出现实例锁冲突：旧 launchd 服务仍在跑，先 `launchctl bootout`。
- 微信 `-14`：登录态过期，`<qwb> login` 重新扫码。

## 启动器

插件自带 `bin/qwb`（Windows `bin\qwb.cmd`）：全局 `qoder-wechat` 版本与插件一致才使用，否则用
`npx -y -p @jcyao/qoder-wechat-bridge@<插件版本> qoder-wechat` 锁定同版本。
全局优先但必须版本一致：常驻进程与诊断命令同版本，否则锁与运行记录语义不可信。
npm 全局包同时提供 `qoder-wechat` 与 `qwb` 两个 bin 别名。
