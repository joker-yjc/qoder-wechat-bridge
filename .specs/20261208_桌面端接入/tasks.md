# 实现计划

> 执行约束（来自 jojo-specs workflow）：
>
> - 一次只实现一个任务；子任务存在时优先做子任务
> - 完成后立即更新本文档对应任务状态再停止，等待评审
> - 仅在用户明确要求时运行测试
> - 任务编号即为推荐执行顺序，按依赖关系自上而下递进
>
> **测试覆盖率约束：**
>
> - 本 feature 新增或被任务触达的 `src/` 目录中的 **.js**、**.ts** 源文件，单元测试 **Lines 覆盖率必须 ≥ 95%**
> - Statements / Functions / Branches 作为辅助指标，以项目既有测试约定为准；未达辅助指标时需在风险点中说明原因与影响
> - **单测编写遵循项目既有测试约定**：若项目或用户指定了单测 skill（如 `unit-test`），则按其命名规范、Mock 复用规则与交付格式编写；本 workflow 不重复定义用例规范
> - 本项目为 Node CLI（非前端 / 非 NestJS / 非 Java 栈），覆盖范围取 `src/` 下全部被本 feature 触达的 `.ts` 文件
> - 验证口径：在 PR 说明里附上覆盖率验证命令与输出；Lines 未达 95% 须在对应单测任务里补齐用例后再关闭
>
> **提交约束：**
>
> - 每完成一个子任务（对应一个 `[x]` 的子任务条目）后，不自动执行 git commit；如需提交，必须由用户后续明确触发，并按 jojo-specs skill 的 references/phase-5-commit.md 执行
> - Commit 流程严格遵守 workflow 的所有步骤：收集改动 → 识别 type / scope → 生成 `type(scope): summary refs #issue-id` → 执行 `git commit`
> - `scope` 优先取本任务主要改动目录的模块名；如跨多个模块，取变动最大者
> - `issue-id` 从当前分支名末段提取；若分支名不符合 `feature/<user>/<issue-id>` 约定，commit message 中标注为 `refs #TBD` 并在对话中提示用户（当前分支 `main`，提交时按 `refs #TBD` 处理并提示）
> - 本规则**从第一个待执行任务起生效**
>
> **任务详情拆分约定：**
>
> - 本文档只保留任务状态、进度与索引；每个子任务的完整内容（目标 / 实现要点 / 引用 / 验证命令 / 验收 / 将写入）下钻到 `task-list/` 目录对应文件
> - 勾选 `[x]` / `[ ]` 状态仅在本文档维护；`task-list/` 文件内不再重复状态字段

---

## 概览

- 共 **10 个任务组 / 29 个子任务**。
- 顺序策略：先做**配置基座**（T1）与**适配器层**（T2），它们决定全仓类型与入口形态；随后实现**桌面 SDK 客户端**（T3）与 **Profile**（T4）；在 transport 全量开发前，先用**插件包骨架 + 插件 CLI**（T5/T6）完成 **M0 真机冒烟**（T7，验证三方插件授权与凭据注入这一最高风险假设）；确认可行后再实现 **桌面 transport**（T8）、**命令层适配**（T9）；最后做**集成/回归与覆盖率收口**（T10）。
- 关键拆分原则：
  - T1 与 T2 是横切基础，必须先于 T5/T6/T8/T9；
  - T3/T4 是桌面前提，可独立于 T1/T2 开发，但按线性顺序排在 T2 之后以减少并行协调；
  - T7 是**真机验证任务**（需用户在桌面点授权），无代码写入；若失败，按设计 §10 降级方案调整后再继续；
  - CLI 后端行为在本 feature 全程保持不变，回归用例作为守门。

## 执行顺序总览

任务采用**严格线性顺序**，编号即执行顺序。下表列出全部 29 个子任务与关键依赖、预期产出（点击"任务"列链接查看完整任务内容）：

