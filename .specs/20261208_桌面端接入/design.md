---
repo: qoder-wechat-bridge
issue_url: N/A（个人项目，日期编号 20261208）
requirement_docs:
  - ./requirements.md
---

# 【CLI 技术文档】桌面端接入（Application SDK 插件后端）

> 需求：20261208《桌面端接入》
> 需求文档：[requirements.md](./requirements.md)
> Date: 2026-12-08 状态：定稿（代码评审 3 轮通过，2026-12-08）
> **形态：CLI 工具**（常驻服务由 CLI 启动或桌面插件生命周期托管）
>
> **待定项标注体系（全文统一，评审可全局搜索）：**
> 🔴 `【待架构确认】` — 存储选型 / 架构级决策
> 🟠 `【待外部契约】` — 依赖外部系统（CLI / SDK / 第三方 / 其他团队）消息或接口契约
> 🟡 `【待前端确认】` / `【待产品对齐】` — 前端 / 产品侧对齐项
> 🔵 `【待详细设计】` — 本期不做、后续迭代设计
> ⚪ `【待评审】` — 方案已写、需评审拍板的细节

## 生成 AI 概要

- 当前模型：Qoder CN 会话默认模型
- 是否 `jojo-specs` 生成：是

## 1. 背景与目标

### 1.1 为什么做

桥接服务当前通过 `runQoder()` spawn `qoderclicn` headless 投递消息，会话只存在于 CLI 侧，桌面端完全不可见：用户在微信里发起的任务无法在桌面查看进度、接力操作或审阅产出。Qoder CN 桌面端 0.6.x 提供了本地 Application SDK（unix socket + Ed25519 凭据 + scope 授权），官方微信通道（wechat-channel 插件）即基于它把微信消息投递为桌面会话（实测日志：每条微信消息对应一次 `chatSessions.submitRich`，会话 `2d740fe8-…`「我的微信」）。

本需求让桥接以「本地插件」形态接入桌面端：由桌面端完成授权并托管桥接进程，微信消息成为桌面可见会话；同时保留 CLI headless 后端。

### 1.2 高层方案与理由（备选对比）

| 主题 | 方案 | 理由 / 落选原因 |
| --- | --- | --- |
| 接入形态 | **本地插件 + desktop.lifecycle（入选）** | 官方唯一正规授权入口：插件声明 sdk.json → 桌面人工授权弹窗 → 凭据经 `QODER_SDK_CREDENTIAL_FILE` 注入 → 桌面托管启停。凭据不出插件进程，升级跟随官方安全模型 |
| 接入形态 | 独立 launchd 进程读取插件凭据直连 | 违背官方「凭据只在插件 Node 进程持有」设计；插件生命周期与凭据发放解耦后难以保证一致性；后续桌面版本可能收紧 |
| 接入形态 | fork wechat-channel 打包代码 | 该代码为 827KB 打包产物不可维护；且需放弃桥接现有 iLink 客户端、命令体系、outbox/media 能力 |
| 接入形态 | 逆向桌面主进程 IPC / 深链 | 非法且升级即失效；官方已提供插件 SDK，无必要 |
| 消息投递 | `chatSessions.submitRich`（入选） | SDK 白名单内唯一的消息提交方法；入参支持 `newSession`/`model`/`permissionMode` 等执行参数 |
| 会话级模型切换 | `chatSessions.setModel` | SDK 白名单（`BQhGpOla.js` 37 个方法）不含该方法，调用返回 `SDK_METHOD_NOT_AVAILABLE`；改为按消息携带 `model` 字段（见 5.4） |
| 配置形态 | 双后端并存（入选） | CLI 后端服务无桌面/无头场景；两者会话状态隔离，配置切换互不污染 |
| 权限默认 | 透传 `permissionMode`（映射官方枚举，入选） | 无人值守必须零弹窗：不传则桌面会话遇 `ask` 弹桌面审批，v1 不转发审批会挂到超时；`dont_ask` 官方语义是「需要确认的动作直接拒绝」。现网配置已是 `bypass_permissions`（完全访问），映射为 `bypassPermissions` 即可，可配置收紧 |
| 权限默认 | 不传 `permissionMode`，沿用桌面会话设置 | 落选：桌面默认模式遇审批即挂起，无人值守不可用，且与现网完全访问预期不符 |
| 配置结构 | **按端分组：共享顶层 + `cli.*` + `desktop.*`（入选）** | 端专属配置不互相污染，后续加端只加分组；env 用 `QWB_CLI_*` / `QWB_DESKTOP_*` 前缀；旧扁平配置自动迁移（需求 5.5） |
| 配置结构 | 单一扁平 Config（现状扩展） | 落选：`cwd`/`memory`/`personaFile` 等仅 CLI 生效的字段与桌面字段混在一起，端语义难辨，多桌面发行版后进一步膨胀 |
| 桥接接入 | **AgentAdapter 接口 + 注册表（入选）** | `qoder-cli` 与 `qoder-desktop` 各为适配器，命令层按 capabilities 取用；后续接其他 agent 只增适配器，不改 service/命令层（需求 5.8） |
| 桥接接入 | service 内直接按 backend 分支调用 | 落选：分支散落、能力判断靠 if，第三家 agent 进来要动编排层 |
| 与官方插件关系 | **自有插件，不依赖官方 wechat-channel（入选）** | 只依赖桌面端「插件机制 + Application SDK」这一官方入口；插件包、iLink 机器人、命令体系均为自有。官方插件仅是机制与协议参考，运行时可共存、可不用 |
| 与官方插件关系 | 复用/魔改官方 wechat-channel 插件 | 落选：827KB 打包产物不可维护；且会绑定官方机器人身份，丢失桥接现有能力 |

### 1.3 技术栈

- 运行时：Node ≥ 20（沿用 `engines`）；插件进程由桌面注入 `QODER_NODE_RUNTIME`（官方 SDK 要求 Node 22/24，桌面运行时满足）。
- 关键依赖：**零新增运行时依赖**——SDK 协议用 `node:net`、`node:crypto` 手写实现（官方 `@qoder/sdk` 未公开发布，协议已从桌面 bundle 完整逆向）。
- 测试：vitest（现有 `vitest.config.ts`），mock unix socket server 用 `node:net`。

### 1.4 非目标（本期明确不做）

- 审批/追问交互转发（`watchControl`/`respondInteraction` 留 v2；v1 检测到挂起交互仅提示回桌面处理）。
- 逐字流式回传（保持每轮一次最终结果）。
- 桌面 UI 会话级模型持久切换（见 1.2 与 5.4）。
- 群聊、指定工作目录（工作区由桌面自动创建或经 `/bind` 承接）。
- 人设注入（桌面会话不注入 `personaFile`；文档与 `/status` 说明）。

## 2. 现状与依赖（逐项核实）

### 2.1 现有代码链路

- CLI 入口：`src/cli.ts:173` 解析 `process.argv`（手写 `parseArgs` `:85`），子命令在 `:174` 之后分支。
- 服务编排：`runService(overrides, deps)` `src/bridge/service.ts:1011` → 返回 `BridgeHandle{stop(), config}` `:62`。
- 消息处理：`processTask` 内 `runQoderFn = deps.runQoder ?? runQoder` `src/bridge/service.ts:217`，执行调用点 ★`:588`，会话不可续接时新会话重试 ★`:624`。
- 会话持久化 ★`:644-651`：`state.sessions[userId] = {sessionId, updatedAt, turns, bin}`。
- CLI 调用层：`runQoder(input: QoderRunInput): Promise<QoderRunResult>` `src/bridge/qoder.ts:197`；接口定义 `:14`/`:43`。⭐ 本需求以 `qoder-cli` 适配器包装 `runQoder`，service 改为注入 `AgentAdapter`（见 5.6）。
- 模型清单：`listModels(bin)` `src/models.ts:94`（同步、带缓存，内置 + 自定义）。
- 命令注册表：`COMMANDS` `src/commands.ts:40`（handler 集合 + STOP）。
- 每用户模型状态：`State.models: Record<string,string>` `src/config.ts`（`/model` 已在此存取）。
- 配置：`Config` `src/config.ts:99`（`permissionMode:115`、`qoderBin:117`，默认 `qodercli:174`）。⭐ 本需求将 Qoder 专属扁平字段重构为 `cli.*` / `desktop.*` 分组（旧键自动迁移，见 5.7）。
- ⭐ 本需求新增 `src/adapters/` 适配器层：现有 `runQoder` 归入 `qoder-cli` 适配器，新增 `qoder-desktop` 适配器（见 5.6）。

