# Frontier Route

English [README.md](README.md)

这个 Orca 插件在本机分派之前选择 harness、完整模型 ID 和思考档位。侧栏重绘用户侧真实帕累托前沿：将无限额度路线归零为 `$0`，按订阅套餐和本机实测用量校准折算订阅单价，按量 API 保留真实标价或自定义折扣。只读 MCP 工具 `frontier_plan` 一次为最多 32 个任务返回原生 `worker-start` 参数数组。CLI 使用同一套决策逻辑，另提供校准诊断 `calibrate` 与显式启动命令 `start`。

## 从侧栏查看前沿图、三档配置与周期余量调度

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

**独立的「周期余量调度」（不改动帕累托图）**：
- 通过三档卡片下方的 **周期余量调度** 开关控制（`pricing.cycleBalance`，默认开启）。
- **帕累托图坐标与 `简 / 中 / 难` 徽章始终固定不变**；仅对未手动锁定的**自动档**在派发阶段生效：周期借调**只参考周（长周期）限额**，忽略正常的 5h 窗口波动，**5h 限额仅在 `< 5%` 时触发紧急借调与禁借入保护**。当另一有限订阅池周限额富余且临近周重置（或当前池周限额偏紧 / 5h `< 5%`）且具备同水平或更高分模型时（困难 ≥ 97% 且不低于中等、中等 ≥ 95% 且不低于简单，绝不替代 `$0` 无限），临时借调该池并在下方对应档位卡片标出 `周期借调 → 模型名（周余量与重置倒计时）`。
- `.frontier-route.json` 中手动指定的项目档位**严格锁定**，仅在额度耗尽时回退。

## 安装

需要 Orca 1.4.276 或更高版本、本机 Orca CLI，以及系统 PATH 中的 Node.js 22 或更高版本。可选安装 [CodexBar](https://github.com/steipete/CodexBar)（未安装时自动回退到内置 `pricing.json` 套餐先验并给出提示）。

可直接从 GitHub 或 Orca 社区插件商店安装：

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

1. 核对受信任的 worker、侧栏和 MCP 声明，执行 Orca 返回的 `--approve` 命令。
2. 打开右侧栏 **Frontier Route**，在 **接入** 页点击 **连接本机 MCP**。在 Orca 的 MCP 服务器设置中确认已启用 `frontier-route`，打开新的协调器会话。
3. 让协调器在每批分派前调用 `frontier_plan`。项目技能见 [skills/frontier-route](skills/frontier-route/SKILL.md)。

连接操作会把本次安装的模块 URL 写入 `~/.config/frontier-route/active.json`，让 Orca 从任意目录启动。升级或卸载前先从原安装断开。CLI 的 `node cli.mjs connect` 和 `disconnect` 对命令所在副本生效。

## 试排

```sh
node cli.mjs scan --generic --source orca
node cli.mjs calibrate
node cli.mjs logs --limit 50
node cli.mjs plan --level easy --bench general --json
node cli.mjs plan --level medium --bench code --json
node cli.mjs plan --level hard --bench terminal --no-cycle-balance --exclude claude
node cli.mjs plan --spec-file task.md --json
node cli.mjs batch --file jobs.json
```

`--level` 可选 `easy`、`medium`（兼容 `routine`）、`hard` 或 `direct`。`--project PATH` 指定要读取 `.frontier-route.json` 的项目目录（默认从当前目录向上查找）。`--cost-view` 可选 `effective`（默认）、`scarcity` 或 `api`。`--generic` 只用随插件发布的默认值。`--config PATH` 用指定 JSON 替代个人配置。`--source both` 默认结合 Orca 与 CodexBar，`orca` 只用本机 Orca 数据，`codexbar` 显式读取 CodexBar 报告的系统账号。`node cli.mjs calibrate --reset [--pool codex]` 可清除本机校准缓存。

MCP 输入如下（每项均可附带可选 `costView`）。`batch` 的 `jobs.json` 只保存其中的数组。

```json
{"jobs":[{"level":"easy","bench":"general"},{"level":"medium","bench":"terminal","costView":"effective","exclude":["claude"]},{"level":"hard","bench":"code","agent":"codex"},{"level":"direct","bench":"general"}]}
```

- `direct` 由协调器完成；`hold` 保留要求并暂缓；`worker` 的 `args` 需逐项传入 `orca orchestration worker-start`，任务和工作区由协调器指定。
- `agent`、`model`、`effort` 锁定指定条件；需要特定网关时传完整 ID；`exclude` 排除指定 agent；`minScore` 要求有同档实测数据。
- 只有 `node cli.mjs start --spec-file task.md --level medium --bench code` 会在本机当前工作树启动 worker，任务正文经 stdin 发送一次。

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
5. 自动路由在固定前沿上将三条代表点一对一映射到三档难度（`easy` → 经济、`medium`/`routine` → 均衡、`hard` → 高分），严格保证费用与得分均满足 `简单 ≤ 中等 ≤ 困难`。项目目录 `.frontier-route.json` 的指定档严格锁定（仅额度耗尽时在相邻档位边界内自动回退）。开启 `pricing.cycleBalance`（默认开启）时，未手动锁定的自动档会在派发阶段按订阅周期余量借调临近重置且余量富余的同水平订阅池，但不改变前沿图坐标。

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
