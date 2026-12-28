# Frontier Route

English [README.md](README.md)

Frontier Route 在本机 Orca 分派任务前选择执行工具、完整模型 ID 和思考档位。侧栏按无限额度、订阅折算价和按量 API 价格绘制帕累托前沿。协调器通过 [`$frontier-route` 技能](skills/frontier-route/SKILL.md)调用 CLI，每批最多试排 32 项任务，得到原生 `worker-start` 参数。

[安装技能与侧栏](#安装) · [从标准输入试排](#试排) · [了解周期余量调度](#周期余量调度会在什么时候换模型)

## 从侧栏查看前沿图和配置三档模型

侧栏首页为每个基准（`综合 / 代码 / 终端 / 推理`）绘制**一条固定的用户侧帕累托前沿**，确保模型位置在用户心中保持稳定认知。存在无限额度路线时，左侧划出独立的 `$0 无限` 区间，通过断轴与右侧对数美元轴相连。图右上角的二级菜单可切换两种静态价格口径，并在菜单内通过 `?` 悬停查看折算公式与实时系数：

- **套餐折算**（`effective`，默认）：`unlimited` 路线按 `$0` 计算；订阅池按「套餐周费 ÷ 周等效 API 容量 × 模型倍率」折算；按量 API 预算默认按 `100%`（或自定义折扣）计算。点位坐标稳定不变。
- **API 原价**（`api`）：直接展示官方评测的任务总 API 标价，便于对照原始帕累托图。

**严格有序的三档路由（`简单 ≤ 中等 ≤ 困难`）+ 图上点选落盘到项目**：
- 前沿自动抽出至多 3 个代表点，一对一映射到三档任务难度并在图上标出 **`简 / 中 / 难`** 徽章：
  - **简单（`easy`）→ 经济档**（优先 `$0` 无限与低折算成本）
  - **中等（`medium`，兼容 `routine`）→ 均衡档**（高性价比拐点）
  - **困难（`hard`）→ 高分档**（可用最高能力）
- 悬停图上任意点会在鼠标附近浮现 `模型名 · 思考强度`。
- 点选调整三档时，前端交互、worker 写入与路由器三重保证费用与得分均满足 **`简单 ≤ 中等 ≤ 困难`**（允许相邻档位合点，禁止任何倒挂，超出范围的点自动变暗且不可点选）。先选中 **简单 / 中等 / 困难** 卡片再点选图中合法圆点，配置原子写入当前项目根目录的 **`.frontier-route.json`**；每档均可随时「重置」或「全部恢复自动」。

## 周期余量调度会在什么时候换模型？

**如果你有多份订阅，开启它可以优先用掉快重置的额度，也能给用得太快的订阅留些余量。** 重置是指服务商开始新一轮计量，刷新这段时间内可用的额度。

开关默认开启，位于「试排」的三张档位卡片下方。希望按图上的推荐派发就关闭它。只想固定某一档，可以在图上手动指定该档。

每次试排先按图上的三档和项目配置选出模型，再看其他订阅能否接下这项任务。只有找到符合评分要求、额度明显更宽裕的替代方案时，才会临时换模型。**变的是这项任务用哪份订阅**，额度仍属于各自的账号，图上的点、档位标记和项目文件都保持原样。下一项任务会重新判断。

### 为什么还剩 86% 的订阅会比剩 98% 的先用？

假设你同时有两份按周重置的订阅，正在试排一项中等难度的任务。

| 订阅 | 本周剩余额度 | 距重置 | 该任务可选模型的评分 |
| --- | ---: | ---: | ---: |
| Codex | 98% | 约 6.7 天 | 57.6 |
| Antigravity | 86% | 2 天 | 59.1 |

Codex 的新一周刚开始，98% 要用将近 7 天。Antigravity 只剩 2 天就重置，却还有 86% 可用。把这次任务交给 Antigravity，更有机会用上这部分额度，也给接下来几天的任务留出 Codex 额度。

在[这组试排数据](test/pricing.test.mjs)下，三个档位的结果不同。

| 档位 | 图上推荐 | 本次选择 | 原因 |
| --- | --- | --- | --- |
| 简单 | Pi，无限额度 | 保留 Pi | 无限额度路线不参加调度 |
| 中等 | Codex，57.6 分 | 改用 Antigravity，59.1 分 | 另一份订阅快重置，候选得分也更高 |
| 困难 | Codex，61.5 分 | 保留 Codex | 同一个 59.1 分候选只达到原分的 96.1%，低于困难档要求的 97% |

还有一种情况是**当前订阅可能撑不到重置**。例如一周还剩 4 天，额度只剩 20%，另一份订阅也剩 4 天但还有 70%。只要候选模型达标，调度器就能把任务交给后者，即使两者同一天重置。

### 哪些选择会保留？

- 只有自动模式下的两份不同、可用且有用量上限的订阅可以互换。可用的项目指定档、任务明确指定的 `agent`、`model` 或 `effort`、无限额度、按量 API 预算和「API 原价」视图都不参与。额度不足导致的常规回退独立生效。
- 简单档和中等档候选至少达到原模型评测分的 **95%**，困难档至少达到 **97%**。中等档还要达到简单档基准分，困难档还要达到中等档基准分。调度优先利用订阅余量，所以折算价可能更高，评分也可能小幅下降。
- 卡片的**本次改用**和下方的启动参数显示实际选择。CLI 返回的 `route`、`args` 对应本次派发，换模型时还会返回图上推荐 `baseRoute` 和原因 `cycleShift.reason`。
- 想对比开关效果，可以对同一任务运行两次 `plan`，第二次加 `--no-cycle-balance`。批量试排给单项加 `"cycleBalance": false`。侧栏开关保存到本机 `pricing.cycleBalance`，影响使用该设置的项目。

<details>
<summary>查看具体计算规则和 5 小时限额的作用</summary>

调度器用**剩余时间占比 ÷ 剩余额度占比**估算用量压力。接近 1 代表进度相当，越小越宽裕。上例中 Codex 约为 `(6.7 / 7) / 0.98 ≈ 0.98`，Antigravity 约为 `(2 / 7) / 0.86 ≈ 0.33`。满足下列任意一行才会考虑换模型。

| 触发条件 | 对另一份订阅的要求 |
| --- | --- |
| 另一份订阅可能用不完 | 有重置倒计时，余量至少 25%，压力不超过 0.65 且不超过原订阅压力的 72% |
| 当前订阅压力达到 1.4 或余量降至 25% 及以下 | 余量至少 35%，压力不超过原订阅压力的 75% |

- 周、月等长周期分别计算，同时受多个限额约束时看更紧张的限额。缺少重置时间的窗口按剩余一整个周期估算。批量试排先扣除前面任务的预留量。
- 有长周期读数时，5 小时窗口即将重置本身不会触发切换。短期余量低于 5% 时会触发保护。普通额度检查更早执行，默认余量 **≤ 5%** 的路线已被排除，关掉调度也会保留这条保护。
- 多个候选都达标时，优先选择压力较低的订阅。压力相近时优先保留或提高评分，再结合折算价和耗时选择。

具体计算见 [额度与重置时间](lib/pricing.mjs) 和 [模型选择](lib/router.mjs)。

</details>

## 安装

需要 Orca 1.4.276 或更高版本、本机 Orca CLI，以及系统 PATH 中的 Node.js 22 或更高版本。可选安装 [CodexBar](https://github.com/steipete/CodexBar)（未安装时自动回退到内置 `pricing.json` 套餐先验并给出提示）。

**只使用 Skill 和 CLI** 时，克隆仓库后直接执行下方的技能链接命令即可。需要图表和可视化配置时，再安装 Orca 侧栏插件。

```sh
# 直接从 GitHub 安装（自动锁定最新 vX.Y.Z 标签）
orca plugin install MusherM/FrontierRoute

# 上架社区目录后也可按社区插件 ID 安装
orca plugin install musherm.frontier-route --catalog community

# 或从本地克隆安装
git clone https://github.com/MusherM/FrontierRoute.git
cd FrontierRoute
orca plugin inspect .
orca plugin install .
```

1. 核对受信任的 worker、侧栏和工作区读取权限，执行 Orca 返回的 `--approve` 命令。
2. 打开右侧栏 **Frontier Route** 的 **接入** 页，运行其中的技能链接命令。使用本地克隆时，也可以在仓库根目录运行下方命令（macOS / Linux）。
3. 在目标项目打开新的协调器会话，输入「使用 $frontier-route 试排一项中等难度的代码任务，只返回分派建议」。

```sh
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skills/frontier-route" "$HOME/.agents/skills/"
```

保留完整插件目录，技能入口会加载同一份 CLI。已有同名技能时先核对链接目标，安装路径变化后需更新链接。链接完成后，可以在任意目标项目中直接试排。

```sh
printf '%s\n' '[{"level":"medium","bench":"code"}]' | node "$HOME/.agents/skills/frontier-route/scripts/cli.mjs" batch
```

## 试排

以下命令从插件根目录运行。可用 `--project` 指向要试排的项目。

```sh
node cli.mjs scan --generic --source orca
node cli.mjs calibrate
node cli.mjs logs --limit 50
node cli.mjs plan --level easy --bench general --json
node cli.mjs plan --level medium --bench code --json
node cli.mjs plan --level hard --bench terminal --no-cycle-balance --exclude claude
node cli.mjs plan --spec-file task.md --json
printf '%s\n' '实现一个简单的接口' | node cli.mjs plan --spec-file - --json
node cli.mjs batch --file jobs.json
```

`--level` 可选 `easy`、`medium`（兼容 `routine`）、`hard` 或 `direct`。`--project PATH` 指定要读取 `.frontier-route.json` 的项目目录（默认从当前目录向上查找）。`--cost-view` 可选 `effective`（默认）、`scarcity` 或 `api`。`--generic` 只用随插件发布的默认值。`--config PATH` 用指定 JSON 替代个人配置。`--source both` 默认结合 Orca 与 CodexBar，`orca` 只用本机 Orca 数据，`codexbar` 显式读取 CodexBar 报告的系统账号。`node cli.mjs calibrate --reset [--pool codex]` 可清除本机校准缓存。

`batch` 默认从 stdin 读取一个 JSON 数组，也可显式传 `--stdin` 或 `--file -`。使用 `--file jobs.json` 时读取同样格式的文件。每批 1 至 32 项，最多 128 KiB，每项必填 `level` 和 `bench`。

```sh
printf '%s\n' '[{"level":"easy","bench":"general"},{"level":"medium","bench":"terminal","exclude":["claude"]},{"level":"hard","bench":"code","agent":"codex"},{"level":"direct","bench":"general"}]' | node cli.mjs batch
```

结果按输入顺序写入 stdout 的 `plans` 数组。退出码 0 表示完成，2 表示有暂缓项，仍可读取所有决策。退出码 1 时检查 stderr 的错误信息。

- `direct` 由协调器完成；`hold` 保留要求并暂缓；`worker` 的 `args` 需逐项传入 `orca orchestration worker-start`，任务和工作区由协调器指定。
- `agent`、`model`、`effort` 锁定指定条件；需要特定网关时传完整 ID；`exclude` 排除指定 agent；`minScore` 要求有同档实测数据。
- `plan` 和 `start` 都接受 `--spec-file task.md` 或 `--spec-file -`（从 stdin 读取任务正文，最多 256 KiB），显式指定的难度和类型优先。仅 `start` 在决策为 `worker` 时启动本机当前工作树的 worker，正文经 stdin 原样发送一次。

## 订阅额度、实际折算与本机校准

原生 Codex 和 Claude Code 使用各自订阅窗口。Antigravity 分开计算 Gemini 与第三方模型。Claude 模型专属窗口与共享窗口同时生效。每条路线采用最紧窗口。订阅快照在 10 分钟后或重置时过期。

Pi 等 API 网关默认处于待绑定状态，在 **额度** 页绑定后才参与自动分派。匹配优先级为完整 `agent/model`、最长 `agent/provider/*` 前缀、`agent`、原生推断。没有用量查询接口的按量/折扣 API 或免费不限量路径均可绑定为 `unlimited`（不限额 / 无用量监控）：默认按 `0%`（`$0`）计价，也可直接在 **额度** 页按 `agent`、网关前缀或单个模型自定义相对官方 API 标价的比例（如 `100%` 官方原价、`30%` 三折中转、`0%` 免费，写入 `pricing.scopes`），无需额外捏造会过期的手动预算。

订阅实际折算价采用三级混合校准体系：

1. **本机用量自校准（安装 CodexBar 时自动启用）**：在内存中读取 `codexbar cost --days 7 --format json` 的脱敏日汇总花费（自动丢弃项目路径与会话细节），结合同周窗口的已用百分比增量写入 `~/.config/frontier-route/calibration.json`，反推实际周等效 API 容量并与套餐先验做 Bayesian 平滑融合。既避免低消耗时的抖动，又能在厂商暗调限额或本地缓存命中率变化时自动跟进。
2. **内置与可更新套餐先验（[data/pricing.json](data/pricing.json)）**：内置 Codex、Claude、Antigravity（Gemini 与第三方分池）、MiniMax 各档月费、周等效 API 先验和模型消耗倍率。插件会自动从 `orca account list` 与 CodexBar 识别订阅等级（如 Codex `pro`/`plus`）。**未安装 CodexBar 时自动回退到 `pricing.json` 并在侧栏给出提示，不阻塞路由。**
3. **用户显式覆写（`policy.json` / 侧栏「额度」页）**：可手选订阅等级、改月费、自定义周等效容量或直接填写折算比例（例如公司报销的有限订阅设为 `0%`，折扣 API 网关设为 `30%`），以及自定义范围折扣与模型倍率。

包含无限网关、共享 API 预算与订阅价格覆写的示例配置：

```json
{
  "bindings": {
    "pi": "unlimited",
    "opencode/example/*": "budget:team"
  },
  "budgets": {
    "team": {"feed":"file","unit":"USD","limit":100,"perJob":4,"ttlMinutes":15}
  },
  "pricing": {
    "defaultView": "effective",
    "pools": {
      "antigravity:gemini": {"tier":"ai-ultra"},
      "budget:team": {"factor":0.5}
    }
  }
}
```

已有账单工具可在策略文件旁原子写入 `balances.json`：

```json
{"version":1,"balances":{"team":{"unit":"USD","remaining":25,"updatedAt":"2026-12-01T10:00:00Z"}}}
```

| `feed` | 读取方式 |
|---|---|
| `manual` | 在侧栏更新剩余量；手写 JSON 提供 `remaining`、`updatedAt` 及可选 `resetAt`。 |
| `file` | 读取 `balances.json` 中的同名余额。 |
| `orca:deepseek` | 读取显式绑定的 DeepSeek 账号预付余额（`USD` 或 `CNY`）。 |
| `codexbar:provider-id` | 仅当 CodexBar 返回唯一匹配供应商且单位完全一致时读取 `credits.remaining`。 |

单位支持 `USD`、`CNY`、`credits`、`requests` 和 `tokens`。默认保留线 5%。每个订阅任务同批预留 5 个百分点，API 预算每项预留 `100 × perJob / limit` 个百分点。

## 选模规则

1. 读取本机 `agent installed` 与 `agent models`，将 ID 末段与 [data/bench.json](data/bench.json) 严格匹配，保留完整启动 ID。核实后的别名可在 `aliases` 中映射。
2. 按当前价格口径计算每条路线的 `effectiveCost` 与 `scarcityCost`，并校验可用额度。
3. 同模型同档优先专用 harness（GPT 配 Codex、Claude 配 Claude Code、DeepSeek 配 DeepSeek Harness、Gemini 配 Antigravity）：原生路线使用订阅/无限且有余量或价格接近时优先原生；原生缺额度时由有独立额度的网关接替；原生走按量 API 预算而网关严格更便宜（如 `$0` 无限）时允许网关参与竞争。
4. 过滤得分 `>= floor` 的可用路线并重算二维 `(费用, 得分)` 帕累托前沿。`$0` 无限模型居最左侧并支配所有得分 ≤ 它的付费模型。至多保留三组代表点：经济（含 `$0`）、均衡（达到 `qualityRatio` 的最低成本点或 `log1p` 对数费用增益最大拐点）和高分。
5. 按费用与得分均满足 `简单 ≤ 中等 ≤ 困难` 的顺序确定图上三档。优先使用 `.frontier-route.json` 的有效指定项，不可用时在相邻档位范围内回退。最后按上文的周期余量调度规则确定本次启动参数。

| `bench` | Reference | API 单位 |
|---|---|---|
| `general` | AA v5.1 | USD/task |
| `code` | FrontierCode-AA 2.0 | USD/suite |
| `terminal` | Terminal-Bench 4.1 | USD/suite |
| `reasoning` | HLE-Diamond | USD/suite |

## 更新基准与价格数据

```sh
# 核对或从本地评测报告工作区同步 bench.json
node scripts/sync-bench.mjs --source local --check

# 从 Artificial Analysis API v2 拉取最新帕累托评分与 API 基准费
AA_API_KEY=... node scripts/sync-bench.mjs --source aa --dry-run

# 从 OpenRouter 公开模型 API 核对当前 API 标价
node scripts/sync-bench.mjs --openrouter-check

# 校验内置及本地覆写 pricing.json，或从 HTTPS 源更新
node scripts/sync-pricing.mjs --check
node scripts/sync-pricing.mjs --url https://example.com/pricing.json --dry-run
node scripts/sync-pricing.mjs --calibrate
```

## 运行与测试

```sh
node --test test/*.test.mjs
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin types .
```