### 2.2 现有数据结构

```ts
// src/config.ts:250
interface SessionRecord {
  sessionId: string;
  updatedAt: number;
  turns: number;
  bin?: string; // 存量无此字段视为 DEFAULT_CONFIG.qoderBin
}
```

### 2.3 外部依赖现状

| 依赖（CLI / SDK / API / 服务） | 版本 / 现状 | 契约是否已核实 | 本需求关联 |
| --- | --- | --- | --- |
| Qoder CN 桌面 Application SDK | 桌面 0.6.6，协议 `qoder.application-sdk.v1`，endpoint 文件 `…/ipc/application-sdk.json` | ✅ 已核实（app.asar 服务端 chunk `D0PNkL9R.js`/`BQhGpOla.js` + 客户端 bundle） | socket 连接、握手、帧格式、方法白名单 |
| SDK 方法白名单 | 37 个方法固定数组（`BQhGpOla.js`），含 `chatSessions.{list,open,readHistory,submitRich,interrupt,readControl,watchControl,respondInteraction,updatePresentation,watchState,watchMessages,…}`，不含 `setModel` | ✅ 已核实 | 能力裁剪依据 |
| `chatSessions.submitRich` 入参 | `{session, newSession, inputId, turnId, agentId, inputSource, dispatchMode, prompt, displayText?, model?, permissionMode?, planMode?, attachments, selected*, …}` | ✅ 已核实（bundled schema） | 消息投递/新建会话/模型参数 |
| 插件 SDK 凭据 | `~/.qoder-cn/app/sdk-credentials/<profileKey>/<clientId>.json`，字段 `{schemaVersion,client{id,name,version},endpointFile,privateKeyPkcs8Pem}`，env `QODER_SDK_CREDENTIAL_FILE` 注入 | ✅ 已核实（官方 wechat-channel 运行实例） | 鉴权与凭据边界 |
| 插件安装通道 | `qoderclicn plugins install <本地目录|zip URL|市场名>`；桌面与 CLI 共用 `installed_plugins_v2.json` 注册表 | ✅ 已核实（本机 `qoder-wechat@local` 即本地安装案例） | `qwb plugin install` |
| 插件桌面生命周期 | `.qoder-plugin/manifest.json` `extensions["desktop.lifecycle"]` activate/deactivate（同进程模块单例） | ✅ 已核实（wechat-channel 运行进程与 manifest） | 插件宿主形态 |
| 插件发布后桌面是否热加载 | CLI 写入注册表后运行中的桌面即时感知（`PluginSelection` 出现新插件，无需重启桌面） | ✅ 已核实（2026-12-08 实测） | 安装 UX 文档 |
| `submitRich.model` 语义（按轮 vs 会话级） | schema 仅注明「执行端解释」 | 🟠 待 M1 实测（观察会话摘要 `model` 字段变化） | `/model` 行为说明 |
| 附件 staging 字段（`stageAttachment`/`stageAttachmentChunk`） | 白名单内且 schema 存在于 bundled 契约 | 🟠 待 M1 按 bundled 契约实现 + 实测 | 图片/文件附件投递 |
| Qoder 国际版桌面 Application SDK | 是否存在同类本地 SDK / 凭据机制未知 | 🟠 待核（Desktop Profile 抽象预留，不阻塞本期交付） | 多桌面发行版兼容 |
| 官方 wechat-channel 插件 | 本机已安装运行，仅作机制/协议参考 | ✅ 已核实 | **非运行时依赖**：自有插件 + 自有 iLink 机器人，可与官方通道共存或完全不用 |

## 3. 相关文档 & 资源

| 资源 | 用途 |
| --- | --- |
| [requirements.md](./requirements.md) | 验收基线 |
| https://docs.qoder.cn/qoderwork/user-guide/im-channel | 官方 IM 频道行为基准（/bind、会话映射、准入） |
| 本机 `~/.qoder-cn/plugins/cache/qoder-marketplace/wechat-channel/0.0.2/` | 官方实现的协议/生命周期参考（README 与 bundled SDK 客户端） |
| https://github.com/xmanrui/dsh-im | 官方微信通道的 iLink 协议来源（与本需求传输层无关，仅溯源） |

## 4. 架构

### 4.1 组件关系

```
┌──────────────────────────────────────────────────────────────────────┐
│ Qoder CN 桌面端（0.6.x；插件机制 + Application SDK = 唯一正规入口）    │
│   ├─ 插件管理（安装/授权确认/启停 lifecycle）                          │
│   └─ Application SDK gateway（unix socket, Ed25519 挑战签名）          │
│            ▲                          ▲                               │
│            │ ② SDK 调用               │ ① 拉起/停止                    │
│ ┌──────────┴──────────────────────────┴─────────────────────────────┐ │
│ │ qoder-wechat-bridge 自有插件进程（QODER_SDK_CREDENTIAL_FILE）       │ │
│ │  └─ 桥接核心（service/命令/outbox/media，复用现有代码）              │ │
│ │      └─ AgentAdapter 注册表（src/adapters/）                        │ │
│ │          ├─ qoder-cli 适配器 ──→ spawn qoderclicn（CLI 后端）       │ │
│ │          └─ qoder-desktop 适配器                                    │ │
│ │              ├─ Desktop Profile（qoder-cn；qoder-intl 预留）         │ │
│ │              └─ SDK 客户端（帧/握手/订阅/重连）                       │ │
│ └──────────┬─────────────────────────────────────────────────────────┘ │
└────────────┼───────────────────────────────────────────────────────────┘
             │ iLink 长轮询（现有 weixin/client.ts，自有机器人身份）
             ▼
        个人微信（扫码绑定的机器人）
```

- 两种运行宿主：launchd/终端（CLI 后端）与桌面 lifecycle（桌面后端），共享同一桥接核心与状态目录。
- `AgentAdapter` 注册表按 `config.backend` 解析（`auto` 时按凭据 env 探测），service/命令层只依赖适配器与 capabilities。
- **官方 wechat-channel 不在本链路中**：仅作为机制/协议参考，运行时可共存或完全不用。

### 4.2 关键数据流（桌面模式一轮消息）

```mermaid
sequenceDiagram
  participant WX as 微信
  participant SVC as 桥接 service
  participant A as qoder-desktop 适配器
  participant SDK as Application SDK
  participant DSK as Qoder 桌面端

  WX->>SVC: 入站消息（长轮询）
  SVC->>A: adapter.run({prompt, sessionId?, model?, timeoutMs, permissionMode?, attachments})
  A->>SDK: 确保连接（hello → challenge → proof；已有连接复用）
  A->>SDK: submitRich({session, newSession:!sessionId, inputId=taskId, turnId=taskId, agentId:"agent:default", inputSource:"peer_control", dispatchMode:"queued", prompt, model?, permissionMode?})
  SDK-->>A: acceptance{disposition, turnId}
  A->>SDK: subscribe watchMessages + watchState（session）
  SDK-->>A: subscription-event(batch: message-upsert patches / state)
  A->>SDK: ack(streamId, sequence)
  Note over A: 按 turnId 聚合 assistant 消息，提取 text 块
  A-->>SVC: AgentRunResult{ok, text, sessionId}
  SVC->>WX: 分片回传（现有 outbound 逻辑）
  SVC->>SVC: state.sessions[userId] = {sessionId, adapter:"qoder-desktop", …}
```

新建会话成功且当前无绑定任务时，适配器另调 `chatSessions.updatePresentation({session, title})` 命名（`desktop.sessionTitle`，默认 `微信 (qwb)`）。

### 4.3 部署与平台差异

