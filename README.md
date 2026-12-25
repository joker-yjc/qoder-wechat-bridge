# @jcyao/qoder-wechat-bridge

把**个人微信单聊**接到**本机 Qoder**：在手机上发一句话，电脑上的 Qoder 干活，结果自动回到微信。

适合"人不在电脑前，但想让电脑上的 Qoder 继续干活"的场景。

> 当前版本 `0.7.0`，支持两种运行模式：**桌面模式**（作为 Qoder CN 桌面端插件，微信消息变成桌面里看得见的任务，推荐）和 **CLI 模式**（无头常驻，适合服务器）。功能上支持单聊文本、主动提醒、双向图片/文件/视频、语音接收（平台转写）。`0.2` 起出站故障隔离与补发队列，`0.3` 起失败提示按语义归类并对同类错误去重，`0.4` 起实例互斥与优雅停服，`0.7` 起桌面端接入与双后端配置。

---

## 它能帮你做什么

装了它之后，你可以在微信里给机器人发这些话：

| 你想做的事 | 在微信里发 |
|---|---|
| 改代码 | `把 my-app 的登录接口加上参数校验，改完跑一遍测试` |
| 看项目状态 | `看一下当前目录 git 状态，有哪些没提交的改动` |
| 整理文件 | `把桌面上这周下载的截图按日期归档到 Pictures/Screenshots` |
| 写文档 | `根据 README 写一份给新同事的上手说明，存成 docs/onboarding.md` |

执行过程在你电脑上的 Qoder 里完成，结果会分条发回微信。

**它不适合做什么**：群聊（官方通道不支持）、实时聊天（一个任务要跑一会儿）、替你保管密码或密钥。

---

## 先选运行模式

同一个桥接有两种装法，装的时候二选一（同一台机器同一时刻只能跑一个）：

| | 桌面模式（推荐） | CLI 模式 |
|---|---|---|
| 是什么 | 作为 Qoder CN 桌面端插件运行 | 在本机后台跑一个无头服务 |
| 任务长什么样 | 微信消息变成桌面端的「微信 (qwb)」任务，进度、审批在桌面里看得见 | 任务在 CLI 侧执行，桌面历史里看不到 |
| 需要什么 | Qoder CN 桌面端（0.6.x+） | Qoder CLI，并且已登录 |
| 进程谁管 | 桌面端托管：桌面启动自动拉起，退出自动停止 | 你自己起（`qoder-wechat run`），或配 launchd 常驻 |
| 适合谁 | 想在电脑上看着 Agent 干活、随时接管 | 服务器 / 无头环境，或习惯纯终端 |

两种模式共用同一份微信登录与配置；从一种切到另一种时，先停掉旧服务再装新的（实例锁会拦住第二个实例）。

## 开始前，你需要准备

两种模式都需要的四样东西：

### 1. 一台会开着的电脑

桥接跑在这台电脑上。电脑关机、休眠、或者桥接进程停掉，微信里就没人干活了。

### 2. Node.js 20 或更高版本

打开终端（Mac 上是「终端」App），输入：

```bash
node -v
```

