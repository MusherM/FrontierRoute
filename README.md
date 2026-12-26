# Frontier Route

中文：[README_zh.md](README_zh.md)

A local Orca plugin for choosing a harness, exact model ID and reasoning effort before worker dispatch. The sidebar plots the user-side Pareto frontier after converting unlimited routes to `$0`, subscriptions to amortized effective cost (calibrated from local telemetry when available), and pay-as-you-go APIs to their actual rate. The read-only MCP tool `frontier_plan` returns native `worker-start` argument arrays for up to 32 tasks. The CLI provides the same planner, a `calibrate` inspection command, and an explicit `start` command.

## Inspect the frontier & configure three-tier routing

Each benchmark (`综合 / 代码 / 终端 / 推理`) displays **one fixed user-side Pareto frontier** so model positions stay predictable across sessions. Use the secondary menu in the chart header to switch between the two static cost views, with an inline `?` hover tooltip showing the exact conversion formula and live pool multipliers:

- **套餐折算** (`effective`, default): `$0` for `unlimited` routes, amortized plan cost (`weekly plan fee / weekly API-equivalent capacity × model multiplier`) for subscriptions, and `100%` (or custom discount) of API list price for pay-as-you-go API budgets.
- **API 原价** (`api`): official benchmark task API cost for direct comparison against published Pareto curves.

**Strictly ordered three-tier routing (`easy ≤ medium ≤ hard`) + interactive project overrides**:
- The three Pareto representatives map 1-to-1 to task difficulties and appear directly on the chart as **`简` / `中` / `难`**:
  - **Easy (`easy`) → economy** (`$0` unlimited or lowest effective cost)
  - **Medium (`medium`, alias `routine`) → balanced** (best cost-performance knee)
  - **Hard (`hard`) → quality** (highest available capability)
- Hovering any point shows a minimal floating label (`model · effort`) near the cursor.
- To customize a tier for the active project, select one of the **Easy / Medium / Hard** cards and click any in-range eligible point on the chart. Monotonic ordering (`cost` and `score` both satisfy `easy ≤ medium ≤ hard`, allowing adjacent tiers to share a point) is enforced in the chart, worker, and router; out-of-range points are dimmed. Assignments are atomically saved to **`.frontier-route.json`** in the focused project root and automatically picked up by `frontier_plan` and CLI (falling back within neighbor bounds if quota runs out).

**Cycle-aware quota scheduling (independent of the chart)**:
- Enabled by default via the **周期余量调度** switch below the tier cards (`pricing.cycleBalance: true`).
- Keeps chart coordinates and `简` / `中` / `难` badges **completely fixed** while letting **auto tiers** temporarily borrow another finite subscription pool based on **weekly (long-cycle) quotas** (`remaining%` high near weekly reset, or weekly pool tight) — ignoring `5h` / session windows unless a `5h` window drops **below 5%** (emergency rate-limit guard) — subject to strict quality floors (`hard ≥ 97%`, `medium ≥ 95%`, never displacing `$0` unlimited).
- Project-pinned tiers in `.frontier-route.json` stay **strictly locked** (never substituted unless their quota runs out). When active on an auto tier, the tier card shows an inline `周期借调 → ...` badge without moving anything on the chart.

## Install