- **安装**：`qwb plugin install` → `qoderclicn plugins install <dist-plugin/qoder-wechat-bridge>`；桌面端弹「插件 SDK 授权确认」，用户点击接受后桌面发放凭据并激活 lifecycle。
- **启停**：跟随桌面端（登录/启用即启动，退出/停用即停止）；不再需要 launchd（切换后应 `qwb uninstall` 卸载旧自启，文档说明）。
- **平台**：macOS/Linux 走 unix socket；Windows 走 named pipe（`\\.\pipe\qoder-application-sdk-<instance>`，endpoint 文件同时给出 transport 类型，实现按字段分派）。
- **实例互斥**：插件进程与 CLI 服务共用现有实例锁；插件模式锁记录标记 `mode:"plugin"`，发现旧 launchd 服务存活时拒绝启动并写日志（避免双写 state）。

## 5. 详细设计

### 5.0 关键默认值与决策

| 配置 / 常量 | 默认值 | 来源与理由 |
| --- | --- | --- |
| `config.backend`（新增） | `auto` | env `QWB_BACKEND`；取值 `auto|cli|desktop`；`auto` = `QODER_SDK_CREDENTIAL_FILE` 存在 → `desktop`，否则 `cli`（需求 5.1） |
| `desktop.profile`（新增） | `auto` | `auto`：按 env（`QODER_PRODUCT_ID`/凭据路径）识别 `qoder-cn`，识别不了默认 `qoder-cn`；`qoder-intl` 预留（需求 5.7） |
| `sdkVersion`（hello 字段） | `0.2.0-development.0` | Profile 常量；桌面校验最低版本与格式 |
| 握手超时 | 5s | 对齐服务端 handshake timer（超时即断连） |
| invoke 超时 | 30s（`list`/`readControl` 等）；提交+观测上限 = `desktop.timeoutMs`（默认 10 分钟） | 与现有任务超时一致，端配置独立 |
| 重连退避 | 1s→2s→4s→…→30s（封顶），带抖动 | 桌面重启/睡眠唤醒 |
| `dispatchMode` | `queued` | 桌面端原生排队语义，与现有串行队列叠加无害 |
| `desktop.permissionMode`（新增） | `bypassPermissions`（完全访问） | 与 `cli.permissionMode` 独立（需求 2.8）；映射表 `default→default / accept_edits→acceptEdits / auto→auto / dont_ask→dontAsk / bypass_permissions→bypassPermissions`；官方语义：`dont_ask`=需要确认即拒绝，`bypass_permissions`=跳过批准（删除家目录/根目录等 rm 仍拒绝） |
| `inputId` / `turnId` | 现有 `taskId`（uuid） | 幂等键；任务重试语义由桥接队列保证不重放 |
| `agentId` | `"agent:default"` | 官方 bundled 客户端默认值 |
| `inputSource` | `"peer_control"` | 官方 IM 通道同款来源标记 |
| `desktop.sessionTitle`（新增） | `微信 (qwb)` | 含「微信」标识（需求 2.3），与官方「我的微信」区分 |
| `/bind` 列表上限 | 10 | 需求 3.1 |
| 帧上限 / 并发 | 16MB / pending 128 / 订阅 64 | 服务端 `LOCAL_APPLICATION_SDK_LIMITS`，客户端同限 |
| scope 声明 | `chatSessions.read/submit/control/write` | 需求 1.4；白名单可授予集合已核实 |

### 5.1 插件包结构（发行物）

```
plugin/                          # 源码（入库，构建时与 dist 组装）
├── .qoder-plugin/
│   ├── plugin.json              # name=qoder-wechat-bridge, version 跟随包版本
│   ├── manifest.json            # extensions["desktop.lifecycle"] → ./im/start.mjs / ./im/stop.mjs
│   └── sdk.json                 # client.id=qoder-wechat-bridge + 4 个 scope
├── im/
│   ├── start.mjs                # export { activate }
│   ├── stop.mjs                 # export { deactivate }
│   └── runtime.mjs              # 模块单例：activate→runService({backend:'desktop'})，deactivate→handle.stop()
└── package.json                 # type=module，private

构建产物：dist-plugin/qoder-wechat-bridge/   # = plugin/* + dist/**（npm run build:plugin）
```

生命周期约束（对齐官方 README 第 41/43 条）：activate 与 deactivate 由同一 supervisor 进程先后调用，共享模块单例；activate 幂等（重复激活复用启动 promise）；deactivate 先停收消息再 `handle.stop()` 排空；凭据/私钥不进日志、不写副本。缺失 `QODER_SDK_CREDENTIAL_FILE` 时 activate 以固定错误码启动失败并仅 stderr 输出错误码（不阻塞桌面）。

### 5.2 SDK 客户端（`src/adapters/qoder-desktop/sdk.ts`）

接口：

```ts
interface CredentialFile { schemaVersion: 1; client: { id: string; name: string; version: string };
  endpointFile: string; privateKeyPkcs8Pem: string }

class ApplicationSdk {
  static connect(opts: { credentialFile?: string; signal?: AbortSignal }): Promise<ApplicationSdk>
  readonly descriptor: { endpointId: string; productId: string; protocolVersion: string }
  invoke<T>(method: string, input: unknown, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T>
  subscribe<T>(method: string, input: unknown, onEvent: (evt: T) => void, opts?):
    Promise<{ subscriptionId: string; release: () => Promise<void> }>
  close(): Promise<void>                    // 主动发送 close 帧后销毁 socket
}
```

- 凭据加载：读取 `QODER_SDK_CREDENTIAL_FILE`（或显式路径），校验 0600、非符号链接、≤16KB、JSON 结构；私钥 `createPrivateKey(pkcs8Pem)`；公钥 SPKI DER → base64url。凭据对象仅存内存。
- endpoint：从凭据 `endpointFile` 读取 `{schemaVersion,protocol,serverInstanceId,address{transport,path},pid}`；`transport` 为 `unix|named-pipe`。
- 帧协议：`[uint32LE length][JSON]`；type ∈ `hello|hello-challenge|hello-proof|hello-result|invoke|result|subscribe|subscription-event|subscription-closed|ack|cancel|close`。
- 握手：客户端发 `hello{protocol,sdkVersion,expectedServerInstanceId,client,credential:{publicKey}}` → 收 `hello-challenge{nonce}` → 签名 `ed25519(JSON.stringify(["qoder.application-sdk.v1/client-proof", serverInstanceId, nonce, clientId, publicKey]))` → 发 `hello-proof{signature}` → 收 `hello-result{ok,descriptor}`。失败按 `error.code` 映射（见 §7）。
- 请求管理：`requestId=randomUUID()`；pending Map（AbortSignal、超时、cancel 帧）；`result{ok:true,value}` / `result{ok:false,failure{source,code,message}}` 解包为异常 `SdkError{code,source}`。
- 订阅管理：`subscribe` 帧 → `result` 返回 lease/subscriptionId → 事件 `subscription-event` 回调 → 自动 `ack{requestId,subscriptionId,streamId,sequence=lastSequence}`；`release()` 发 `release` 帧。
- 重连：socket 错误/关闭 → 所有 pending 拒绝（`SDK_CONNECTION_CLOSED`）、订阅标记失效；下一次调用前按退避重连并重建订阅（订阅重建由 transport 层负责）。
- 帧编解码、credential 校验、proof 签名全部纯函数化导出，便于单测。

### 5.3 桌面适配器实现（`src/adapters/qoder-desktop/transport.ts`）

```ts
// 由 qoder-desktop 适配器内部创建；对外暴露 AgentAdapter.run
export function createDesktopTransport(deps?: { sdkFactory?: typeof ApplicationSdk.connect;
  now?: () => number; profile?: DesktopProfile }): (input: AgentRunInput) => Promise<AgentRunResult>
```

