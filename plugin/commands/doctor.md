---
description: 诊断「微信 ↔ Qoder」桥接状态（桌面插件 / CLI）
---

按 `skills/qoder-wechat/SKILL.md` 的排错章节执行只读诊断：

1. 确认版本与运行模式：`<qwb> --version`、`<qwb> plugin status`、`<qwb> status`。
2. 看桥接日志尾部：`~/.local/state/qoder-wechat-bridge/logs/bridge-$(date +%F).jsonl`。
3. 区分：凭据/授权（重新授权）、连接（桌面未运行/重连）、登录态（`qwb login` 扫码）、实例锁（停旧 launchd）。
不要修改配置或重启服务，除非用户明确同意。
