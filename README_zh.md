English [README.md](README.md) · [在 Orca 商店安装](https://orca.dev/plugins/musherm/frontierroute) · [批量试排](#试排) · [升级](#升级)

# ![Frontier Route](assets/cover.png)

Frontier Route 为本机 Orca 任务选择模型和思考档位。你可以对比模型评分与预估费用，按项目指定常用模型，还能优先使用快重置的订阅额度。

侧栏默认跟随 Orca 的界面语言。点击顶部的地球图标，可切换为简体中文或英文。图中费用以美元估算，综合基准显示每题费用，代码、终端和推理基准显示整套评测的费用。

## 安装

从 Orca 商店安装，或运行下方命令。需要 Orca 1.4.276 或更高版本、本机 Orca CLI，以及 `PATH` 中的 Node.js 22 或更高版本。[CodexBar](https://github.com/steipete/CodexBar) 为可选项。

```sh
orca plugin install musherm.frontier-route --catalog community
```

1. 核对受信任的 worker、侧栏和工作区读取权限。如果 CLI 提示需要授权，执行它返回的完整 `--approve` 命令。
2. 在右侧栏打开 **Frontier Route**，选择「接入」。在 macOS 或 Linux 终端运行页面显示的命令，链接 [`$frontier-route` 技能](skills/frontier-route/SKILL.md)。
3. 在目标项目打开新的协调器会话，发送下面的请求。

> 使用 `$frontier-route` 试排一项中等难度的代码任务，只返回分派建议。

<details>
<summary>从 GitHub 安装，或只使用 Skill 和 CLI</summary>

要从 GitHub 安装最新版本标签对应的侧栏插件，运行下方命令，再按上面的步骤授权并链接技能。

```sh
orca plugin install MusherM/FrontierRoute
```

只使用 Skill 和 CLI 时，在 macOS 或 Linux 终端运行这组命令。已有同名技能时，请先核对链接目标。

```sh
git clone https://github.com/MusherM/FrontierRoute.git
cd FrontierRoute
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skills/frontier-route" "$HOME/.agents/skills/"
```

保留完整的克隆目录，技能会从中加载 CLI。需要从这份克隆安装侧栏时，在仓库根目录运行以下命令。

```sh
orca plugin inspect .
orca plugin install .
```

</details>

### 升级

**v0.5.0 用 Skill 和 CLI 替换了 v0.4.4 的 MCP 工具。** 项目档位、本机价格和额度策略继续沿用。升级前可在旧版的「接入」页断开连接，新版会忽略旧登记。

已从 GitHub 安装的用户可运行以下命令。

```sh
orca plugin update musherm.frontier-route
```

打开「接入」页链接技能。如果 `~/.agents/skills/frontier-route` 仍指向旧版安装目录，请按页面显示的路径更新链接，再打开新的协调器会话。

从 MCP 工具 `frontier_plan` 迁移时，直接把 `jobs` 数组传给 [`batch`](#试排)，去掉外层对象。已有的 `batch --file` 命令可以继续使用。

## 为项目选择模型

打开**试排**页，选择综合、代码、终端或推理基准。悬停在图上任意一点，查看模型名和思考档位。沿着帕累托前沿，可以看到多花多少费用能换来多少评分提升。

| 比较费用与评分 | 为项目指定各档模型 |
| --- | --- |
| ![帕累托前沿上的模型费用与评测分](assets/frontier.png) | ![项目指定的简单、中等和困难三档模型](assets/tiers.png) |

图上最多标出三个推荐点。**简单**档优先考虑 `$0` 无限额度和低费用模型，**中等**档兼顾评分与费用，**困难**档优先选可用模型中评分最高的一个。

先选择档位卡片，再点图上的可选圆点。侧栏会把选择写入项目根目录的 **`.frontier-route.json`**，CLI 自动读取。可以单独重置一档，也可以全部恢复自动。使用 Pi 等网关时，先到**额度**页绑定额度来源。

<details>
<summary>查看价格口径和档位顺序</summary>

在同一价格口径下，每个基准对应一条固定前沿。图左侧单独展示 `$0` 路线，右侧采用美元对数轴。图表菜单可以切换价格口径，悬停在帮助按钮上可查看公式和实时系数。

- **套餐折算**（`effective`，默认）下，无限额度路线默认按 `$0` 计算。订阅的折算系数为 `套餐周费 ÷ 周等效 API 容量 × 模型倍率`。按量 API 采用官方标价或自定义折扣。
- **API 原价**（`api`）按官方公布的单题或整套评测 API 费用展示。

图表、worker 和路由器都会校验费用与得分，保证两者都满足 `简单 ≤ 中等 ≤ 困难`。相邻档位可以选同一点，超出范围的点会变暗。worker 以原子方式保存配置。

</details>

## 试排

链接技能后，在任意目标项目目录运行这组命令。它会试排两项任务，只输出分派建议。

```sh
cli="$HOME/.agents/skills/frontier-route/scripts/cli.mjs"
printf '%s\n' '[{"level":"medium","bench":"code"},{"level":"hard","bench":"terminal"}]' |
  node "$cli" batch
```

| 查看任务实际使用的订阅 | 在终端核对批量试排结果 |
| --- | --- |
| ![任务改用临近重置且额度充足的另一份订阅](assets/quota.png) | ![CLI 按任务顺序输出批量试排结果](assets/batch.png) |

按输入顺序查看 `plans`。决策为 `worker` 时，`route` 包含执行工具、完整模型 ID 和思考档位，`args` 给出原生启动参数。`direct` 由协调器完成，`hold` 保留要求并暂缓分派。输入格式和退出码见 [CLI 参考](#cli-参考)。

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

## CLI 参考

帮助和终端摘要依次读取 `LC_ALL`、`LC_MESSAGES`、`LANG`，使用第一个非空值。运行 `LC_ALL=zh_CN.UTF-8 node cli.mjs --help` 查看中文帮助，或用 `LC_ALL=en_US.UTF-8 node cli.mjs --help` 查看英文。切换语言后，JSON 决策、启动参数和退出码保持一致。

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

| 选项 | 用法 |
| --- | --- |
| `--level` | 可选 `easy`、`medium`（兼容 `routine`）、`hard` 或 `direct`。 |
| `--bench` | 可选 `general`、`code`、`terminal` 或 `reasoning`。 |
| `--project PATH` | 指定项目根目录。默认从当前目录向上查找 `.frontier-route.json`。 |
| `--cost-view` | 可选 `effective`（默认）、`scarcity` 或 `api`。 |
| `--generic` | 只用随插件发布的默认值。 |
| `--config PATH` | 用指定 JSON 替代个人配置。 |
| `--source` | `both`（默认）结合 Orca 与 CodexBar。`orca` 只用本机 Orca 数据。`codexbar` 读取 CodexBar 报告的系统账号。 |

使用 `node cli.mjs calibrate --reset [--pool codex]` 可清除本机校准缓存。

`batch` 默认从 stdin 读取一个 JSON 数组，也可显式传 `--stdin` 或 `--file -`。使用 `--file jobs.json` 时读取同样格式的文件。每批 1 至 32 项，最多 128 KiB，每项必填 `level` 和 `bench`。

```sh
node cli.mjs batch <<'JSON'
[
  {"level":"easy","bench":"general"},
  {"level":"medium","bench":"terminal","exclude":["claude"]},
  {"level":"hard","bench":"code","agent":"codex"},
  {"level":"direct","bench":"general"}
]
JSON
```

结果按输入顺序写入 stdout 的 `plans` 数组。退出码 0 表示完成，2 表示有暂缓项，仍可读取所有决策。退出码 1 时检查 stderr 的错误信息。

- 决策为 `worker` 时，将 `args` 逐项传入 `orca orchestration worker-start`，任务和工作区由协调器指定。
- `agent`、`model`、`effort` 锁定指定条件，需要特定网关时传完整 ID。`exclude` 排除指定 agent。`minScore` 要求有同档实测数据。
- `plan` 和 `start` 都接受 `--spec-file task.md` 或 `--spec-file -`（从 stdin 读取任务正文，最多 256 KiB），显式指定的难度和类型优先。仅 `start` 在决策为 `worker` 时启动本机当前工作树的 worker，正文经 stdin 原样发送一次。

## 订阅额度、实际折算与本机校准

原生 Codex 和 Claude Code 使用各自订阅窗口。Antigravity 分开计算 Gemini 与第三方模型。Claude 模型专属窗口与共享窗口同时生效。每条路线采用最紧窗口。订阅快照在 10 分钟后或重置时过期。

Pi 等 API 网关需要先在**额度**页绑定额度来源，才能参与自动分派。匹配优先级从高到低依次为以下四项。

1. 完整 `agent/model`
2. 最长的 `agent/provider/*` 前缀
3. agent ID
4. 原生推断

没有用量上限或用量查询接口的路线可绑定为 `unlimited`，默认折算为 `$0`。在**额度**页可按 agent、网关前缀或单个模型设置相对 API 标价的比例。例如官方原价填 `100%`，三折中转填 `30%`，免费路线填 `0%`。侧栏会将这些比例保存到 `pricing.scopes`。

<details>
<summary>查看如何根据本机用量校准订阅价格</summary>

1. **内置估算。** [data/pricing.json](data/pricing.json) 包含 Codex、Claude、Antigravity（Gemini 与第三方模型分开计算）、MiniMax 各档月费、周等效 API 容量估算和模型消耗倍率。插件通过 `orca account list` 与 CodexBar 识别订阅等级，如 Codex `pro` 或 `plus`。没有 CodexBar 时采用内置估算，并在侧栏提示。
2. **本机校准。** 安装 CodexBar 后，插件从 `codexbar cost --days 7 --format json` 读取每日等效 API 花费，在内存中丢弃项目路径与会话细节。用量记录结合当周已用额度占比的变化写入 `~/.config/frontier-route/calibration.json`。贝叶斯平滑将本机观测与内置估算结合，减少用量较小时的波动，并跟踪缓存命中率或服务商限额的持续变化。
3. **手动调整。** 在**额度**页和 `policy.json` 中，可以调整订阅等级、月费、周等效容量和折算比例。例如公司报销的订阅可设为 `0%`，三折网关可设为 `30%`。策略文件还支持设置模型倍率。

</details>

<details>
<summary>配置共享 API 预算、余额来源和价格覆写</summary>

这份 `policy.json` 示例包含无限网关、共享 API 预算与自定义订阅价格。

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

本机账单工具可在 `policy.json` 旁原子更新 `balances.json`。每次更新时，将 `updatedAt` 设为本次读取时间。

```json
{"version":1,"balances":{"team":{"unit":"USD","remaining":25,"updatedAt":"2026-12-01T10:00:00Z"}}}
```

| `feed` | 读取方式 |
|---|---|
| `manual` | 在侧栏更新剩余量。手写 JSON 提供 `remaining`、`updatedAt` 及可选 `resetAt`。 |
| `file` | 读取 `balances.json` 中的同名余额。 |
| `orca:deepseek` | 读取显式绑定的 DeepSeek 账号预付余额（`USD` 或 `CNY`）。 |
| `codexbar:provider-id` | 仅当 CodexBar 返回唯一匹配供应商且单位完全一致时读取 `credits.remaining`。 |

单位支持 `USD`、`CNY`、`credits`、`requests` 和 `tokens`。默认保留线 5%。每个订阅任务同批预留 5 个百分点，API 预算每项预留 `100 × perJob / limit` 个百分点。

</details>

## 选模规则

1. 读取本机 `agent installed` 与 `agent models`，将 ID 末段与 [data/bench.json](data/bench.json) 严格匹配，保留完整启动 ID。核实后的别名可在 `aliases` 中映射。
2. 按当前价格口径计算每条路线的 `effectiveCost` 与 `scarcityCost`，并校验可用额度。
3. 同模型同档优先专用 harness，即 GPT 配 Codex、Claude 配 Claude Code、DeepSeek 配 DeepSeek Harness、Gemini 配 Antigravity。原生路线使用订阅/无限且有余量或价格接近时优先原生。原生缺额度时由有独立额度的网关接替。原生走按量 API 预算而网关严格更便宜（如 `$0` 无限）时允许网关参与竞争。
4. 过滤得分 `>= floor` 的可用路线并重算二维 `(费用, 得分)` 帕累托前沿。`$0` 无限模型居最左侧并支配所有得分 ≤ 它的付费模型。至多保留三组代表点，分别是经济（含 `$0`）、均衡（达到 `qualityRatio` 的最低成本点或 `log1p` 对数费用增益最大拐点）和高分。
5. 按费用与得分均满足 `简单 ≤ 中等 ≤ 困难` 的顺序确定图上三档。优先使用 `.frontier-route.json` 的有效指定项，不可用时在相邻档位范围内回退。最后按上文的周期余量调度规则确定本次启动参数。

| `bench` | 基准 | API 单位 |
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