- 输入输出与 `qoder-cli` 适配器收敛为 agent 中立的 `AgentRunInput/AgentRunResult`（见 5.6）；service 层只经适配器调用，不再直接依赖 `QoderRunInput`。
- 执行流程：
  1. `ensureConnected()`（惰性连接 + 退避重连）。
  2. 组装 `sessionRef = { authorityEndpointId: descriptor.endpointId, sessionId: input.sessionId ?? randomUUID() }`。
  3. 附件：逐附件 `stageAttachment`（字段按 bundled 契约：`{session, inputId, attachment:{name,size,mime?}}` + chunk 上传，🟠 M1 实测校准）；staging 失败 → 按 `CHAT_SESSION_ATTACHMENT_*` 映射错误，不投半成品。
  4. `submitRich`（字段见 5.0）；`newSession = !input.sessionId`；`model: input.model`。
  5. 订阅 `watchMessages{session}` 与 `watchState{session}`；消息按 patch 累积（`message-upsert` 的 `metadata{id,turnId,role}` + `replaceAllContent` + `patches{kind:replace|append,index,content|text}`）；每批 `ack`。
  6. 终态判定：对应 turnId 的 assistant 消息完成，或 `watchState` 的 phase 进入终态；提取顶层 text 内容块（跳过 thinking/tool），拼接为最终文本；或超时。
  7. 返回 `AgentRunResult{ok, text, sessionId, modelUsed?: 会话摘要.model, durationMs}`；失败映射 `errorClass/errorDetail`（见 §7），其中「会话不存在/失效」类错误写入可被 `service.ts:617` 既有降级分支识别的 `errorDetail`（含 `session` 关键字），自动改新建会话重试。
- `/stop`：`input.onStart(cancel)` 提供 cancel → 调 `chatSessions.interrupt({session, expectedTurnId})`；`result.status ∈ canceled|interrupted|idle` 均视为已停止，输出「任务已停止。」（沿用现有提示）。
- 并发保护：同连接并发的 `watchMessages` 按 taskId 隔离；会话被桌面用户同时操作时只交付本 turnId 的 assistant 输出。
- 权限：按 5.10 映射表传 `desktop.permissionMode`（默认 `bypassPermissions`，零弹窗；`dont_ask` 语义为自动拒绝，不可用于无人值守）。若桌面组织策略 `disableYoloMode=true` 导致降级，错误映射为可读提示。

### 5.4 模型选择（桌面模式）

- 列表：沿用 `listModels(config.cli.bin)`（`src/models.ts:94`）；桌面内置运行时即本地 CLI，模型集合一致（🟠 国际版 Profile 后续可换模型源）。
- 选择：沿用现有 `/model <名称|序号>` 写入 `state.models[userId]`（跨适配器共享的选择）；`/model` 列出时标注「桌面模式按消息生效，桌面 UI 显示不同步」。
- 生效：`qoder-desktop` 适配器每次 `submitRich` 携带 `model = state.models[userId] ?? config.desktop.model`（空则交由执行端默认）。
- 语义校准（🟠 M1 实测）：观察 `chatSessions.list` 会话摘要 `model` 字段是否随提交更新；无论按轮或会话级，均满足「微信侧轮次用所选模型」。若桌面执行端拒绝未知模型 → 映射为可读错误，不自动回退（需求 4.4）。
- `/status`：显示所选模型 + 桌面会话摘要中的当前模型（可能不同，文案区分「微信侧选择 / 桌面端当前」）。

### 5.5 绑定与命令适配（`src/bridge/commands/`）

| 命令 | cli 后端 | desktop 后端 |
| --- | --- | --- |
| `/bind`（新增） | 「仅桌面模式可用」 | `chatSessions.list({authorityEndpointId, limit:10})` → 「标题 · 相对时间」+序号；`/bind <n>` 写入 `state.bindings[userId]={sessionId,title}`；绑定会话不新建、不 `updatePresentation` |
| `/unbind`（新增） | 同上提示 | 清除 binding，下条消息 `newSession` |
| `/new` | 现有语义 | 清除 binding 与当前会话记录（`state.sessions` 删除该用户记录） |
| `/sessions` | 现有 CLI 列表 | desktop：复用 `/bind` 列表 + 当前绑定标记 |
| `/stop` | 现有 cancel | `interrupt`（见 5.3） |
| `/model` | 现有 | 见 5.4 |
| `/help` `/status` | 现有 | 增加后端类型、SDK 连接状态、会话/绑定、模型双栏说明 |

命令可用性由适配器 `capabilities` 驱动（见 5.6）：未声明能力时给出统一「当前适配器不支持」文案，不静默降级。会话解析优先级（desktop）：`state.bindings[userId]` > `state.sessions[userId].sessionId` > 新建。`/bind` 目标失效（`chatSessions.list` 无此 id 或提交报不存在）→ 清除 binding 并提示（需求 3.4）。

### 5.6 适配器架构（`src/adapters/`）

```
src/adapters/
├── types.ts                 # AgentAdapter / AgentRunInput / AgentRunResult / AgentCapabilities
├── registry.ts              # resolveAdapter(config)：backend → 适配器（桌面适配器惰性动态 import）
├── qoder-cli.ts             # 包装现有 runQoder（src/bridge/qoder.ts 行为不变）
└── qoder-desktop/
    ├── profile.ts           # DesktopProfile 定义与 auto 识别
    ├── profiles/qoder-cn.ts # 当前实现：凭据 env、endpoint 路径、协议常量、方法/权限映射
    ├── sdk.ts               # 帧编解码/握手/请求/订阅/重连（5.2）
    ├── transport.ts         # 适配器 run 实现（5.3）
    └── errors.ts            # SDK 错误 → errorClass/errorDetail 映射
```

```ts
interface AgentCapabilities {
  modelSwitch: 'invocation' | 'message' | 'none'; // cli=invocation；desktop=message（submitRich.model）
  sessionBinding: boolean;    // /bind、/unbind、/sessions 远端列表
  interrupt: boolean;         // /stop
  attachments: boolean;
  workingDirectory: boolean;  // 能否指定 cwd（cli=true，desktop=false）
}
interface AgentRunInput { prompt: string; sessionId?: string; name?: string; model?: string;
  timeoutMs: number; permissionMode?: string; attachments?: string[];
  appendSystemPrompt?: string; memory?: boolean; cwd?: string;
  taskId: string; errorMaxChars?: number; onStart?: (cancel: () => void) => void }
interface AgentRunResult { ok: boolean; text: string; sessionId?: string; modelUsed?: string;
  errorKind?: QoderErrorKind; errorClass?: QoderErrorClass; errorCode?: string;
  errorDetail?: string; error?: string; exitCode?: number | null;
  diagnosticPath?: string; durationMs: number }
interface AgentAdapter { readonly id: 'qoder-cli' | 'qoder-desktop' | (string & {});
  readonly capabilities: AgentCapabilities; run(input: AgentRunInput): Promise<AgentRunResult> }
```

- service：`const adapter = deps.adapter ?? resolveAdapter(config)`；`deps.runQoder` 注入点由 `deps.adapter` 取代（测试注入适配器），`service.ts:588/:624` 改为 `adapter.run(...)`，其余编排不变。
- 命令层通过 `CommandContext.capabilities` 判定：`/bind` `/unbind`、`/sessions`（远端列表）要求 `sessionBinding`；`/stop` 要求 `interrupt`；`/model` 按 `modelSwitch`（`invocation`/`message`）生成对应文案与生效方式。
- 扩展路径：新增 agent = 新适配器文件 + 注册；新增桌面发行版 = 新 DesktopProfile，transport/SDK 主体不动（需求 5.8）。

### 5.7 配置分组、迁移与后端/Profile 解析

Qoder 专属配置按端分组，共享配置置顶（需求 5.5）：

```ts
interface Config {
  // --- 共享（端无关） ---
  backend: 'auto' | 'cli' | 'desktop';
  baseUrl; token; botId; ownerUserId; allowFrom; allowFirstSender;      // iLink
  inboxDir; ttsVoice; typingKeepAliveMs; maxReplyChars; maxRepliesPerTurn; pollTimeoutMs;
  outboxMaxItems; outboxTtlMs; poisonMaxAttempts; transientMaxAttempts;
  quarantineMaxItems; quarantineTtlMs; userErrorMaxChars; errorDedupWindowMs;
  diagnosticMaxBytes; diagnosticRetentionDays; sessionListLimit;
  // --- CLI 端专属 ---
  cli: { bin; model; permissionMode; cwd; memory; personaFile; timeoutMs; preflightTimeoutMs };
  // --- 桌面端专属 ---
  desktop: { profile: 'auto' | 'qoder-cn' | 'qoder-intl'; model; permissionMode;
             timeoutMs; sessionTitle; credentialFile?: string };
}
```