| 顺序 | 任务 | 摘要 | 硬前置 | 产出类型 |
| ---: | --- | --- | --- | --- |
| 1 | [**1.1**](./task-list/1.1-config-grouping-and-defaults.md) | Config 分组结构与默认值/深合并 | — | 类型 / 配置 / 全仓引用迁移 |
| 2 | [**1.2**](./task-list/1.2-legacy-migration-and-env-aliases.md) | 旧键/旧 env 迁移与兼容读取 | 1.1 | 配置迁移 / 备份 / 别名 |
| 3 | [**1.3**](./task-list/1.3-cli-flags-and-api-compat.md) | CLI 参数映射、旧覆盖兼容、DEFAULT_CONFIG getter | 1.1、1.2 | CLI / 编程接口兼容 |
| 4 | [**1.4**](./task-list/1.4-config-compat-tests.md) | 配置兼容四入口单测与金用例 | 1.1-1.3 | 单测 |
| 5 | [**2.1**](./task-list/2.1-adapter-types-and-registry.md) | AgentAdapter 类型与注册表 | 1.1 | 类型 / 注册表 |
| 6 | [**2.2**](./task-list/2.2-cli-adapter-and-service-integration.md) | qoder-cli 适配器 + service 接入 + 会话隔离 | 2.1 | 适配器 / service |
| 7 | [**2.3**](./task-list/2.3-adapter-tests.md) | 注册表/服务注入/隔离单测 | 2.1、2.2 | 单测 |
| 8 | [**3.1**](./task-list/3.1-frame-codec-and-credential.md) | SDK 帧编解码与凭据/endpoint 加载 | — | 协议客户端 |
| 9 | [**3.2**](./task-list/3.2-handshake.md) | hello/challenge/proof 握手状态机 | 3.1 | 协议客户端 |
| 10 | [**3.3**](./task-list/3.3-invoke-subscribe-reconnect.md) | 请求/订阅/ack/重连管理 | 3.1、3.2 | 协议客户端 |
| 11 | [**3.4**](./task-list/3.4-sdk-tests.md) | SDK 单测（golden 向量/mock socket） | 3.1-3.3 | 单测 |
| 12 | [**4.1**](./task-list/4.1-desktop-profiles.md) | DesktopProfile 定义与 qoder-cn 实现 | 3.1 | 配置 / 档案 |
| 13 | [**4.2**](./task-list/4.2-profile-tests.md) | Profile 选择与映射单测 | 4.1 | 单测 |
| 14 | [**5.1**](./task-list/5.1-plugin-package.md) | 插件包源码（manifests/sdk.json/im runtime） | 1.1、2.2 | 插件包 |
| 15 | [**5.2**](./task-list/5.2-build-plugin-script.md) | build:plugin 组装脚本与发布配置 | 5.1 | 构建脚本 |
| 16 | [**6.1**](./task-list/6.1-plugin-cli-commands.md) | qwb plugin install/status/uninstall | 3.2、5.1 | CLI 子命令 |
| 17 | [**6.2**](./task-list/6.2-plugin-cli-tests.md) | 插件 CLI 单测 | 6.1 | 单测 |
| 18 | [**7.1**](./task-list/7.1-m0-smoke.md) | M0 真机冒烟（授权/凭据/热加载） | 5.2、6.2 | 验证（无代码写入） |
| 19 | [**8.1**](./task-list/8.1-desktop-methods.md) | 桌面方法层（submit/presentation/interrupt/list） | 3.3、4.1 | 适配器 |
| 20 | [**8.2**](./task-list/8.2-reply-aggregation.md) | watchMessages/watchState 聚合与文本提取 | 8.1 | 适配器 |
| 21 | [**8.3**](./task-list/8.3-attachments-staging.md) | 附件 staging 与错误映射 | 8.1 | 适配器 |
| 22 | [**8.4**](./task-list/8.4-error-stop-timeout.md) | 超时/停止/错误映射/交互提示 | 8.1-8.3 | 适配器 |
| 23 | [**8.5**](./task-list/8.5-transport-tests.md) | transport mock server 单测 | 8.1-8.4 | 单测 |
| 24 | [**9.1**](./task-list/9.1-capabilities-status-help.md) | capabilities 注入与 /help /status | 2.3、8.5 | 命令层 |
| 25 | [**9.2**](./task-list/9.2-bind-unbind-sessions.md) | /bind /unbind /new /sessions | 9.1 | 命令层 |
| 26 | [**9.3**](./task-list/9.3-model-desktop.md) | /model 桌面语义与参数透传 | 9.1 | 命令层 |
| 27 | [**9.4**](./task-list/9.4-command-tests.md) | 命令层单测 | 9.1-9.3 | 单测 |
| 28 | [**10.1**](./task-list/10.1-service-integration-tests.md) | service 层集成测试（mock 全链路） | 9.4 | 集成测试 |
| 29 | [**10.2**](./task-list/10.2-regression-and-coverage.md) | 全量回归与覆盖率收口 | 10.1 | 验证 |

### 关键依赖链

```mermaid
graph LR
    T1[1. 配置基座] --> T2[2. 适配器层]
    T2 --> T5[5. 插件包/构建]
    T3[3. SDK 客户端] --> T4[4. Profile]
    T3 --> T6[6. 插件 CLI]
    T5 --> T6 --> T7[7. M0 真机冒烟]
    T3 --> T8[8. 桌面 transport]
    T4 --> T8
    T8 --> T9[9. 命令层]
    T9 --> T10[10. 集成与回归]
```