Requires Orca 1.4.276 or later, a local Orca CLI, and Node.js 22 or later on the host PATH. [CodexBar](https://github.com/steipete/CodexBar) is optional.

Install directly from GitHub or the Orca Community Plugins catalog:

```sh
# Install from GitHub (always pinned to the latest vX.Y.Z tag)
orca plugin install MusherM/FrontierRoute

# Or install from the Orca Community Plugins marketplace once listed
orca plugin install musherm.frontier-route --catalog community

# Or install from a local clone
git clone https://github.com/MusherM/FrontierRoute.git
cd FrontierRoute
orca plugin inspect .
orca plugin install .
```

1. Review the trusted worker, sidebar and MCP contribution. Run the exact `--approve` command returned by Orca for this version.
2. Open **Frontier Route** in the right sidebar. Under **接入** choose **连接本机 MCP**. Verify `frontier-route` in Orca MCP settings for the intended coordinator and workspace, then start a fresh coordinator session.
3. Ask the coordinator to call `frontier_plan` before each batch. A compatible project skill is in [skills/frontier-route](skills/frontier-route/SKILL.md).

Connecting writes the module URL of that installation to `~/.config/frontier-route/active.json` so Orca can launch it from any directory. Disconnect from the same installation before changing versions or uninstalling. The CLI equivalents `node cli.mjs connect` and `disconnect` bind to the copy where the command runs.

## Try it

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

`--level` accepts `easy`, `medium` (alias `routine`), `hard`, or `direct`. `--project PATH` selects the directory whose `.frontier-route.json` applies (defaults to searching upward from cwd). `--cost-view` switches between `effective` (default), `scarcity`, and `api`. `--generic` uses only the shipped defaults. `--config PATH` replaces the user profile with another JSON file. `--source both` combines Orca and CodexBar by default; `orca` uses host data only; `codexbar` explicitly reads the system profile reported by CodexBar. `node cli.mjs calibrate --reset [--pool codex]` clears cached local calibration observations.

MCP input uses this object (`costView` is optional per job). For `batch`, save only the array as `jobs.json`.

```json
{"jobs":[{"level":"easy","bench":"general"},{"level":"medium","bench":"terminal","costView":"effective","exclude":["claude"]},{"level":"hard","bench":"code","agent":"codex"},{"level":"direct","bench":"general"}]}
```

- `direct` stays with the coordinator. `hold` preserves constraints for later review. For `worker`, pass `args` as separate arguments to `orca orchestration worker-start` with the task and workspace chosen by the coordinator.
- `agent`, `model`, and `effort` constrain the choice. Use a full gateway ID to pin a specific route. `exclude` skips specified agents. `minScore` requires measured data for that effort.
- Only `node cli.mjs start --spec-file task.md --level medium --bench code` starts a worker in the current local worktree, sending the spec via stdin once.

## Quotas, subscription pricing and calibration

Native Codex and Claude Code use their own subscription windows. Antigravity tracks Gemini separately from third-party models. Scoped Claude family windows apply alongside shared windows. Each route uses its tightest applicable window. Subscription snapshots expire after 10 minutes or at reset.

API gateways such as Pi start with unknown quota (`unbound`) and are held until bound in **额度**. Bindings resolve in order: exact `agent/model`, longest `agent/provider/*` prefix, `agent`, and native detection. Binding a path to `unlimited` (unmetered / no usage API) defaults to `$0` in `effective` view, and you can directly configure any custom percentage of official API price (`0%` = free `$0`, `100%` = full API list price, `30%` = 0.3× reseller discount) per agent, gateway prefix, or individual model via `pricing.scopes` in the **额度** tab — without creating an expiring manual budget.

Subscription effective cost uses a three-layer calibration chain:

1. **Local telemetry self-calibration (when CodexBar is installed)**: reads anonymized daily API-equivalent spend via `codexbar cost --days 7 --format json` (project paths and sessions are discarded in memory) alongside weekly quota `usedPercent` deltas, stored in `~/.config/frontier-route/calibration.json`. Observed weekly capacity is blended with the tier prior using Bayesian shrinkage so low-usage quantization never spikes the chart while sustained usage tracks real cache hit rates and silent vendor quota changes.
2. **Bundled & syncable pricing priors ([data/pricing.json](data/pricing.json))**: ships subscription tiers, monthly fees, estimated weekly API-equivalent capacities, and per-model quota multipliers for Codex, Claude, Antigravity (Gemini and 3p pools), and MiniMax. Plan tiers (such as Codex `pro` or `plus`) are auto-detected from `orca account list` and CodexBar. When CodexBar is not installed, Frontier Route automatically falls back to `pricing.json` and displays a non-blocking hint in the sidebar.
3. **Explicit user overrides (`policy.json` / sidebar **额度** tab)**: override tier, monthly fee, weekly equivalent capacity, pool discount factor (for example `0` for a company-reimbursed finite subscription or `0.3` for a discounted API gateway), scope factor, or per-model multiplier.

Example user profile with shared API budget and subscription pricing overrides:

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

A trusted local exporter can refresh `balances.json` next to `policy.json` atomically:

```json
{"version":1,"balances":{"team":{"unit":"USD","remaining":25,"updatedAt":"2026-12-01T10:00:00Z"}}}
```

| `feed` | Data used |
|---|---|
| `manual` | Set remaining balance in the sidebar; JSON profiles provide `remaining`, `updatedAt`, and optional `resetAt`. |
| `file` | Reads matching named entry from `balances.json`. |
| `orca:deepseek` | Reads prepaid balance of the explicitly linked DeepSeek account in `USD` or `CNY`. |
| `codexbar:provider-id` | Reads `credits.remaining` when CodexBar reports one matching provider with exact unit match. |

Units are `USD`, `CNY`, `credits`, `requests`, or `tokens`. Default reserve is 5%. Each subscription choice reserves 5 percentage points for later tasks in the same batch; API budgets reserve `100 × perJob / limit` points.

## Model selection

1. Scan local `agent installed` and `agent models`, matching the final ID segment strictly against [data/bench.json](data/bench.json). Verified aliases map `agent/model-id` to canonical benchmark names.
2. Convert each route's benchmark API cost into `effectiveCost` and `scarcityCost`, and evaluate quota availability.
3. For identical `(model, effort)`, prefer native dedicated harnesses (`codex` for GPT, `claude` for Claude, `dsh` for DeepSeek, `antigravity` for Gemini) whenever the native route has usable subscription/unlimited quota or comparable cost. A non-native gateway takes over when the native route lacks quota, or competes when the native route burns pay-as-you-go API cash while the gateway is strictly cheaper (such as `$0` unlimited).
4. Filter eligible routes by `score >= floor` and compute the 2D `(cost, score)` Pareto frontier. A `$0` unlimited model anchors the left edge and dominates any paid model at equal or lower score. Keep at most three representatives: economy (lowest cost, including `$0`), balanced (lowest cost reaching `qualityRatio`, or maximum normalized lift over `log1p` cost), and quality (highest score).
5. Automatic routing maps the three Pareto representatives 1-to-1 to task difficulties (`easy` → economy, `medium` / `routine` → balanced, `hard` → quality) under strict `easy ≤ medium ≤ hard` monotonicity in both cost and score. Valid overrides in `.frontier-route.json` are strictly locked (falling back within neighbor bounds on quota exhaustion). When `pricing.cycleBalance` is enabled (default), non-pinned auto tiers may borrow an alternative finite subscription with expiring cycle surplus or healthier headroom without degrading quality (`hard ≥ 97%`, `medium ≥ 95%`) or moving the static chart.

| `bench` | Reference | API unit |
|---|---|---|
| `general` | AA v5.1 | USD/task |
| `code` | FrontierCode-AA 2.0 | USD/suite |
| `terminal` | Terminal-Bench 4.1 | USD/suite |
| `reasoning` | HLE-Diamond | USD/suite |

## Updating benchmark & pricing data

```sh
# Verify or sync bench.json from the local report workspace
node scripts/sync-bench.mjs --source local --check

# Sync official Pareto scores and API pricing from Artificial Analysis API v2
AA_API_KEY=... node scripts/sync-bench.mjs --source aa --dry-run

# Check live API token list prices against OpenRouter public models API
node scripts/sync-bench.mjs --openrouter-check

# Validate bundled and user override pricing.json, or sync from an HTTPS feed
node scripts/sync-pricing.mjs --check
node scripts/sync-pricing.mjs --url https://example.com/pricing.json --dry-run
node scripts/sync-pricing.mjs --calibrate
```

## Operations and tests

```sh
node --test test/*.test.mjs
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin types .
```