- **env 前缀**：`QWB_CLI_*`（`BIN`/`MODEL`/`PERMISSION_MODE`/`CWD`/`MEMORY`/`PERSONA_FILE`/`TIMEOUT_MS`/`PREFLIGHT_TIMEOUT_MS`）与 `QWB_DESKTOP_*`（`PROFILE`/`MODEL`/`PERMISSION_MODE`/`TIMEOUT_MS`/`SESSION_TITLE`/`CREDENTIAL_FILE`）；新名优先。
- **旧 env 兼容（永久读取，不删除）**：`QWB_QODER_BIN→cli.bin`、`QWB_MODEL→cli.model`、`QWB_PERMISSION_MODE→cli.permissionMode`、`QWB_CWD→cli.cwd`、`QWB_MEMORY→cli.memory`、`QWB_PERSONA_FILE→cli.personaFile`、`QWB_TIMEOUT_MS→cli.timeoutMs`、`QWB_PREFLIGHT_VERSION_TIMEOUT_MS→cli.preflightTimeoutMs`。
- **配置文件迁移**：`loadConfig` 检测旧扁平键（`qoderBin`/`qoderModel`/`permissionMode`/`cwd`/`memoryEnabled`/`personaFile`/`qoderTimeoutMs`/`preflightVersionTimeoutMs`）→ 写入 `cli.*` → 备份原文件为 `config.pre-v0.7.<ts>.json` → 原子持久化并记日志；迁移幂等（已迁移不再改），未知字段原样保留。**读写容错沿用现状**：配置文件 JSON 非法时维持「告警 + 用默认值」且不覆写原文件；迁移写盘失败（权限/磁盘）时以内存归一结果继续运行并告警，原文件不动、下次启动重试，不因迁移阻断服务。
- **新配置的合并语义**：组内逐字段合并（`{...DEFAULT.cli, ...file.cli}`、`{...DEFAULT.desktop, ...file.desktop}`），避免手写部分 `cli` 对象导致其它 CLI 字段丢失；新老键并存时新结构优先并告警一次。
- **CLI 参数（原名称不变，需求 5.6③）**：`--cwd→cli.cwd`、`--permission-mode→cli.permissionMode`、`--model→cli.model`、`--qoder-bin→cli.bin`、`--timeout-ms→cli.timeoutMs`，其余共享参数（`--owner`/`--allow`/`--base-url`/`--inbox-dir`/`--token`）映射不变。**当实际后端解析为 desktop 且用户传了 `--permission-mode`/`--cwd`**：输出一次性提示「该参数仅作用于 CLI 后端，桌面模式请用 `QWB_DESKTOP_PERMISSION_MODE` / 配置文件 `desktop.*`」，不静默忽略。
- **编程接口兼容（需求 5.6④）**：`runService(overrides)` 接受 `Partial<Config> & LegacyFlatOverrides`（8 个旧扁平键自动归一，打一次 deprecated 日志，不报错）；`DEFAULT_CONFIG` 保持嵌套结构，同时为 8 个旧键定义只读 getter（返回 `cli.*` 等效值，`@deprecated` 标注），现有 `DEFAULT_CONFIG.qoderBin` 等读取不破坏；`BridgeHandle.config` 返回嵌套结构（0.7.0 起类型变化，README 注明）。
- **默认值**：`cli.permissionMode` 保持现默认 `dont_ask`（现网文件中的 `bypass_permissions` 会迁移保留）；`desktop.permissionMode` 默认 `bypassPermissions`；`desktop.timeoutMs` 默认 10 分钟；`desktop.model` 默认空（用执行端默认）。
- **状态**：`SessionRecord` 用 `adapter?: 'qoder-cli' | 'qoder-desktop'`（旧记录无字段 → `qoder-cli`，升级后 CLI 会话原样续接；`bin` 仅用于 CLI 同适配器内 bin 变更警告，桌面记录不写）+ `authorityEndpointId?: string`；`State` 新增 `bindings: Record<userId, {sessionId, title, boundAt}>`（缺省 `{}`）。
- **解析时序**：`resolveBackend(config)`（显式 > env 凭据探测）→ `selectDesktopProfile(config.desktop.profile, env)`（`qoder-cn` 当前唯一实现；`qoder-intl` 未实现时给出明确「不支持」错误）→ `resolveAdapter(config)`；结果写日志与 `/status`。`desktop` 但无 `QODER_SDK_CREDENTIAL_FILE` → 启动失败（exit 1），引导重新安装/授权插件。
- **后端切换不迁移会话**：`record.adapter !== adapter.id` → 忽略旧 sessionId 新建（吸取 11-24 切 qodercn 教训）；状态写入沿用现有原子写（`saveState`），新增字段全部可选。

Desktop Profile 定义（多桌面发行版兼容，需求 5.7）：

```ts
interface DesktopProfile {
  id: 'qoder-cn' | 'qoder-intl';
  displayName: string;
  credentialEnv: string;                    // qoder-cn: QODER_SDK_CREDENTIAL_FILE
  protocol: string;                         // qoder.application-sdk.v1
  sdkVersion: string;                       // 0.2.0-development.0
  permissionModeMap: Record<string, string>;// snake→camel
  methods: Record<string, string>;          // 逻辑方法名→实际方法名（当前同名，预留差异）
  endpointRelPaths: string[][];             // [['ipc','application-sdk.json']]
  appDataDirCandidates(home: string): string[]; // qoder-cn: com.qodercn.app.stable 等
}
```

`qoder-intl` 为 🔵 预留：接口就位、契约未知（🟠），实现时只新增 Profile 文件与候选路径，不改 transport/SDK。

### 5.8 插件 CLI（`src/cli.ts` 子命令 `plugin`）

| 子命令 | 行为 |
| --- | --- |
| `qwb plugin install` | 定位包内 `dist-plugin/qoder-wechat-bridge-<版本>.zip` → 打印路径与桌面扩展页上传/授权步骤（**不再执行 CLI 目录安装**：实测只写注册表、不触发 SDK 授权）；`plugin status` 校验凭据与握手 |
| `qwb plugin status` | 输出：插件注册表记录（`installed_plugins_v2.json`）、凭据文件存在性、endpoint 文件、握手探测（能连则显示 descriptor.endpointId 与 `chatSessions.list` 前 3 项标题，不能连则显示错误码） |
| `qwb plugin uninstall` | `qoderclicn plugins uninstall qoder-wechat-bridge` → 提示桌面已停止插件进程；若旧 launchd 服务存在则提示 `qwb uninstall` |

退出码：0 成功；1 运行失败（安装失败/握手失败/未授权）；2 参数错误。`status` 的握手探测失败不抛异常，退出码 0（状态查询语义），错误码写入输出。

### 5.9 安全设计

- 凭据：生命周期进程仅从 env 指定文件读取一次入内存（CLI/status 允许发现后校验）；不复制、不缓存到磁盘；日志与诊断（`writeDiagnostic`）对 `privateKeyPkcs8Pem`/`nonce`/`signature` 全量脱敏（`redactSensitive` 扩展字段名黑名单）。
- 授权：sdk.json 仅声明 4 个 scope；不声明 `auth.getAccessToken`（一方专属）与 `system.describe`（无需）。
- 提权边界：`permissionMode` 由配置决定并映射透传（现网即完全访问）；README 明示风险与收紧示例；不在插件内实现任意 SDK 方法透传（transport 只暴露白名单中实际使用的 6 个方法）。
- 本地 socket 仅本用户可连（桌面自行保证 endpoint 目录 0700/socket 0600），客户端不绕过。

