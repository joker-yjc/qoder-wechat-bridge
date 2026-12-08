# 需求文档

## 简介

桥接服务（qoder-wechat-bridge）目前通过 spawn `qoderclicn` headless 运行，微信对话落在 CLI 侧，桌面端不可见。Qoder CN 桌面端 0.6.x 新增本地 Application SDK（unix socket + Ed25519 客户端凭据 + scope 授权），官方微信通道（wechat-channel 插件）正是基于它把微信消息投递为桌面会话。

本功能让桥接服务以「本地插件」形态接入桌面端：由桌面端完成插件 SDK 授权并托管桥接进程，微信消息投递到桌面可见的会话，同时保留现有 CLI headless 后端（无桌面/无头场景）。

## 术语表

- **Application SDK**：桌面端主进程暴露的本地接口（协议 `qoder.application-sdk.v1`，unix socket），客户端需持有 Ed25519 凭据并通过挑战签名握手。
- **插件凭据**：桌面端在插件安装/授权时生成的 Ed25519 私钥文件，经环境变量 `QODER_SDK_CREDENTIAL_FILE` 注入插件进程，含 clientId、endpointFile 与私钥。
- **生命周期入口**：插件 `.qoder-plugin/manifest.json` 中 `extensions["desktop.lifecycle"]` 声明的 activate/deactivate 处理器，由桌面端在插件启用/停用时拉起/停止。
- **桌面会话**：桌面端任务（chat session），由 `sessionId` 标识，会话引用需 `authorityEndpointId`（取自 SDK descriptor.endpointId）。
- **固定会话**：一个微信对话在桌面端映射的持久任务（首条消息自动创建，后续续聊同一 sessionId）。
- **绑定任务**：通过 `/bind` 将当前微信对话切换到桌面端已有任务。
- **CLI 后端 / 桌面后端**：`qoder-cli` 适配器（spawn qodercli）与 `qoder-desktop` 适配器（Application SDK）两种消息投递实现。
- **适配器（AgentAdapter）**：桥接与具体 agent 运行时之间的接口层，负责一次任务投递与会话操作；CLI 与桌面端各为一个适配器，后续其他 agent 通过新增适配器接入。
- **Desktop Profile**：桌面适配器的发行版参数集（凭据环境变量、endpoint 发现路径、协议常量、方法名与权限模式映射），用于兼容 Qoder CN 桌面与后续国际版桌面。
- **端配置分组**：Qoder 专属配置按端分组的结构（`cli.*` / `desktop.*`），共享配置置于顶层。

## 需求

### 需求 1：桌面插件形态与授权

**用户故事：** 作为用户，我希望桥接以官方插件机制安装并获得桌面 SDK 授权，以便进程由桌面端托管、凭据受官方安全边界保护。

#### 验收标准

1. WHEN 用户执行 `qwb plugin install` THEN 系统 SHALL 输出包内插件 zip 路径与桌面扩展页上传/授权步骤；桌面安装的唯一有效路径为「上传 zip + 人工确认授权」（CLI 目录安装不触发 SDK 授权，SHALL 明确说明不再使用）。
2. WHEN 桌面端完成授权并启用插件 THEN 桌面端 SHALL 拉起桥接生命周期进程，该进程 SHALL 仅从环境变量 `QODER_SDK_CREDENTIAL_FILE` 读取凭据；CLI 工具（plugin status / 独立适配器）在无该 env 时可发现凭据文件，但 SHALL 先通过 0600/非符号链接/ed25519 校验才连接。
3. IF 插件未授权或授权被撤销 THEN 桥接 SHALL 不连接 SDK，且 `qwb plugin status` SHALL 报告未授权状态与处理指引。
4. WHERE 插件声明 THEN `.qoder-plugin/sdk.json` SHALL 仅声明 `chatSessions.read`、`chatSessions.submit`、`chatSessions.control`、`chatSessions.write` 四个 scope。
5. WHEN 桌面端退出 THEN 桥接插件进程 SHALL 随之停止；WHEN 桌面端再次启动 THEN 桥接 SHALL 自动恢复。
6. WHERE 插件形态 THEN 桥接 SHALL 使用自有插件包（自有 iLink 机器人、自有 `sdk.json` 与 lifecycle 入口），SHALL NOT 依赖官方 wechat-channel 插件的安装或运行；仅依赖桌面端的插件机制与 Application SDK。

### 需求 2：消息投递到桌面会话