- `T1 → T2`：适配器与 service 依赖新 Config 结构；
- `T2 → T5`：插件 runtime 启动 `runService`（adapter 注入）；
- `T3 → T4/T6/T8`：Profile、插件 CLI 的握手探测、transport 均依赖 SDK 客户端；
- `T5 + T6 → T7`：M0 冒烟需要可安装的插件包与 status 握手命令；
- `T8 → T9`：命令层依赖桌面能力与错误映射；
- `T9 → T10`：集成测试覆盖命令与传输全链路。

### 并行化提示（仅供加速参考，默认仍单任务串行）

- **1.1 → 1.2 → 1.3** 修改同一批文件（`src/config.ts` 等），必须严格串行；
- **T3（SDK）与 T1/T2（配置/适配器）** 改动文件不重叠，若需要赶进度可并行开发，但合并时以 T1 的结构为准；
- **8.2 / 8.3** 都改 `transport.ts`，必须串行；**8.4** 依赖两者完成后的错误面；
- **9.1 → 9.2 / 9.3**：9.2 与 9.3 修改不同命令文件，可在 9.1 完成后合并为一次编辑，但 9.4 测试必须最后跑。

---

## 任务清单（状态 · 进度）

> 勾选 `[x]` 表示已完成，`[ ]` 表示未完成。点击任务编号进入 `task-list/` 中的完整任务说明。

## T1. 配置基座与兼容

- [x] **1.1** [Config 分组结构与默认值](./task-list/1.1-config-grouping-and-defaults.md)
- [x] **1.2** [旧键迁移与旧 env 兼容](./task-list/1.2-legacy-migration-and-env-aliases.md)
- [x] **1.3** [CLI 参数与编程接口兼容](./task-list/1.3-cli-flags-and-api-compat.md)
- [x] **1.4** [配置兼容四入口单测](./task-list/1.4-config-compat-tests.md)

## T2. 适配器层

- [x] **2.1** [AgentAdapter 类型与注册表](./task-list/2.1-adapter-types-and-registry.md)
- [x] **2.2** [qoder-cli 适配器与 service 接入](./task-list/2.2-cli-adapter-and-service-integration.md)
- [x] **2.3** [适配器与服务注入单测](./task-list/2.3-adapter-tests.md)

## T3. 桌面 SDK 客户端

- [x] **3.1** [帧编解码与凭据加载](./task-list/3.1-frame-codec-and-credential.md)
- [x] **3.2** [握手状态机](./task-list/3.2-handshake.md)
- [x] **3.3** [请求/订阅/重连](./task-list/3.3-invoke-subscribe-reconnect.md)
- [x] **3.4** [SDK 客户端单测](./task-list/3.4-sdk-tests.md)

## T4. Desktop Profile

- [x] **4.1** [DesktopProfile 定义与 qoder-cn 实现](./task-list/4.1-desktop-profiles.md)
- [x] **4.2** [Profile 单测](./task-list/4.2-profile-tests.md)

## T5. 插件包与构建

- [x] **5.1** [插件包源码](./task-list/5.1-plugin-package.md)
- [x] **5.2** [build:plugin 组装脚本](./task-list/5.2-build-plugin-script.md)

## T6. 插件 CLI

- [x] **6.1** [plugin install/status/uninstall](./task-list/6.1-plugin-cli-commands.md)
- [x] **6.2** [插件 CLI 单测](./task-list/6.2-plugin-cli-tests.md)

## T7. M0 真机冒烟

- [x] **7.1** [M0 授权/凭据/热加载冒烟](./task-list/7.1-m0-smoke.md)

## T8. 桌面 transport

- [x] **8.1** [桌面方法层](./task-list/8.1-desktop-methods.md)
- [x] **8.2** [回复聚合与文本提取](./task-list/8.2-reply-aggregation.md)
- [x] **8.3** [附件 staging](./task-list/8.3-attachments-staging.md)
- [x] **8.4** [超时/停止/错误映射](./task-list/8.4-error-stop-timeout.md)
- [x] **8.5** [transport 单测](./task-list/8.5-transport-tests.md)

## T9. 命令层适配

- [x] **9.1** [capabilities 与 /help /status](./task-list/9.1-capabilities-status-help.md)
- [x] **9.2** [/bind /unbind /new /sessions](./task-list/9.2-bind-unbind-sessions.md)
- [x] **9.3** [/model 桌面语义](./task-list/9.3-model-desktop.md)
- [x] **9.4** [命令层单测](./task-list/9.4-command-tests.md)

## T10. 集成与回归

- [x] **10.1** [service 层集成测试](./task-list/10.1-service-integration-tests.md)
- [x] **10.2** [全量回归与覆盖率收口](./task-list/10.2-regression-and-coverage.md)

---

这些任务内容是否已经合适？