### 5.10 配置分组与端归属矩阵

| 分组 | 配置项 | env | 归属与说明 |
| --- | --- | --- | --- |
| 共享（顶层） | `backend` | `QWB_BACKEND` | `auto`（默认）/`cli`/`desktop`；解析后写日志与 `/status` |
| 共享（顶层） | `baseUrl` `token` `botId` `ownerUserId` `allowFrom` `allowFirstSender` | `QWB_BASE_URL` 等（不变） | iLink 鉴权与准入，端无关 |
| 共享（顶层） | `inboxDir` `ttsVoice` `typingKeepAliveMs` `maxReplyChars` `maxRepliesPerTurn` `pollTimeoutMs` `outbox*` `poison/transient/quarantine*` `userErrorMaxChars` `errorDedupWindowMs` `diagnostic*` `sessionListLimit` | `QWB_*`（不变） | 收发/可靠性/诊断管线，端无关 |
| `cli.*` | `bin`（原 `qoderBin`） | `QWB_CLI_BIN`（旧 `QWB_QODER_BIN`） | CLI 端 spawn 目标；桌面端不读取 spawn，但 `listModels()` 与 `plugin install` 探测仍引用（⚠️ 部分复用） |
| `cli.*` | `model`（原 `qoderModel`） | `QWB_CLI_MODEL`（旧 `QWB_MODEL`） | CLI 默认模型，仅 CLI 适配器读取 |
| `cli.*` | `permissionMode` | `QWB_CLI_PERMISSION_MODE`（旧 `QWB_PERMISSION_MODE`） | 仅 CLI；默认保持 `dont_ask`，现网文件值迁移保留 |
| `cli.*` | `cwd` | `QWB_CLI_CWD`（旧 `QWB_CWD`） | 仅 CLI；桌面端无指定工作区能力（❌ 对桌面无效） |
| `cli.*` | `memory` | `QWB_CLI_MEMORY`（旧 `QWB_MEMORY`） | 仅 CLI headless 的 `QODER_MEMORY_HEADLESS`（❌ 对桌面无效） |
| `cli.*` | `personaFile` | `QWB_CLI_PERSONA_FILE`（旧 `QWB_PERSONA_FILE`） | 仅 CLI `--append-system-prompt`；桌面 v1 不注入人设（❌ 对桌面无效） |
| `cli.*` | `timeoutMs` | `QWB_CLI_TIMEOUT_MS`（旧 `QWB_TIMEOUT_MS`） | CLI 任务超时 |
| `cli.*` | `preflightTimeoutMs` | `QWB_CLI_PREFLIGHT_TIMEOUT_MS`（旧 `QWB_PREFLIGHT_VERSION_TIMEOUT_MS`） | CLI `--version` 预检超时；桌面端改为凭据/握手探测（⚠️ 语义替代） |
| `desktop.*` | `profile` | `QWB_DESKTOP_PROFILE` | `auto`/`qoder-cn`/`qoder-intl`（预留）；决定凭据 env、endpoint 路径、映射表 |
| `desktop.*` | `model` | `QWB_DESKTOP_MODEL` | 桌面默认模型 → `submitRich.model`（`/model` 用户选择优先；空=执行端默认） |
| `desktop.*` | `permissionMode` | `QWB_DESKTOP_PERMISSION_MODE` | 默认 `bypassPermissions`（完全访问）；映射官方枚举透传（需求 2.8） |
| `desktop.*` | `timeoutMs` | `QWB_DESKTOP_TIMEOUT_MS` | 提交 + 观测总超时（默认 10 分钟） |
| `desktop.*` | `sessionTitle` | `QWB_DESKTOP_SESSION_TITLE` | 新建会话命名，默认 `微信 (qwb)` |
| `desktop.*` | `credentialFile` | `QWB_DESKTOP_CREDENTIAL_FILE` | 覆盖凭据路径（`plugin status`/调试用）；正常由桌面注入 env |

- 旧 env 与旧扁平配置键的兼容读取见 5.7；迁移后写入 `cli.*`，桌面分组不继承任何 CLI 端默认。
- ❌ 的四项（`cwd`/`memory`/`personaFile`/`bin` 的 spawn 语义）在桌面端不生效，`/status` 与文档明确标注，不做静默兼容。

## 6. 正确性属性（由 EARS 逐条推导）

### 正确性属性 1：后端与 Profile 解析确定性

_For any_ 环境变量与配置组合，`runService` SHALL 在启动时解析出唯一的（后端, Desktop Profile）组合（显式配置优先，其次 env 凭据探测），且解析结果写入日志与 `/status`。

**验证需求：需求 5.1、5.7**

### 正确性属性 2：会话命名空间隔离

_For any_ `SessionRecord`，当 `record.adapter` 与当前适配器不一致时，桥接 SHALL 忽略该 sessionId 并以新建会话执行，绝不复用跨适配器会话 ID。

**验证需求：需求 5.2、5.4**

### 正确性属性 3：凭据不外泄

_For any_ 运行路径（正常/异常/诊断/崩溃恢复），桥接 SHALL 不将私钥、nonce、签名原文写入日志、诊断文件或 state.json。

**验证需求：需求 7.1、7.2**

### 正确性属性 4：未授权不连网

_For any_ 启动场景，若凭据文件缺失、不可读或未授权（`SDK_CLIENT_UNAUTHORIZED`），桥接 SHALL 不建立任何微信消息投递，并以固定错误码与可操作提示呈现状态。

**验证需求：需求 1.3、7.3、8.1**

### 正确性属性 5：消息不因链路故障丢失

_For any_ 桌面连接中断/提交失败场景，原始入站消息 SHALL 保留在现有 outbox/队列语义中等待重试或按失败提示处理，不因 SDK 异常被静默丢弃。

**验证需求：需求 2.7、8.3**

### 正确性属性 6：新建会话幂等

_For any_ 同一 `taskId` 的重复提交（桥接重试），桌面会话 SHALL 最多被创建一次；`inputId=taskId` 保证重复提交被执行端识别。

**验证需求：需求 2.1**

### 正确性属性 7：轮次归属正确

_For any_ 会话中并存的多个 turn（微信发起 + 桌面用户操作），回传微信的文本 SHALL 仅包含本 `taskId` 对应 turnId 的 assistant 顶层 text 块。

**验证需求：需求 2.4**

### 正确性属性 8：绑定生命周期一致

_For any_ `/bind → 消息 → /unbind` 序列，绑定前的会话记录、绑定后的投递目标与解绑后的新建行为 SHALL 与状态存储一一对应，无悬挂绑定。

**验证需求：需求 3.1-3.4**

### 正确性属性 9：模型参数不静默回退

_For any_ 用户选择的模型，桌面提交 SHALL 携带该模型；若执行端拒绝，错误 SHALL 明确可读且不自动改用其他模型。

**验证需求：需求 4.2-4.4**

### 正确性属性 10：桌面模式命令如实反映能力

_For any_ `/help` `/status` 输出，桌面模式 SHALL 显示后端类型与桌面连接状态；CLI 专属或不可用能力 SHALL 以明确文案区分，不静默降级。

**验证需求：需求 4.6、4.7**

### 正确性属性 11：权限映射确定且不静默降级

_For any_ 配置的 `desktop.permissionMode`（5 个合法值之一），`qoder-desktop` 适配器 SHALL 按 Profile 映射表传入对应桌面枚举，绝不静默省略；非法配置值 SHALL 在启动时报错而不是回落默认。

**验证需求：需求 2.8**

### 正确性属性 12：配置兼容与迁移等价（四类入口）

_For any_ 现有配置输入——扁平 `config.json`、旧 `QWB_*` 环境变量、现有 CLI 参数、`runService` 旧扁平覆盖——升级后的 CLI 后端生效值 SHALL 与升级前逐项一致；迁移 SHALL 幂等、保留未知字段、不因迁移失败阻断服务，且不覆写非法原文件。

**验证需求：需求 5.6**

### 正确性属性 13：适配器扩展隔离

