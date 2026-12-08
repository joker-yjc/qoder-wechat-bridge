# 代码审查报告（第 3 轮复审 · 最终轮）

## 结论摘要

- 结论：**修复后可合并**。产品代码无 Block；剩 2 条需发布前确认：CI 的 `NPM_TOKEN` 条件写法回退、W9 依赖未核实的历史消息字段。
- 置信度：中高。本轮增量逐行阅读、逐条核对新增用例；shell/CI/npx 未实跑（门禁由派发方执行）。
- 变更规模：相对第 2 轮新增约 +70 行；集中在 transport/errors/install/sdk/plugin bin/release.yml/requirements/design/README 与 4 条新用例。
- 一句话：W9/W10/W13/W14/W4/I3/W5/design 状态均已按清单落地且多数用例能在旧实现上失败；但 CI 为“收窄 token”把第 2 轮修好的 `if` 写法改回去了，W9 的完成判定引入了未经真机核实的字段假设。

## 门禁实测

| # | 命令 | 真实结果 | 备注 |
| --- | --- | --- | --- |
| 1 | `npm run typecheck` | exit 0 | 派发方输出，本轮未复跑 |
| 2 | `npx vitest run --coverage` | 699 用例全过；All files Lines 97.6（≥95） | 较第 2 轮 +4，与新增用例数一致；仅汇总行，未给 per-file |
| 3 | 本地探针（npx/脚本/CI 表达式） | **未执行** | 按派发方要求不跑门禁；shell 亦不允许 `node`/`npm` |

说明：699 的增量对应 W9 截断、W10 续接、W13 默认模型、W4 回退 4 条新用例；覆盖率能证明行覆盖，但不能证明「断言能在旧实现上失败」「真实 SDK 字段与 mock 一致」「workflow 表达式合法」。

## 处置核对表

| 旧编号 | 处置 | 证据 |
| --- | --- | --- |
| W9 | **已修（契约待核）** | transport.ts:235-259 增加 `requireCompleted`，:631 提前兜底传入；edge test:248-276 首次返回 `running/半截`、第二次 `completed/完整答案`，旧实现会返回「半截」而失败。 |
| W10 | **已修（测试有缺口）** | transport.ts:531-542 仅 `CHAT_SESSION_MODEL_UNAVAILABLE`/`APPLICATION_INVALID_REQUEST` 判模型，且先于 `session resume failed`；edge test:209-239。旧实现的「无 session + APPLICATION_INTERNAL + model → MODEL_REJECTED」场景**无负向用例**。 |
| W11/W12 | **部分修** | plugin/bin/qwb:6-18、qwb.cmd:2-17 已做版本比对 + `npx -p pkg@VER qoder-wechat`；README:109 已同步，但 **README:163 仍是 `npx @jcyao/qoder-wechat-bridge <命令>`**。 |
| W13 | **已修** | transport.ts:491-492 计算 `effectiveModel = input.model || config.desktop.model`，:518 透传；edge test:241-246（旧实现 model 为空，会失败）。 |
| W14 | **部分修** | errors.ts:44-45 改为「重新发送该条消息」；requirements 2.7:49、8.3:121 同步「不自动重放」；desktop-errors:55 断言「重新发送」。但 **design §7:515 仍写「消息保留队列」、README:533 仍写「保留队列，恢复后可重试」**。 |
| W4 残余 | **已修** | install.ts:101-121 先 `config.cli.bin` 再回退 `qoderclicn`；plugin-cli.test:79-91 旧实现只调用一次会失败。 |
| I3 | **已修** | sdk.ts:441-450：descriptor 解析失败与 `ok:false` 均 `destroy()`；仍无断言证明 socket 已关闭。 |
| CI | **部分修 + 回退** | release.yml:28 已加 `--coverage`；:43 却回退为 `if: ${{ secrets.NPM_TOKEN != '' }}`（第 2 轮已修为 job 级 env + `env.NPM_TOKEN`）。 |
| W5 文档 | **已修** | design:396 改为「生命周期仅从 env，CLI/status 允许发现后校验」，与 requirements 1.2:31 一致。 |
| design 状态 | **已修** | design:12 改为「定稿（代码评审 2 轮通过）」；现已第 3 轮，措辞略旧。 |