看到 `v20.x.x` 或更高就行。低于 20（比如 `v16`）需要先升级，推荐去 [nodejs.org](https://nodejs.org) 下载 LTS 版本，或用版本管理工具：

```bash
n 22                # 如果你用 n
fnm install 22 && fnm use 22   # 如果你用 fnm
```

### 3. 一个微信号

建议先用**小号**试。绑定后这个号会长期被机器人接管，反复扫码、发送太频繁都可能触发微信风控。微信版本需要 ≥ 8.0.69。

两种模式都需要你**用手机扫一次码**，把微信绑到机器人上。这一步 Agent 替代不了。

### 4. Qoder 本体（按模式二选一）

- **桌面模式**：安装并登录 Qoder CN 桌面端（0.6.x 起支持本地插件）。不需要登录 CLI。
- **CLI 模式**：安装 Qoder CLI 并登录：

```bash
qodercli --version              # 没有就先安装/升级
qodercli login                  # 浏览器里授权
qodercli -p "只回复两个字：收到"   # 看到「收到」即登录成功
```

> Qoder CLI 的会话和 Qoder 桌面版的会话是**两套**。CLI 模式执行的任务在桌面版历史里看不到；想让任务出现在桌面里，请选桌面模式。

---

## 安装方式 A：桌面模式（推荐）

**装好后它是怎么工作的**：桥接作为 Qoder CN 的本地插件运行。安装时桌面端会弹一次「插件 SDK 授权确认」，你点接受后，插件由桌面端托管——桌面启动它自动恢复，桌面退出它自动停止。微信里的每条消息都会变成桌面端可见的任务，你可以随时在电脑上查看进度、接手操作。

### 手动安装（第一次，大约 5 分钟）

**第 1 步：下载插件包**

打开 [GitHub Releases](https://github.com/joker-yjc/qoder-wechat-bridge/releases)，下载最新版的 `qoder-wechat-bridge-<版本>.zip`。**不要解压。**

> 从源码装的话：`npm run build` 会自动生成 `dist-plugin/qoder-wechat-bridge-<版本>.zip`。

**第 2 步：先把微信登录好（推荐）**

```bash
npm i -g @jcyao/qoder-wechat-bridge
qoder-wechat login
```

终端出现二维码（macOS 上还会自动用预览打开图片），手机微信扫码并确认，看到 `登录成功，token 已保存` 即可。

> 这一步可以跳过：插件首次启动发现未登录微信时，会自动打开二维码图片。但万一微信要求输入手机上的校验码，还是得回终端处理，所以建议先在这里弄好。
>
> 不想全局安装也行：后文所有 `qoder-wechat` 命令都可以换成 `npx -y -p @jcyao/qoder-wechat-bridge qoder-wechat`。

**第 3 步：在桌面端安装插件**

打开 Qoder CN →「扩展」页 →「上传本地插件」→ 选中第 1 步的 zip。

随后会弹出「插件 SDK 授权确认」，**人工点接受**。这一步是桌面端的安全边界，Agent 不能代点，任何"全自动安装"也绕不开它。

**第 4 步：确认装好了**

```bash
qoder-wechat plugin status
```

依次看到这几种输出才算成功（版本号和路径以你的机器为准）：

```
插件安装：已安装 qoder-wechat-bridge@0.7.0
SDK 凭据：~/.qoder-cn/app/sdk-credentials/<profile>/<clientId>.json
SDK 连接：已连接（endpointId=…）
```

**第 5 步：验收**

用手机微信给机器人发一句 `只回复两个字：收到`。Qoder CN 桌面端应出现名为「微信 (qwb)」的任务并跑出结果，微信里也会收到回复。

> 之前用 CLI 模式挂着常驻服务的，先停掉再装插件，否则两个实例会抢同一把锁：
> `launchctl bootout gui/$(id -u)/com.jcyao.qoder-wechat-bridge`（plist 保留；想切回 CLI 模式时用 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.jcyao.qoder-wechat-bridge.plist` 恢复）。

### 装好之后：升级和排查交给 Agent

插件装好后，Qoder 里就有了配套命令，日常维护可以直接说给 Agent：

| 你在 Qoder 里输入 | Agent 会做什么 | 需要你动手的 |
|---|---|---|
| `/qoder-wechat:setup` | 问你要哪种模式；检查 Node、桌面版本、实例锁；下载或构建 zip 并给出路径；装完后跑 `plugin status` 校验；指导微信侧验收 | 上传 zip、点授权、扫码 |
| `/qoder-wechat:status` | 汇总插件安装、SDK 凭据、握手、桌面任务与桥接运行状态 | 无 |
| `/qoder-wechat:doctor` | 只读排错：版本、日志尾部，区分凭据 / 连接 / 登录态 / 实例锁问题 | 无 |

**升级桌面插件**：先卸载旧版（`qoder-wechat plugin uninstall`，或在桌面端移除插件），再上传新 zip、重新授权，最后 `qoder-wechat plugin status` 确认版本号是新的。整个过程可以让 Agent 带你走 `/qoder-wechat:setup`。

## 安装方式 B：CLI 模式

**什么时候选它**：电脑上没有 Qoder 桌面端、跑在服务器上、或者你就是想要纯终端 + 前台进程。任务在 CLI 侧执行，微信和启动它的终端是全部入口。

### 手动安装（三步）

**第 1 步：全局安装**

```bash
npm i -g @jcyao/qoder-wechat-bridge
qoder-wechat --version      # 验证安装
```

> 不想全局安装，也可以每次用 `npx -y -p @jcyao/qoder-wechat-bridge qoder-wechat <命令>`。

**第 2 步：扫码登录微信**

```bash
qoder-wechat login
```

终端里会出现二维码（macOS 上还会自动用预览打开二维码图片）。用手机微信扫码，按手机提示确认。

成功后你会看到：

```
登录成功，token 已保存
```

此时配置写到了 `~/.config/qoder-wechat-bridge/config.json`，里面记录了机器人身份和**唯一允许指挥它的人**（就是扫码的这个微信号）。

**第 3 步：启动服务**

```bash
qoder-wechat run
```

看到这两行就说明起来了：

```
桥接服务启动
服务已启动
```

**这个终端窗口要一直开着。** 关掉窗口、按 `Ctrl+C`、或者电脑关机，服务就停了。

服务挂在后台、或你找不到那个终端窗口时，用 `qoder-wechat stop` 停：手动启动的实例会收到 SIGTERM，**正在执行的 Qoder 任务会一并取消**，正常退出返回 0，超时返回 1。服务由 launchd 之类的监督器托管时，`stop` 不会发信号（发了会被 KeepAlive 重新拉起），而是打印 `launchctl bootout`、验证、恢复和兜底命令，并以退出码 2 表示“仍在运行、需要你手动执行”。运行记录丢失时也会继续按进程和 launchd 标签查找。

> 想固定某个项目目录时：`qoder-wechat run --cwd ~/projects/my-app`。不加就是全局模式，在你自己的用户目录下工作。

### 装好之后：启动和排查交给 Agent

- **Qoder 里已经装了本插件**：输入 `/qoder-wechat:setup`，选「CLI 模式」。Agent 会完成全局安装、拉起扫码、启动服务并验证 `status`；你只需要扫码。
- **没装插件**：在任意 Qoder 会话里把下面这段发给 Agent：

```
帮我安装并启动 qoder-wechat-bridge（CLI 模式）：
1. 检查 node -v ≥ 20，并确认 qodercli 已登录（qodercli -p "只回复两个字：收到"）
2. 全局安装 npm i -g @jcyao/qoder-wechat-bridge
3. 运行 qoder-wechat login，把二维码给我，等我扫码确认
4. 我确认后运行 qoder-wechat run，确认启动成功并跑 qoder-wechat status
5. 告诉我怎么在微信里验收
```

之后「把桥接停了」「看看桥接状态」这类话也可以直接说给 Agent，它会用 `qoder-wechat stop` / `status` 执行。

---

## 在微信里怎么用

1. 打开微信，找到扫码后出现的「微信助手」会话（找不到就在微信里搜索"助手"，或重启一次微信）。
2. 直接发一句话，比如：`列出当前目录下最近修改的三个文件`。
3. 你会看到"正在输入"提示；任务完成后，结果会分条发回来。

> **桌面模式的额外体验**：第一条消息会在 Qoder CN 里创建一个名为「微信 (qwb)」的任务（可用 `desktop.sessionTitle` 改名），之后的消息都续在这个任务里——你可以在电脑上看着它干活、直接接管。需要你审批或补充信息时，微信只提示「请到桌面端处理」，v1 不在微信里转发审批操作。`/bind` 可以把微信对话绑到桌面端已有的任务上。

**发附件**：图片、文件、视频可以直接发给机器人，桥接会下载并解密，通过 `--attachment` 交给 Qoder（图片能直接识别内容）。多个附件、图文混发都支持，单文件上限 20MB。附件缓存在 `inboxDir`（默认 `~/.local/state/qoder-wechat-bridge/inbox/`），7 天后启动时自动清理。语音依赖微信平台的转写：有转写就按文字处理，没有转写会直接提示重发，不会启动任务。

附件目录可以自己指定，也可以随时清理：

```bash
qoder-wechat run --inbox-dir ~/Pictures/qwb-inbox   # 换目录（也可写进配置 QWB_INBOX_DIR）
qoder-wechat status                                  # 查看目录占用
qoder-wechat clean                                   # 删除 7 天前的附件
qoder-wechat clean --days 1                          # 只保留最近 1 天
qoder-wechat clean --all                             # 全部删除
```

### 内置命令

不确定能发什么时，先发 `/help`：

| 命令 | 作用 |
|---|---|
| `/help` | 看全部命令 |
| `/status` | 看工作目录、模型、会话、待补发、隔离区与额度状态 |
| `/model` | 看有哪些模型、当前用哪个 |
| `/model 3` | 按序号切换模型（下一条任务生效） |
| `/model [my-provider] glm-5.3` | 按名称切换模型 |
| `/model default` | 恢复默认模型（Auto） |
| `/reset` | 清空当前对话上下文，重新开始 |
| `/sessions` | 列出当前工作目录的会话，标出活动会话 |
| `/switch <序号\|id\|名称>` | 切换到指定会话（只改指针，不动会话内容） |
| `/new [名称]` | 开一条干净新会话，可选起名（下条消息创建时命名） |
| `/rename <名称>` | 给当前会话改名（会消耗一次模型轮次） |
| `/delete <序号\|id\|名称>` | 删除会话，需再发 `/delete yes <序号>` 确认（不可恢复） |
| `/stop` | 强制停止当前正在执行的任务（`/cancel` 同义） |

其余任何内容都会当成任务交给 Qoder。

> 会话管理：`/switch`、`/new`、`/rename`、`/delete` 在有任务执行时会被拒绝，先发 `/stop`。`/sessions` 只读，随时可用。切换/新建只改桥接指针，旧会话仍可用 `/sessions` + `/switch` 找回。

> 只有扫码登录的那个微信号能指挥它，其他人发消息会被忽略。

---

## 关掉之后怎么再开

### 桌面模式：不用管

桥接跟着桌面端起落：打开 Qoder CN 桌面端，桥接自动恢复；退出桌面端，桥接自动停止。电脑重启后打开桌面端即可，登录状态是保存的。

### CLI 模式：每次手动起

目前没有做开机自启，所以每次重新使用前：

```bash
qoder-wechat run
```

**电脑重启、终端关闭、Ctrl+C 之后，都需要再执行一次。** 登录状态是保存的，不用重新扫码。

Windows 下同样用 `qoder-wechat run`，或双击仓库里的 `启动桥接.cmd`；停止用 `Ctrl+C` 或 `qoder-wechat stop`。Windows 上 `stop` 是直接结束进程（没有 POSIX 信号那套优雅关闭），正在跑的任务子进程可能残留——这条路径尚未在 Windows 真机验证。

登录过期（日志里出现 `-14`）时，重新扫码即可：

```bash
qoder-wechat login
```

### 想换一个微信号绑定

```bash
# 1. 先停掉旧服务：Ctrl+C，或另开终端执行
qoder-wechat stop

# 2. 用新号扫码
qoder-wechat login

# 3. 重新启动
qoder-wechat run
```

桌面模式下不用 `stop`/`run`：先 `qoder-wechat login` 用新号扫码，再重启 Qoder CN 桌面端，让插件用新 token 重新拉起桥接。

如果换号后日志里一直报 `getupdates 返回错误`，删掉本地状态再启动：

```bash
rm ~/.local/state/qoder-wechat-bridge/state.json
```

---

## 常见问题

**桌面模式装不上 / 连不上？**

- **上传 zip 后没弹出授权确认**：确认在 Qoder CN「扩展」页用「上传本地插件」选的是 `qoder-wechat-bridge-<版本>.zip`（不是解压后的目录），然后重新打开扩展页看。授权弹窗必须人工点接受。
- **`plugin status` 显示「SDK 凭据：未找到」**：授权还没点，或点成了别的插件的授权。在桌面端重新启用本插件并授权。
- **`plugin status` 显示 `SDK_CLIENT_UNAUTHORIZED`**：授权被撤销或插件被禁用，重新启用并授权。
- **`DESKTOP_OFFLINE` / `SDK_ENDPOINT_STALE`**：桌面端没运行或在重启，桥接会自动重连，稍后重试即可。
- **启用插件后日志报实例锁冲突**：旧的 CLI 常驻还在跑，先 `launchctl bootout gui/$(id -u)/com.jcyao.qoder-wechat-bridge` 再启用插件。

**发了消息没反应？**

```bash
pgrep -fl "qoder-wechat run|cli.js run"                         # 服务还在吗
tail -20 ~/.local/state/qoder-wechat-bridge/logs/bridge-$(date +%F).jsonl   # 最近日志
qoder-wechat status                                              # 登录状态
```

**启动时提示「已在运行：pid …」？** 已经有一个实例在跑了（多数是 launchd 托管的那个），这是保护不是故障——两个实例同时消费同一个微信号会重复回复、漏消息。按提示先停旧的（`qoder-wechat stop`，launchd 托管时用它打印的 `bootout` 命令）再起新的。细节见 `RUNBOOK.md` 的「实例互斥与重启重叠」。

**刚重启过，那条消息没回？** 停服时正在下载附件或还在队列里排着的消息会被丢弃，微信侧也不会再投第二次，这是为了避免两个实例同时写状态。让对方重发一次即可。

**回复"执行失败：Not logged in"？** Qoder CLI 没登录，在本机执行对应后端的登录命令：国际版 `qodercli login`，CN 版 `qoderclicn login`。

**报 `sdk_worker_removed`？** 你是在 Qoder 桌面版的终端里启动的，继承了它的环境变量。本工具会自动剥离；如果仍出现，换用系统「终端」App 启动。

**报 `SyntaxError: Invalid regular expression flags`？** Node 版本太低，`node -v` 确认 ≥ 20。

**任务跑了但微信没收到？** 官方通道有额度限制：一次入站大约只能回 10 条消息，`context_token` 约 24 小时过期。`ret=-2` 现在按“额度耗尽”处理：消息保留在 outbox，下一次入站优先补发，不会计入失败次数，也不会被隔离。补发队列默认上限 200 条 / 24 小时，超限时丢弃最旧消息并写日志；连续多个窗口出现 `ret=-2` 时，`status` 会显示告警。

**qodercli 崩了会收到什么？** 只会收到一条 ≤300 字的短提示。能识别出语义的失败会直接说人话并给出下一步动作：

| 你会看到 | 含义 | 建议动作 |
|---|---|---|
| `模型额度已用尽：…` | qodercli 报 `error_code=110`（当日调用次数到上限） | 稍后重试，或发 `/model` 换个模型 |
| `回答被截断：…` | 模型输出达到上限，本轮没有完整结果 | 发 `/model` 换输出上限更大的模型，或把任务拆小 |
| `Qoder 凭据已失效：…` | Qoder CLI 登录态失效 | 在**本机**执行对应后端登录命令（国际版 `qodercli login` / CN `qoderclicn login`；微信侧没有入口） |
| `执行失败：…（退出码 N）` | 传输层失败或未收录的错误码 | 看本机日志与诊断文件 |

完整的 stdout / stderr 写到 `~/.local/state/qoder-wechat-bridge/logs/diagnostics/YYYY-MM-DD/`（单文件 ≤64KB，保留 7 天，含 `errorClass` / `errorCode` 两行便于排查），不会把源码或几百 KB 文本发到微信。

**同一类错误连着失败会刷屏吗？** 不会。上表前三类（模型额度 / 截断 / 凭据）在同一会话内 10 分钟窗口里只发一条完整提示，后续改发一条 ≤60 字的回执，例如 `（模型额度已用尽同 23:13 那条，本次为第 4 次，已略）`，让你知道消息没被无视、也不必再试。窗口时长可用 `QWB_ERROR_DEDUP_WINDOW_MS` 调整；服务重启后窗口重置（最坏是多发一条完整提示）。

第四类（传输层失败与未收录错误码）**不去重**，每次都发完整提示——因为它们的提示各带不同的失败种类与退出码，合并成"未归类"回执会丢掉关键信息。**错误提示不进补发队列**：发送失败只写日志，不会把 outbox 塞满。

**结果太长会怎样？** 仍按每条 2000 字切分，最多发 9 条；剩下的进补发队列（默认 200 条 / 24 小时）。如果某条消息连续 3 次永久失败，会移入隔离区，后面的正常消息继续送达；隔离区默认保留 7 天。

**能拉进群吗？** 不能。官方个人微信通道只开放单聊。

**会被封号吗？** 有风险。个人微信号被机器人接管不属于常规用法，建议先用小号验证，不要高频扫码或高频发送。

---

## 命令速查

```bash
qoder-wechat login                 # 扫码登录 / 换号
qoder-wechat run                   # 启动服务（前台，CLI 模式）
qoder-wechat run --cwd ~/project   # 指定工作目录
qoder-wechat stop                  # 停止服务（取消进行中的任务；launchd 托管时打印命令并返回 2）
qoder-wechat notify "内容"          # 主动推一条提醒（窗口不可用时自动排队）
qoder-wechat send-file shot.png    # 发图片/文件/视频（可选 --text "文案"）
qoder-wechat send-voice "构建完成了"  # [实验性] 本机 TTS 语音（客户端可能不显示）
qoder-wechat status                # 查看配置与会话
qoder-wechat plugin status         # 桌面插件：安装 / 凭据 / SDK 连接状态
qoder-wechat plugin install        # 桌面插件：定位 zip 并打印上传/授权步骤
qoder-wechat plugin uninstall      # 桌面插件：从注册表卸载
qoder-wechat help                  # 帮助
```

> 桌面模式的日常起停由 Qoder CN 托管，不需要 `run` / `stop`。

### 发送语音（实验性，暂不可用）

```bash
qoder-wechat send-voice "构建完成，有三个测试失败，需要你确认"
```

链路本身能跑通（`say → afconvert → silk-wasm → CDN`，服务端也返回 `messageId`），但实测把 `encode_type`、`sample_rate`、`bits_per_sample` 都对齐平台入站语音后，**微信客户端仍不渲染这条语音**。判断是这条官方机器人通道目前只支持入站语音、不支持出站语音。命令保留用于以后复测，不建议在实际流程中使用；需要发音频时请用 `send-file` 发音频文件。

### 发送图片 / 文件

```bash
qoder-wechat send-file ~/Desktop/report.pdf --text "报告生成好了"
qoder-wechat send-file ~/Desktop/chart.png
```

图片（png/jpg/gif/webp）会直接显示在聊天里，其它文件作为附件发送，mp4/mov 作为视频。单文件上限 10MB；文案和媒体会各占一条下行额度。需要最近一次入站留下的窗口，没有窗口时会直接报错——先给机器人发一句话再发文件。

### 主动提醒（notify）

任务执行到一半需要你做决定、或者有事情要通知你时，可以主动推一条消息：

```bash
qoder-wechat notify "构建完成，有 3 个测试失败，需要你确认是否继续"
```

它走的是同一条微信通道，所以受同样的窗口限制：

- 你最近给机器人发过消息（约 24 小时内）→ 直接推送；
- 没有可用窗口或额度用完 → 自动写入本地队列，**等你下次给机器人发消息时补发**；
- 只允许发给授权账号，其他人推不了。

> 如果任务是你从微信里派出去的，推送最可靠；如果任务是从 Qoder 桌面/CLI 发起的，而你一整天没给机器人发过消息，提醒可能要等你下次开口才能送达。需要"随时必达"的告警，建议用钉钉/企业微信 webhook。

---

## 进阶：配置与编程调用

配置文件在 `~/.config/qoder-wechat-bridge/config.json`（权限 600），运行状态在 `~/.local/state/qoder-wechat-bridge/`。

优先级：**命令行参数 > 环境变量 > 配置文件 > 默认值**。

> **v0.7 配置分组**：Qoder 相关配置已按端分组为 `cli.*`（CLI 后端）与 `desktop.*`（桌面后端），共享项保持在顶层，并新增 `backend`（`auto|cli|desktop`）。**旧扁平键与旧 `QWB_*` 环境变量全部继续可用**：首次加载会自动迁移到 `cli.*`（迁移前备份 `config.pre-v0.7.<ts>.json`），旧环境下新名优先。升级后 CLI 行为不变，`desktop.*` 不继承任何 CLI 端默认值。
>
> - 新环境变量：`QWB_CLI_BIN` / `QWB_CLI_MODEL` / `QWB_CLI_PERMISSION_MODE` / `QWB_CLI_CWD` / `QWB_CLI_MEMORY` / `QWB_CLI_PERSONA_FILE` / `QWB_CLI_TIMEOUT_MS` / `QWB_CLI_PREFLIGHT_TIMEOUT_MS`；`QWB_DESKTOP_PROFILE` / `QWB_DESKTOP_MODEL` / `QWB_DESKTOP_PERMISSION_MODE` / `QWB_DESKTOP_TIMEOUT_MS` / `QWB_DESKTOP_SESSION_TITLE` / `QWB_DESKTOP_CREDENTIAL_FILE`；`QWB_BACKEND`
> - 下表中 `cwd`/`permissionMode`/`qoderBin`/`qoderModel`/`memoryEnabled`/`personaFile`/`qoderTimeoutMs`/`preflightVersionTimeoutMs` 在文件中的新位置为 `cli.*`，旧扁平键仍可读取

| 字段 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `backend` | `QWB_BACKEND` | `auto` | `auto` 按凭据 env 探测：存在 `QODER_SDK_CREDENTIAL_FILE` 用桌面后端，否则 CLI 后端 |
| `cli.cwd`（旧 `cwd`） | `QWB_CLI_CWD`（旧 `QWB_CWD`） | 空（全局） | CLI 后端工作目录；留空表示不限定（桌面模式无此能力） |
| `cli.permissionMode`（旧） | `QWB_CLI_PERMISSION_MODE`（旧 `QWB_PERMISSION_MODE`） | `dont_ask` | `default` / `accept_edits` / `dont_ask` / `bypass_permissions` / `auto`；`dont_ask` 语义是「需要确认的动作直接拒绝」，完全访问请用 `bypass_permissions` |
| `cli.bin`（旧 `qoderBin`） | `QWB_CLI_BIN`（旧 `QWB_QODER_BIN`） | `qodercli` | CLI 命令名或路径；国际版 `qodercli`，CN 版 `qoderclicn`（或 dispatcher `qodercn`），详见「切换 Qoder CN」 |
| `cli.model`（旧 `qoderModel`） | `QWB_CLI_MODEL`（旧 `QWB_MODEL`） | 空 | CLI 默认模型 |
| `cli.memory`（旧 `memoryEnabled`） | `QWB_CLI_MEMORY`（旧 `QWB_MEMORY`） | `true` | 是否加载 Qoder 长期记忆（仅 CLI 后端） |
| `cli.personaFile`（旧） | `QWB_CLI_PERSONA_FILE`（旧 `QWB_PERSONA_FILE`） | `~/.config/qoder-wechat-bridge/persona.md` | 人设文件；仅 CLI 后端注入 |
| `desktop.profile` | `QWB_DESKTOP_PROFILE` | `auto` | 桌面发行版：`auto` / `qoder-cn`（国际版桌面预留，暂不支持） |
| `desktop.permissionMode` | `QWB_DESKTOP_PERMISSION_MODE` | `bypassPermissions` | 桌面会话权限，**默认完全访问**；可收紧为 `auto` / `accept_edits` / `default` |
| `desktop.model` | `QWB_DESKTOP_MODEL` | 空 | 桌面默认模型；`/model` 的微信侧选择优先，按消息生效 |
| `desktop.timeoutMs` | `QWB_DESKTOP_TIMEOUT_MS` | `600000` | 桌面任务提交+观测总超时 |
| `desktop.sessionTitle` | `QWB_DESKTOP_SESSION_TITLE` | `微信 (qwb)` | 新建桌面会话的命名 |
| `desktop.credentialFile` | `QWB_DESKTOP_CREDENTIAL_FILE` | 空 | 覆盖凭据路径（调试/`plugin status` 用）；正常由桌面端注入 |
| `inboxDir` | `QWB_INBOX_DIR` | `~/.local/state/qoder-wechat-bridge/inbox` | 入站附件目录，可指向磁盘更宽裕的位置 |
| `ownerUserId` | `QWB_OWNER_ID` | 登录时写入 | 唯一授权发送者 |
| `allowFrom` | `QWB_ALLOW_FROM` | `[]` | 额外白名单，逗号分隔 |
| `allowFirstSender` | `QWB_ALLOW_FIRST_SENDER` | `false` | 未设置授权人时是否信任首个发送者 |
| `cli.timeoutMs`（旧 `qoderTimeoutMs`） | `QWB_CLI_TIMEOUT_MS`（旧 `QWB_TIMEOUT_MS`） | `600000` | CLI 单任务超时 |
| `maxReplyChars` | `QWB_MAX_REPLY_CHARS` | `2000` | 单条消息最大字符数 |
| `maxRepliesPerTurn` | `QWB_MAX_REPLIES` | `9` | 单轮最多下行条数 |
| `outboxMaxItems` | `QWB_OUTBOX_MAX` | `200` | outbox 最大条数，超限丢最旧 |
| `outboxTtlMs` | `QWB_OUTBOX_TTL_MS` | `86400000` | outbox 消息保留时长（24 小时） |
| `poisonMaxAttempts` | `QWB_POISON_ATTEMPTS` | `3` | 永久失败达到该次数后隔离 |
| `transientMaxAttempts` | `QWB_TRANSIENT_ATTEMPTS` | `10` | 瞬时失败达到该次数后隔离 |
| `quarantineMaxItems` | `QWB_QUARANTINE_MAX` | `500` | 隔离区最大条数 |
| `quarantineTtlMs` | `QWB_QUARANTINE_TTL_MS` | `604800000` | 隔离区保留时长（7 天） |
| `userErrorMaxChars` | `QWB_USER_ERROR_CHARS` | `300` | 单条错误提示最大字符数 |
| `errorDedupWindowMs` | `QWB_ERROR_DEDUP_WINDOW_MS` | `600000` | 同类错误提示的去重窗口（10 分钟）；窗口内只发一条完整提示，其余发短回执 |
| `diagnosticMaxBytes` | `QWB_DIAG_MAX_BYTES` | `65536` | 单次失败诊断文件上限 |
| `diagnosticRetentionDays` | `QWB_DIAG_RETENTION_DAYS` | `7` | 诊断文件保留天数 |
| `cli.preflightTimeoutMs`（旧） | `QWB_CLI_PREFLIGHT_TIMEOUT_MS`（旧 `QWB_PREFLIGHT_VERSION_TIMEOUT_MS`） | `5000` | CLI `--version` 预检超时 |

模型切换细节：内置模型直接写名字（如 `GLM-5.3`）；自定义 provider 的模型必须写成 `<providerId>/<model>`，否则 Qoder 会静默回落到 `auto`。`/model` 命令已处理这层映射。

**记忆**：开启 `memoryEnabled` 后，headless 会话会读取 Qoder 的长期记忆（国际版 `~/.qoder/memory/MEMORY.md`、CN 版 `~/.qoder-cn/memory/MEMORY.md`，及当前工作目录对应的项目记忆），你在桌面端积累的偏好、项目背景会带进微信任务里。实现上只是给 CLI 补回记忆开关——桥接为了避免 `sdk_worker_removed` 会剥离所有 `QODER_*` 与 `QODERCN_*`，唯独按后端补回对应开关（国际版 `QODER_MEMORY_HEADLESS=1`，CN 版 `QODERCN_MEMORY_HEADLESS=1`）。关闭用 `QWB_MEMORY=0`。

**切换 Qoder CN**：桥接同时支持国际版 `qodercli` 与 CN 版 `qoderclicn`，切换只改 `qoderBin` 一个配置项：

1. 安装 CN CLI：`npm install -g @qodercn-ai/qoderclicn`（注意是 `@qodercn-ai`  scope；npm 上的 `@qoder-ai/qoderclicn@0.0.1` 疑似抢注包，勿装）。
2. 登录 CN CLI：`qoderclicn login`（CN 凭据独立于国际版，桌面端迁移不等于 CLI 已登录）。
3. 改配置：`config.json` 里 `qoderBin` 设为 `qoderclicn`，或环境变量 `QWB_QODER_BIN=qoderclicn`，或启动旗标 `--qoder-bin qoderclicn`。重启桥接生效，`/status` 的「后端」行可确认。

切换后桥接自动用对 CN 的记忆开关（`QODERCN_MEMORY_HEADLESS`）与自定义模型目录（`~/.qoder-cn/settings.json`）。若要迁移配置目录，覆盖变量也按后端区分：CN 设 `QODERCN_CONFIG_DIR`、国际版设 `QODER_CONFIG_DIR`（设错后端的变量会被忽略）；桥接会把解析后的目录同步给 CLI 子进程，保证 `/model` 列表与 CLI 实际可用模型一致。每个用户切换后的第一条消息会直接开新会话（旧国际版会话 id 在 CN 存储里不存在），不浪费一次失败往返；切回 `qodercli` 一切如旧，旧会话仍在 CLI 侧，可经 `/sessions` 找回。

> bin 名须为 `qodercli` / `qoderclicn` / `qodercn` 之一，或指向它们的绝对路径（如 `/usr/local/bin/qoderclicn`）。其它名字（自定义 wrapper、改名软链）会回落国际版画像，CN 记忆开关会设错——此时请改用上述标准名或绝对路径。

launchd 常驻可在 plist 的 `EnvironmentVariables` 里加 `QWB_QODER_BIN` 切换后端。**建议用绝对路径**：launchd 默认 PATH 通常不含 `/usr/local/bin`，按名调用可能 ENOENT（用 `which qoderclicn` 查你的实际路径）；若坚持按名，需同时在 plist 里设置含该目录的 `PATH`。示例：

```xml
<key>EnvironmentVariables</key>
<dict>
  <key>QWB_QODER_BIN</key>
  <string>/usr/local/bin/qoderclicn</string>
</dict>
```

**人设（persona）**：把人设写进 `~/.config/qoder-wechat-bridge/persona.md`，每条任务会读取它并作为 `--append-system-prompt` 追加到 Qoder 默认提示后——工具、skill、记忆的说明都保留，只增加你的风格约束。改完保存，下一条微信消息就生效，不用重启。文件上限 8KB。

```markdown
你是「阿程」，一个通过微信远程协助的工程助手。
- 回答简洁，先给结论，再给必要细节
- 不确定就直说不确定，不要编造
- 涉及删除、覆盖、推送等操作，先确认再执行
```

配置里也能改路径：`personaFile` 或 `QWB_PERSONA_FILE`。文件不存在时等于没设人设，不影响任何行为。

作为库调用：

```ts
import { runService, runQoder } from '@jcyao/qoder-wechat-bridge';

const handle = await runService({ cwd: '/path/to/project', permissionMode: 'dont_ask' });
// ...
handle.stop();

const result = await runQoder({
  prompt: '列出最近修改的三个文件',
  cwd: '/path/to/project',
  timeoutMs: 300_000,
  bin: 'qodercli',
  permissionMode: 'dont_ask',
});
console.log(result.ok, result.text);
```

---

## 进阶：桌面模式的行为与边界

安装流程见上文「安装方式 A：桌面模式」。这里只列装好之后需要知道的行为差异。

行为与边界：

- 首条消息自动在桌面端创建「微信 (qwb)」任务（可经 `desktop.sessionTitle` 改名），后续消息续聊同一任务；`/new` 开始新任务。
- `/bind` 列出桌面端最近任务并绑定（远程接管已有任务）；`/unbind` 解除绑定。
- 回复在每轮结束时回传一次（不做逐字流式）；审批/追问只在微信提示「请到桌面端处理」（v1 不转发交互）。
- `/model` 的微信侧选择按消息生效，桌面端 UI 的模型显示不会同步；桥接会把内置模型名与自定义 provider id 转成桌面端 `modelKey`（自定义模型如 `magpie/auto/deepseek-flash` 会转为 `byok:magpie/auto%2Fdeepseek-flash`）。
- 工作目录、长期记忆、人设文件仅 CLI 后端生效；桌面任务的工作区由桌面端自动创建（或在 `/bind` 的任务里）。
- 附件走桌面 SDK 的 staging 通道：图片 ≤10MB，其他文件走分片上传（上限 100MB）。
- 桌面端未运行/未授权时按失败提示处理，并提示重新发送（v1 不自动重放入站任务）。

命令兼容性（桌面模式 vs CLI 模式）：

| 命令 | CLI 模式 | 桌面模式 | 说明 |
|---|---|---|---|
| `/sessions` | 列 CLI 会话 | 列桌面任务 | 数据源不同 |
| `/switch <序号>` | 切换 CLI 会话 | **等价 `/bind`**：绑定并切换桌面任务 | 桌面模式已对齐 |
| `/bind` `/unbind` | 不可用（提示仅桌面） | 绑定/解绑桌面任务 | `/switch` 同义 |
| `/new` | 新建 CLI 会话 | 新建桌面会话（清绑定） | — |
| `/rename` `/delete` | 可用 | **不支持**（请在桌面端任务列表操作） | CLI 会话文件操作无桌面等价入口 |
| `/model` | 启动参数级生效 | 按消息携带 `model`，桌面 UI 显示不同步 | — |
| `/stop` | 杀 CLI 进程 | SDK `interrupt` | — |
| 工作目录/记忆/人设 | 生效 | **不生效** | 桌面任务工作区由桌面端管理，用 `/bind` 承接项目任务 |

安全提示：`desktop.permissionMode` 默认 `bypassPermissions`（完全访问）。**持有该微信机器人对话即等于拥有整机操作权限**；请保持 `ownerUserId` 单人授权。需要收紧时设 `QWB_DESKTOP_PERMISSION_MODE=auto`（AI 分类器拦截风险动作）或 `accept_edits`。

> 官方自带的微信通道（wechat-channel 插件）与本桥接相互独立、可共存也可二选一；本桥接使用自有插件与自有 iLink 机器人身份。

## 安全提示

- **授权**：默认只响应扫码登录的那个微信号，其他人发的消息会被忽略。
- **权限**：`bypass_permissions` 会让微信里的指令直接读写文件、执行命令，等于把电脑执行权交出去。CLI 模式默认 `dont_ask`（需要确认的动作直接拒绝），更安全；桌面模式默认 `bypassPermissions`（完全访问），请务必保持 `ownerUserId` 单人授权。
- **Token**：配置文件里存着微信令牌，权限 600，不要提交到仓库或发到聊天里。
- **合规**：请遵守微信软件许可协议与相关法律法规。

---

## 已知限制

- 仅单聊；官方通道 `groupPolicy: "disabled"`，不支持群聊。
- 一次入站大约只有 **10 条下行额度**，`context_token` 约 **24 小时**时效（社区实测，官方未公布数值）。
- `ret=0` 只代表接口受理，不保证送达；风控可能静默过滤。
- 出站分片仍按 **2000 字符**，本期没有引入 UTF-8 字节上限；超长中文仍可能受通道实际限制影响。
- outbox 默认 **200 条 / 24 小时**；隔离区默认 **500 条 / 7 天**。超限或过期会丢最旧消息并写日志。
- qodercli 失败的完整诊断只在本机 `logs/diagnostics/`，不会发到微信；单文件 ≤64KB，保留 7 天。
- 错误提示与去重回执**不进补发队列**：发送失败只写日志。去重窗口存在内存里，服务重启即重置（最坏是多发一条完整提示）。
- 语义归类只认三个已实测的 `error_code`（`110` / `max_output_tokens` / `authentication_failed`）；其它错误码仍落到"退出码 N"这类通用提示，同时写日志等待补充规则。
- `stop` 在 launchd 托管下返回 **2**，表示服务仍在运行，需要手动执行它打印的 `launchctl bootout`。
- Windows 可用：收发、附件、通知等与 macOS 一致；登录二维码需手动打开 `~/.local/state/qoder-wechat-bridge/wechat-qr.png`。
- 出站语音为实验性：协议字段已对齐，但微信客户端不渲染；发音频请用 `send-file`。
- CLI 模式下任务在 CLI 侧执行，Qoder 桌面版历史里看不到；桌面模式相反，任务只在桌面端可见。
- CLI 模式不内置开机自启，需要常驻请自行配置 launchd / systemd；桌面模式由桌面端托管启停。

## 发布（维护者）

```sh
# 1) 升版本（示例 0.7.1）并更新 CHANGELOG/文档
npm version 0.7.1 --no-git-tag-version
# 2) 本地构建与全量校验（npm run build 已包含插件目录与 zip 产出）
npm ci && npm run typecheck && npx vitest run --coverage && npm run build
# 3) 提交并打 tag（推送 tag 会触发 .github/workflows/release.yml）
git add -A && git commit -m "chore(release): 0.7.1 refs #TBD"
git tag v0.7.1 && git push origin main --tags
# 4) npm 发布（需本人登录；工作流也可在配置 NPM_TOKEN 后自动发布）
npm publish --access public
```

GitHub Release 会自动附上 `qoder-wechat-bridge-<版本>.zip`（桌面扩展页上传用）。
手动补挂资产：`gh release upload v0.7.1 dist-plugin/qoder-wechat-bridge-0.7.1.zip`。

npm 包内容：`dist/`（CLI 本体）+ `dist-plugin/qoder-wechat-bridge-<版本>.zip`（桌面插件包）——**npm 安装不会自动完成桌面安装**（插件授权必须人工点确认）；安装后运行 `qoder-wechat plugin install` 会打印包内 zip 路径与上传步骤。安装分两种：桌面模式在 Qoder CN 扩展页上传 zip；CLI 模式 `npm i -g @jcyao/qoder-wechat-bridge@<版本>`。

## Roadmap

- `0.2`–`0.4`（已完成）：出站故障隔离与补发队列、失败语义归类与去重、实例互斥与优雅停服。
- `0.5`（已完成）：微信会话管理命令（`/sessions`、`/switch`、`/new`、`/rename`、`/delete`）与命令注册表插件化。
- `0.6`（已完成）：`qodercli` / `qoderclicn` 双后端可配置切换。
- `0.7`（当前版本）：桌面模式（Qoder CN 插件）与 `cli.*` / `desktop.*` 配置分组。
- 后续：审批交互转发、逐字流式输出。

## License

MIT