_For any_ 新增适配器或 Desktop Profile，服务编排与命令层 SHALL 仅通过 `AgentAdapter` 接口与 `capabilities` 交互；命令可用性 SHALL 由 capabilities 决定，不得按适配器 id 特判。

**验证需求：需求 5.7、5.8**

## 7. 错误处理

| 场景 | 行为 |
| --- | --- |
| `QODER_SDK_CREDENTIAL_FILE` 缺失 / 文件不可读 | 启动失败（exit 1），固定错误码 `PLUGIN_SDK_CREDENTIAL_MISSING`；提示重新安装并授权插件 |
| 凭据格式非法 / 私钥非 ed25519 | 不发起连接；`SDK_CREDENTIAL_INVALID`；提示重新授权 |
| endpoint 文件缺失/过期（`SDK_ENDPOINT_STALE`） | 重新读取 endpoint 文件并重连一次；仍失败 → `DESKTOP_OFFLINE` |
| 握手 `SDK_CLIENT_UNAUTHORIZED` | 提示「插件未获授权或授权被撤销」+ 桌面插件页操作指引（需求 8.1） |
| 握手 `SDK_VERSION_TOO_OLD` | 提示升级 Qoder CN 桌面端（需求 8.2） |
| 桌面退出 / socket 拒绝连接 | `DESKTOP_OFFLINE`；指数退避重连；提示用户重发（v1 不自动重放，需求 8.3） |
| invoke 超时 | cancel 帧 + 错误类 `timeout`；不自动重试提交（幂等键仍在，重试由用户/队列决定） |
| `submitRich` 报会话不存在 | 映射 `errorDetail` 含 `session` 关键字 → 自动新建会话重试一次（复用 `service.ts:617` 分支）；仍失败 → 用户错误提示 |
| 模型被拒（未知/策略不允许） | 可读错误「所选模型在桌面端不可用」；保留原选择（需求 4.4） |
| 附件 staging 失败 | `CHAT_SESSION_ATTACHMENT_*` 映射为既有附件错误文案；不投半成品消息 |
| `/bind` 目标已删除 | 提示并清除 binding，回退固定会话（需求 3.4） |
| `/stop` 时轮次已结束 | `interrupt` 返回 `idle` → 回复「任务已结束」类提示，不报错 |
| 检测到挂起审批/追问（`readControl` pendingInteraction） | v1 提示「桌面端正在等待处理，请打开桌面会话操作」（需求非目标说明） |
| 桌面组织策略禁用 YOLO（`security.disableYoloMode`）导致权限降级 | 提示「桌面端权限策略限制，完全访问不可用」；建议收紧为 `auto`/`accept_edits` 或回桌面处理；不静默降级 |
| 旧扁平配置迁移写盘失败（权限/磁盘） | 以内存归一结果继续运行并告警；原文件不动（已备份 `config.pre-v0.7.<ts>.json`），下次启动重试 |
| 配置文件 JSON 非法 | 维持现状：告警 + 使用默认值，不覆写原文件 |
| 桌面后端收到 CLI 专属参数（`--permission-mode`/`--cwd`） | 一次性提示「该参数仅作用于 CLI 后端」+ 桌面配置指引，不静默忽略 |
| `desktop.profile=qoder-intl`（预留未实现） | 启动报「国际版 Profile 尚未支持」，不回落 `qoder-cn` 猜测 |
| 实例锁冲突（旧 CLI 服务存活） | 插件 activate 拒绝启动并写日志：提示先停用旧服务 |

## 8. 测试策略

### 8.1 单测矩阵

| 模块 | 用例 |
| --- | --- |
| `adapters` 注册表 | backend×env → 唯一适配器；desktop 适配器惰性加载；capabilities 驱动命令可用性（未声明能力给出统一文案） |
| `qoder-desktop` profile | auto 识别 `qoder-cn`（env/凭据路径）；显式 `qoder-intl` 返回「尚未支持」；权限模式映射表逐值断言 |
| `qoder-desktop/sdk` 帧编解码 | 正常往返 / 分片半帧 / 超限帧 / 非法 JSON / 非 protocol 字段 |
| `qoder-desktop/sdk` 握手 | golden Ed25519 测试向量签名字节一致；nonce/challenge 流程状态机；5s 超时；错误码映射 |
| `qoder-desktop/sdk` 凭据校验 | 权限 0600 / symlink / 超大 / 字段缺失 / 私钥非 ed25519 |
| `qoder-desktop/sdk` 请求订阅 | requestId 复用拒绝；超时 abort 发 cancel；subscribe→event→ack 顺序；release |
| `qoder-desktop/transport` | mock unix server 全链路：newSession/续聊/queued/steer；watchMessages patch 聚合（text/thinking/tool 混合 fixture）；终态与超时；interrupt |
| `qoder-desktop/transport` 附件 | staging 成功入参、失败映射、不投半成品 |
| `service` 解析 | auto/cli/desktop × env 有无 × 显式配置；desktop 缺凭据启动失败；结果写日志 |
| `service` 会话隔离 | 旧 `adapter` 记录跨适配器忽略并新建；绑定优先于会话记录 |
| `config` 分组与迁移 | 旧扁平 config/env → `cli.*` 等效逐项断言；迁移幂等；未知字段保留；备份文件生成；组内逐字段合并（部分 `cli` 对象不丢默认）；非法 JSON 容错不覆写；sessions.json 无新字段读取归一；round-trip 不丢字段 |
| `config` 兼容四入口 | 真实 config.json 键快照（脱敏 token）迁移后 CLI 生效值逐项与升级前一致；8 个旧 env 别名；旧 CLI 参数（`--cwd`/`--permission-mode`/`--model`/`--qoder-bin`/`--timeout-ms`）映射；`runService` 旧扁平覆盖归一；`DEFAULT_CONFIG` 旧键 getter 返回 `cli.*` 等效值 |
| `commands` | `/bind` 列表渲染（>10 截断、相对时间）、`/unbind`、`/new`、desktop 下 `/model` 文案与参数透传 |
| `cli plugin` | install/status/uninstall 子命令参数与输出（mock 子进程） |

### 8.2 集成 / 冒烟

- **M0 真机冒烟（先验证风险最高环节）**：最小插件（同包结构，activate 仅握手 + `chatSessions.list` 打日志）→ `qoderclicn plugins install` → 用户在桌面点授权 → 验证：凭据出现、lifecycle 拉起、握手成功、列表可用；记录插件热加载行为（🟠）。
- **M3 端到端**：微信文本 → 桌面会话创建并命名 → 回复回微信 → `/bind` 切换 → `/stop` → 桌面退出后消息排队与重连。
- 回归：CLI 后端全量既有测试必须保持绿色（不回归）。

## 9. 兼容与守门

- CLI 适配器行为零变化；桌面适配器惰性动态 import，无桌面环境零成本。
- 旧扁平配置与旧 env 永久兼容读取（见 5.7），新名优先；迁移幂等并在修改前备份。
- 现有 CLI 参数名称与语义不变（内部映射 `cli.*`）；`runService` 旧扁平覆盖继续接受（deprecated 日志）；`DEFAULT_CONFIG` 旧键以只读 getter 保留，现有程序化读取不破坏。
- `sessions.json` / `state.json` 新增字段全部可选，旧版本桥接读取时忽略未知字段；升级后 CLI 会话（无 `adapter` 字段）原样续接；降级（desktop → cli）安全，反向需重新绑定。
- 自有插件与官方 wechat-channel 互不依赖、可共存：各自独立 iLink 机器人身份与 SDK 客户端凭据/scope，互不干扰（连接数上限 16 足够）。
- 守门用例：`backend=auto` 且无凭据 env → 行为与今日完全一致（含 launchd 自启链路）；旧配置迁移后 `cli.*` 等效值逐项断言。