**用户故事：** 作为用户，我希望微信消息驱动桌面端可见的任务，以便随时在桌面查看进度、接管操作。

#### 验收标准

1. WHEN 微信收到用户消息且当前无桌面会话 THEN 桥接 SHALL 通过 `chatSessions.submitRich`（`newSession=true`）新建桌面会话并提交消息。
2. WHEN 当前已有桌面会话 THEN 桥接 SHALL 复用同一 `sessionId` 续聊（`newSession=false`）。
3. WHEN 用户已通过 `/model` 选择了模型 THEN 桥接 SHALL 在每次 `submitRich` 入参中携带 `model` 字段（执行端解释模型身份）。
4. WHEN 新建桌面会话成功 THEN 桥接 SHALL 通过 `chatSessions.updatePresentation` 将会话命名为含「微信」标识的固定名称。
5. WHEN 桌面轮次产生最终回复 THEN 桥接 SHALL 经 `watchMessages` 获取结果并回传微信；v1 每轮仅回传一次最终结果，不做逐字流式。
6. IF 提交返回 `queued` THEN 桥接 SHALL 保持现有排队反馈语义（收到/排队/开始处理）。
7. IF 桌面端未运行或 socket 不可达 THEN 桥接 SHALL 按失败提示规范给出「桌面端未运行」类错误，并明确提示用户重发该条消息（v1 不对入站任务做自动重放）。
8. WHERE 桌面模式 THEN 桥接 SHALL 使用 `desktop.permissionMode` 按官方映射表（`default→default`、`accept_edits→acceptEdits`、`auto→auto`、`dont_ask→dontAsk`、`bypass_permissions→bypassPermissions`）透传到 `submitRich`；其默认值为 `bypassPermissions`（完全访问），与 `cli.permissionMode` 相互独立、可分别配置。
9. WHERE 文档 THEN README/RUNBOOK SHALL 说明默认完全访问的含义与风险（持有该微信机器人对话即拥有整机操作权限），并给出收紧配置示例。

### 需求 3：任务绑定（/bind）

**用户故事：** 作为用户，我希望把微信对话绑定到桌面端已有任务，以便远程接管正在进行的开发任务。

#### 验收标准

1. WHEN 用户发送 `/bind` THEN 桥接 SHALL 调用 `chatSessions.list` 返回至多 10 个最近桌面任务（标题 + 相对时间 + 序号）。
2. WHEN 用户回复 `/bind <序号>` THEN 桥接 SHALL 将当前微信对话绑定到对应桌面任务，后续消息投递到该任务并在微信回传其回复。
3. WHEN 用户发送 `/unbind` 或 `/new` THEN 桥接 SHALL 解除当前绑定，下一条消息重新创建固定会话。
4. IF 绑定目标已删除或不可用 THEN 桥接 SHALL 给出明确提示，并回退到固定会话（清除失效绑定）。

### 需求 4：桌面模式命令集

**用户故事：** 作为用户，我希望命令行为在桌面模式下明确可预期，不做静默降级。

#### 验收标准

1. WHEN 用户发送 `/stop` THEN 桥接 SHALL 通过 `chatSessions.interrupt` 中断当前轮次。
2. WHEN 用户发送 `/model` THEN 桥接 SHALL 列出可用于桌面会话的模型清单（复用现有模型列表能力）。
3. WHEN 用户发送 `/model <名称或序号>` THEN 桥接 SHALL 记录该选择，并在后续每次 `submitRich` 中携带 `model` 字段。
4. IF 所选模型在桌面端不可用（工作区策略/BYOK 差异）THEN 桥接 SHALL 明确提示失败原因并保留原选择，不静默回退。
5. WHERE 桌面模式 THEN 模型选择仅作用于微信侧发起的轮次；桌面端 UI 的会话模型显示不随之变化（`chatSessions.setModel` 不在插件 SDK 白名单内），该限制 SHALL 在 `/help` 与文档中说明。
6. WHEN 用户发送 `/sessions` THEN 桥接 SHALL 复用 `chatSessions.list` 展示桌面任务列表。
7. WHERE 桌面模式 THEN `/help` 与 `/status` SHALL 反映后端类型、当前会话/绑定、模型选择与连接状态。

### 需求 5：双后端并存与状态隔离

**用户故事：** 作为用户，我希望桌面模式与 CLI 模式共存可切换，互不污染会话状态。

#### 验收标准