## 分级问题

### Block

- 产品代码未发现残留 Block。

### Warn

15. **[.github/workflows/release.yml:43] `NPM_TOKEN` 条件回退成 `if: ${{ secrets.NPM_TOKEN != '' }}`，这是第 2 轮已修过的非法写法。** GitHub 的 `secrets` 上下文不在 `jobs.<id>.steps[*].if` 的可用上下文里（官方要求 job 级 env 后再用 `env.X` 判断）。后果：工作流可能在校验期报 `Unrecognized named-value: 'secrets'`，或发布步骤恒不执行；为“收窄 token”而把整个 release 弄坏不划算。静态推断待核：`actionlint` 或推送测试 tag 观察。归属：本次引入（回退）。建议把条件改为 job 级 env（第 2 轮写法），或拆独立 publish job 用 `environment` 授权。
16. **[transport.ts:246-248] W9 的完成判定依赖未核实字段 `attributes.status === 'completed'`。** design/requirements 未记录 `readHistory` 消息结构，唯一事实来源是 mock（edge test:264）。若真实桌面返回的是 `status`/`metadata.status`/`completedAt` 等不同形状，提前兜底永远不命中，快速完成的任务会重新落到 10 分钟超时（W1 原缺陷回归）。归属：本次引入的假设。建议用真机 `readHistory` 抓包或 app.asar 契约 chunk 核实，并补一条「缺 attributes 时不应提前终止」的用例。

### Info

6. **[edge test:209-239] W10 缺少能失败于旧实现的负向用例。** 现有「续接内部错误」用例在旧代码下也会通过（旧代码本就是 sessionId 优先包装）；应补「无 sessionId + model + APPLICATION_INTERNAL → 仍是 APPLICATION_INTERNAL/通用文案」，否则该修复没有回归保护。
7. **[README:163] npx 旧写法仍在**：双 bin（`qoder-wechat`/`qwb`）下 `npx @jcyao/qoder-wechat-bridge` 可能无法确定可执行文件；README:109 与插件启动器已用 `-p ... qoder-wechat`，此处漏改。
8. **[design.md:515 / README.md:533] W14 残余矛盾**：仍称「消息保留队列/恢复后可重试」，与 requirements 2.7/8.3 和代码「提示重发、不自动重放」不一致。
9. **[plugin/bin/qwb:7] 版本读取依赖 PATH 上的 `node`**；宿主 shell 无 node 时 `VER` 为空，降级为未锁定 `npx`（拉 latest），与「同版本」目标不符；该脚本无任何自动化测试。
10. **[design.md:12] 状态写「2 轮通过」**，本轮已是第 3 轮复审，建议改为「3 轮」或去掉轮次。

## 待确认 / 未验证

- `if: secrets` 是否触发工作流校验失败：需 `actionlint` 或推送测试 tag 验证；若确认，按发布阻断处理。
- `attributes.status` 是否真实字段：需真机 `readHistory` 输出或 app.asar 契约核实；未核实前 W9 的提前兜底只能算 mock 级正确。
- `plugin/bin/qwb(.cmd)` 的版本比对与 npx 锁定未实跑：需在「全局 0.6 + 插件 0.7」「无全局」两种干净环境验证。
- W10 负向用例未补；覆盖率 97.6 不能替代该行为断言。
- 覆盖率仅汇总行，未给 per-file；无法确认新增文件单独达标。
- GitHub Actions 未实跑；release.yml 的 npm 发布路径未验证。

## 存量观察

- `transport.ts` 的 `appDataDirCandidates`/`endpointRelPaths` 仍未使用（设计预留）。
- 桌面 `/model` 仍用 `config.cli.bin` 拉列表（CN 桌面无 qodercli 时只剩 Auto），未列入本轮。
- README:583 的维护者发布命令仍是 `npx vitest run`，未同步 CI 的 `--coverage`。
- `.specs` tasks 全 `[x]`，7.1/10.2 仍无仓库内验证产物；design 开放问题 2/3 仍是 🟠。
- `models.ts` 模块级缓存不按配置目录隔离（旧行为）。