## 10. 风险与开放问题

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 本地（三方）插件的 SDK 授权被桌面拒绝或仅限市场插件 | 方案不成立 | M0 先验证；失败则降级：自建 marketplace JSON 或 `plugins install <https zip>`（先例均走官方安装验证管线） |
| CLI 安装插件后运行中桌面不热加载 | 安装后需重启桌面才生效 | M0 实测并写入安装指引；`plugin status` 检测注册表与进程状态给出提示 |
| 桌面版本升级调整协议/白名单 | 客户端失效 | 协议常量与错误码集中 `src/desktop/sdk.ts`；失败提示升级或切回 CLI；`backend=auto` 在无凭据时天然回落 CLI |
| `submitRich.model` 语义与预期不符（按轮/会话） | `/model` 行为与文案偏差 | M1 实测校准，文案随实测结果定稿 |
| 附件 staging 契约细节（chunk 大小/字段）未实测 | 附件投递失败 | M1 按 bundled 客户端契约实现 + 真机用例；失败时明确报错不静默丢附件 |
| 插件与旧 launchd 服务同时运行 | state 双写/消息竞争 | 实例锁 + `mode` 标记互斥；安装指引要求先停旧服务 |
| 默认完全访问（`bypass_permissions`）叠加微信侧触发 | 持有该机器人对话 = 整机操作权限；owner 账号被盗或 `allowFrom` 放宽即高危 | 准入沿用 `ownerUserId`/`allowFrom`；README/RUNBOOK 显著提示；可一键收紧为 `auto`/`accept_edits` |
| `dont_ask` 被误解为「完全访问」 | 需要确认的动作被自动拒绝，任务大面积失败 | 文档与 `/status` 标注各模式语义（`dont_ask`=自动拒绝，`bypass_permissions`=跳过批准） |
| Qoder 国际版桌面是否提供同类 SDK 未知 | 「多桌面发行版」目标需等待 | Desktop Profile 接口已就位；本期不阻塞，契约核实后只新增 Profile |
| 用户误以为本方案复用官方微信通道 | 安装/授权指引混乱 | 文档明确：自有插件 + 自有机器人，官方通道互不依赖、可共存 |

**开放问题**：

1. ✅【已定 2026-12-08】热加载：CLI 安装后运行中桌面即时感知注册表；🟠 授权确认弹窗与凭据发放待用户在桌面端点接受后回填。
2. 🟠【待外部契约】`submitRich.model` 语义与 `chatSessions.list` 摘要 `model` 更新时机 — 待 M1 实测。
3. 🟠【待外部契约】附件 staging 字段已从 app.asar 契约 chunk（`D3DlXmR7.js`）核实并实现（单发 base64 + sha256，>1MB 走 chunk，图片上限 10MB/其他 100MB）；待 M1 真机验证。
4. ✅【已定 2026-12-08】桌面会话标题改为可配置 `desktop.sessionTitle`，默认 `微信 (qwb)`；v1 不设 icon。
5. 🟠【待外部契约】Qoder 国际版桌面 Application SDK 是否存在及契约 — 核实后新增 `qoder-intl` Profile。
6. ⚪【待评审】配置迁移的备份命名与回滚步骤（`config.pre-v0.7.<ts>.json`）。

## 11. 影响范围

| 面 | 变化 |
| --- | --- |
| 新增模块 | `src/adapters/{types,registry,qoder-cli}.ts`、`src/adapters/qoder-desktop/{profile,profiles/qoder-cn,sdk,transport,errors}.ts`、`src/bridge/commands/{bind,unbind}.ts`、`src/plugin/`（CLI plugin 子命令）、`plugin/`（插件包源码与构建脚本） |
| 修改模块 | `src/bridge/service.ts`（adapter 注入与调用点）、`src/config.ts`（配置分组重构 + 旧键/旧 env 迁移 + SessionRecord/bindings 字段）、`src/commands.ts`（注册新命令 + capabilities 注入）、`src/cli.ts`（plugin 子命令 + 现有参数内部映射 `cli.*`，参数名不变）、`src/index.ts`（`DEFAULT_CONFIG` 旧键只读 getter）、`src/bridge/failure.ts`（新错误类文案）、`src/models.ts`（读 `cli.bin`） |
| 数据文件 / 配置 | `config.json` 结构升级（新增 `backend`、`cli.*`、`desktop.*`；旧扁平键迁移并备份）；`sessions.json`/`state.json` 新增可选字段 |
| 文档 | README/RUNBOOK：双后端与配置分组、插件安装/授权、官方通道关系说明、限制（/model 语义、工作区、人设、桌面未运行不可用） |
| 升级兼容 | 旧版本读新 state 忽略新增字段；新版本读旧 state 归一 `qoder-cli`；回滚需恢复配置备份（见 §12） |

## 12. 发布与回滚

- **版本**：0.6.0 → 0.7.0（minor，新增功能）。
- **发布方式**：`npm run build` + `npm run build:plugin` → `npm publish`（需主人登录执行）；插件包随 npm 包 `files` 分发。
- **安装切换**：`npm i -g @jcyao/qoder-wechat-bridge@0.7.0` → `qwb plugin install` → 桌面点授权 → `qwb uninstall`（停旧 launchd 自启；旧配置保留）。
- **回滚**：`qwb plugin uninstall` → 恢复 `config.pre-v0.7.<ts>.json` 备份（0.6.0 不识别分组结构）→ `qwb install`（恢复 launchd）+ `QWB_BACKEND=cli` → npm 回退 0.6.0。state 新增字段对 0.6.0 不可见，无需数据回滚。

## 13. 评审与修订记录

- **评审确认项**：

| 日期 | 参与人 | 结论 / 拍板 / Action items |
| --- | --- | --- |
| 2026-12-08 | 主人 / Qoder | 宿主形态=桌面插件生命周期；会话映射=固定会话+/bind；双后端并存；/model 按消息携带 `model` |
| 2026-12-08 | 主人 / Qoder | 权限：桌面模式映射透传 `permissionMode`，沿用现网 `bypass_permissions`（完全访问）；`dont_ask` 语义为自动拒绝，文档标注；新增 5.10 配置分组与端归属矩阵 |
| 2026-12-08 | 主人 / Qoder | 结构评审：① 配置按端分组（`cli.*`/`desktop.*` + `QWB_CLI_*`/`QWB_DESKTOP_*`，旧键自动迁移）；② 引入 AgentAdapter 适配器层与 Desktop Profile（国际版预留）；③ 澄清自有插件不依赖官方 wechat-channel。`desktop.permissionMode` 独立默认 `bypassPermissions` |
| 2026-12-08 | 主人 / Qoder | 兼容性硬约束：现有四类入口（扁平 config.json、旧 env、现有 CLI 参数、runService 旧扁平覆盖）全部保持可用；升级后 CLI 生效值逐项一致；`DEFAULT_CONFIG` 旧键只读 getter；迁移失败不阻断、不覆写原文件 |

- **实现期修订记录**：
  - 2026-12-08：官方 wechat-channel 插件在调研期间被桌面端卸载，附件契约改由 app.asar 服务端契约 chunk 核实（`stageAttachment`/`stageAttachmentChunk`/`discardAttachments` 字段级确认）。
  - 2026-12-08：插件 CLI 校验要求内容入口，插件包补充 `bin/qwb`；`qoderclicn plugins validate` 通过。
  - 2026-12-08：实现期发现并修复 SDK 订阅帧类型错误（subscribe 误复用 invoke 帧），已由 mock 服务端测试覆盖。
  - 2026-12-08：真机问题 — CLI 目录安装不触发桌面 SDK 安装事务，插件详情显示「安装未完成、SDK 权限不可用」；改为打包 zip 走桌面安装器（find-extensions → `install_extension`）后授权与凭据正常发放。
  - 2026-12-08：真机问题 — 插件包未携带 node_modules，生命周期宿主因 `ERR_MODULE_NOT_FOUND: cross-spawn` 被 SIGKILL；将 `cross-spawn`（qoder/sessions）与 `login`（qrcode）改为函数内动态导入，生命周期依赖图不含任何外部 npm 包，插件包不再需要 node_modules。
  - 2026-12-08：真机问题 — 桌面 descriptor.protocolVersion 为 `{major,minor}` 对象，SDK 按字符串解析抛错且清空 handshake 后未拒绝导致 connect 永久挂起；已兼容对象形态并保证异常路径必拒绝（补单测）。