1. WHERE 运行形态 THEN 系统 SHALL 支持 `backend: "cli" | "desktop"`，默认自动判定：插件环境变量存在即为 desktop，否则 cli。
2. WHEN 后端切换 THEN 系统 SHALL 不混用另一后端的会话 ID；desktop 记录 SHALL 携带 `authorityEndpointId`。
3. WHEN 桌面握手失败 THEN 系统 SHALL 记录诊断并以可读错误提示，CLI 后端配置与状态不受影响。
4. WHERE 状态存储 THEN `sessions.json` SHALL 按适配器区分记录（`adapter: qoder-cli | qoder-desktop`）。
5. WHERE 配置 THEN Qoder 专属配置 SHALL 按端分组（`cli.*` / `desktop.*`），共享配置置于顶层；环境变量 SHALL 使用 `QWB_CLI_*` / `QWB_DESKTOP_*` 前缀。
6. WHERE 兼容 THEN 现有四类配置入口 SHALL 全部保持可用：① 扁平 `config.json` 键自动迁移；② 旧 `QWB_*` 环境变量永久兼容读取（新名优先）；③ 现有 CLI 参数（`--cwd`/`--permission-mode`/`--model`/`--qoder-bin`/`--timeout-ms` 等）SHALL 保持原名称与语义（内部映射到 `cli.*`）；④ 编程接口 `runService` 的旧扁平覆盖字段 SHALL 继续被接受。升级后 CLI 后端的生效值 SHALL 与升级前逐项一致。
7. WHERE 桌面适配 THEN SHALL 通过 Desktop Profile 参数化（凭据环境变量、endpoint 发现路径、协议常量、方法名与权限模式映射）：当前实现 `qoder-cn`，国际版桌面 SHALL 通过新增 Profile 接入而不改适配器主体。
8. WHERE Agent 调用 THEN 桥接 SHALL 通过 AgentAdapter 接口与注册表接入；新增 agent 或桌面发行版时 SHALL 只新增适配器/Profile，不修改服务编排与命令层。

### 需求 6：安装与运维

**用户故事：** 作为用户，我希望一条命令完成安装/检查/卸载，并能看到清晰的连接状态。

#### 验收标准

1. WHEN 用户执行 `qwb plugin status` THEN 系统 SHALL 显示插件安装状态、授权状态、SDK 连接状态（socket/握手/descriptor 摘要）。
2. WHEN 用户执行 `qwb plugin uninstall` THEN 系统 SHALL 通过 `qoderclicn plugins uninstall` 卸载，并提示桌面端已停止桥接。
3. WHERE 文档 THEN README/RUNBOOK SHALL 说明两种后端差异、安装步骤与限制（/model、工作区、桌面未运行不可用）。

### 需求 7：安全边界

**用户故事：** 作为用户，我希望桥接遵守官方凭据边界，不泄露或滥用授权。

#### 验收标准

1. WHERE 凭据 THEN 桥接 SHALL 不复制、不持久化 Ed25519 私钥，仅进程内使用。
2. WHERE 日志与诊断 THEN 桥接 SHALL 不输出私钥、nonce、签名原文与消息正文到诊断文件。
3. IF 凭据文件缺失或不可读 THEN 桥接 SHALL 以固定错误码失败，并提示重新授权。

### 需求 8：失败与降级

**用户故事：** 作为用户，我希望桌面链路故障时得到可操作的提示，而不是静默失败。

#### 验收标准

1. IF 握手错误码为 `SDK_CLIENT_UNAUTHORIZED` THEN 桥接 SHALL 提示重新安装/授权插件。
2. IF 协议版本低于最低要求 THEN 桥接 SHALL 提示升级 Qoder CN 桌面端。
3. WHEN 桌面连接中断 THEN 桥接 SHALL 指数退避重连；入站任务不自动重放，提示用户重发。
4. IF 桌面模式持续不可用 THEN 桥接 SHALL 提示可切回 CLI 后端（不自动切换，避免会话混写）。

## 非目标（v1 不做）

- 微信侧审批/追问交互转发（`watchControl`/`respondInteraction` 留 v2；v1 仅在检测到等待交互时提示去桌面处理）
- 逐字流式转发（保持最终结果一次发送）
- 桌面端 UI 会话模型的持久切换（服务端 SDK 白名单不含 `chatSessions.setModel`；本功能仅支持按消息携带 `model` 参数，桌面 UI 模型显示不同步）
- 群聊支持（沿用现状）
- 指定桌面会话工作目录（工作区由桌面端自动创建，或经 `/bind` 承接已有任务）
