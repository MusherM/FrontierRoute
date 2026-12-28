# Frontier Route

中文：[README_zh.md](README_zh.md)

Frontier Route chooses a harness, exact model ID and reasoning effort before dispatching workers in local Orca projects. The sidebar plots the Pareto frontier using unlimited routes, effective subscription costs and metered API prices. The coordinator uses the [`$frontier-route` skill](skills/frontier-route/SKILL.md) to call the CLI and get native `worker-start` arguments for up to 32 jobs per batch.

[Install the skill and sidebar](#install) · [Plan from stdin](#try-it) · [Understand cycle-aware scheduling](#when-does-cycle-aware-scheduling-switch-models)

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
- To customize a tier, select an **Easy / Medium / Hard** card and click an eligible point. The chart, worker and router keep both cost and score in order (`easy ≤ medium ≤ hard`). Adjacent tiers can share a point. Out-of-range points are dimmed. The sidebar saves changes atomically to **`.frontier-route.json`** in the focused project root. The CLI reads this file automatically.

## When does cycle-aware scheduling switch models?

**If you have several subscriptions, this setting helps use quota before it resets and saves capacity on plans that are running low.** A reset is when the provider starts a new usage period and refreshes the allowance for that period.

The **周期余量调度** switch below the three tier cards is on by default. Turn it off to follow the chart. To keep just one tier fixed, pin that tier on the chart.

For each job, the planner first chooses a model from the chart and project settings. It then looks for another subscription with substantially more headroom and a model that meets the score requirements. **The switch applies to this job only.** Each account keeps its own quota. The chart, tier badges and project file stay unchanged. The planner checks again for the next job.

### Why use a plan with 86% left before one with 98%?

Suppose you are planning a medium task with two weekly subscriptions.

| Subscription | Weekly quota left | Time to reset | Model score for this task |
| --- | ---: | ---: | ---: |
| Codex | 98% | About 6.7 days | 57.6 |
| Antigravity | 86% | 2 days | 59.1 |

Codex has almost a full week ahead of it. Antigravity has only two days to use its remaining 86%. Running this job on Antigravity helps use that allowance while keeping Codex available for later in the week.

The [same example](test/pricing.test.mjs) gives a different outcome for each tier.

| Tier | Chart pick | This job | Reason |
| --- | --- | --- | --- |
| Easy | Pi, unlimited | Keep Pi | Unlimited routes are outside cycle scheduling |
| Medium | Codex, 57.6 | Use Antigravity, 59.1 | Its quota resets soon and the candidate also scores higher |
| Hard | Codex, 61.5 | Keep Codex | The same 59.1 score is only 96.1% of the original, below the 97% requirement |

A switch can also **protect a plan that may run out early**. For example, two plans both reset in four days. One has 20% left and the other has 70%. A qualifying model on the second plan can take the job even though the reset dates match.

### Which choices stay in place?

- A switch requires automatic mode and two different, available, metered subscriptions. It skips usable project pins, explicit `agent`, `model` or `effort` constraints, unlimited routes, pay-as-you-go API budgets and the **API 原价** view. Ordinary fallback for unavailable quota works independently.
- An easy or medium candidate must score at least **95%** of the original model's benchmark score. Hard requires **97%**. Medium must also reach the easy baseline, and hard must reach the medium baseline. Using available quota can mean a higher effective cost or a slightly lower score.
- The card's **本次改用** line and the launch arguments show this job's choice. The CLI returns it in `route` and `args`. A switch also includes the chart pick in `baseRoute` and an explanation in `cycleShift.reason`.
- To compare results, run the same `plan` twice, adding `--no-cycle-balance` the second time. For an individual batch item, set `"cycleBalance": false`. The sidebar switch saves the local `pricing.cycleBalance` setting across projects using that profile.

<details>
<summary>Calculation rules and the role of the five-hour limit</summary>

Pressure is estimated as **fraction of time left ÷ fraction of quota left**. A value near 1 means usage is on pace. Lower values indicate more headroom. In the example, Codex is near `(6.7 / 7) / 0.98 ≈ 0.98` and Antigravity is near `(2 / 7) / 0.86 ≈ 0.33`. Either row below can trigger a switch.

| Trigger | Requirements for the other subscription |
| --- | --- |
| Quota may go unused | Known reset countdown, at least 25% left, pressure at most 0.65 and at most 72% of the original pressure |
| Current pressure reaches 1.4 or remaining quota falls to 25% or less | At least 35% left and pressure at most 75% of the original pressure |

- Weekly and monthly windows are evaluated separately. Tighter limits govern when several apply. A window with an unknown reset time is treated as having a full cycle left. Earlier reservations in a batch are deducted first.
- With a long-term window present, an imminent five-hour reset alone does not trigger a switch. Short-term headroom below 5% triggers protection. The ordinary quota check runs first and, by default, excludes routes at **5% or less** even with scheduling off.
- Among qualifying candidates, lower pressure takes priority. For similar pressures, the planner favors maintaining or improving the score, then considers effective cost and time.

See [quota and reset timing](lib/pricing.mjs) and [model selection](lib/router.mjs) for the exact calculations.

</details>

## Install

Requires Orca 1.4.276 or later, a local Orca CLI, and Node.js 22 or later on the host PATH. [CodexBar](https://github.com/steipete/CodexBar) is optional.

**For the skill and CLI alone**, clone the repository and go straight to the skill linking commands below. Install the Orca sidebar plugin for charts and visual configuration.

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

1. Review the trusted worker, sidebar and workspace read access. Run the exact `--approve` command returned by Orca.
2. Open **Frontier Route** in the right sidebar and run the skill linking command under **接入**. For a local clone on macOS or Linux, you can also run the commands below from the repository root.
3. Start a new coordinator session in the target project and ask “Use $frontier-route to plan one medium coding task. Show the recommendation only.”

```sh
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skills/frontier-route" "$HOME/.agents/skills/"
```

Keep the full plugin directory together so the skill can load its CLI. Check the target of any existing skill with the same name. Update the link when the installation path changes. Once linked, you can run this example from any target project.

```sh
printf '%s\n' '[{"level":"medium","bench":"code"}]' | node "$HOME/.agents/skills/frontier-route/scripts/cli.mjs" batch
```

## Try it

Run these examples from the plugin root. Use `--project` to select the target project.

```sh
node cli.mjs scan --generic --source orca
node cli.mjs calibrate
node cli.mjs logs --limit 50
node cli.mjs plan --level easy --bench general --json
node cli.mjs plan --level medium --bench code --json
node cli.mjs plan --level hard --bench terminal --no-cycle-balance --exclude claude
node cli.mjs plan --spec-file task.md --json
printf '%s\n' 'Implement a simple interface' | node cli.mjs plan --spec-file - --json
node cli.mjs batch --file jobs.json
```

`--level` accepts `easy`, `medium` (alias `routine`), `hard`, or `direct`. `--project PATH` selects the directory whose `.frontier-route.json` applies (defaults to searching upward from cwd). `--cost-view` switches between `effective` (default), `scarcity`, and `api`. `--generic` uses only the shipped defaults. `--config PATH` replaces the user profile with another JSON file. `--source both` combines Orca and CodexBar by default; `orca` uses host data only; `codexbar` explicitly reads the system profile reported by CodexBar. `node cli.mjs calibrate --reset [--pool codex]` clears cached local calibration observations.

`batch` reads a JSON array from stdin by default. You can also specify `--stdin` or `--file -`. Use `--file jobs.json` for the same array stored in a file. A batch contains 1 to 32 items up to 128 KiB in total. Each job requires `level` and `bench`.

```sh
printf '%s\n' '[{"level":"easy","bench":"general"},{"level":"medium","bench":"terminal","exclude":["claude"]},{"level":"hard","bench":"code","agent":"codex"},{"level":"direct","bench":"general"}]' | node cli.mjs batch
```

The CLI writes the `plans` array to stdout in input order. Exit code 0 means completion. Code 2 means at least one job is on hold and all decisions are still available. For code 1, check stderr for the error.

- `direct` stays with the coordinator. `hold` preserves constraints for later review. For `worker`, pass `args` as separate arguments to `orca orchestration worker-start` with the task and workspace chosen by the coordinator.
- `agent`, `model`, and `effort` constrain the choice. Use a full gateway ID to pin a specific route. `exclude` skips specified agents. `minScore` requires measured data for that effort.
- Both `plan` and `start` take `--spec-file task.md` or `--spec-file -` (task text from stdin, up to 256 KiB). Explicit level and benchmark options take precedence. Only `start` with a `worker` decision launches a worker in the current local worktree and sends the original text once via stdin.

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
5. Order the three chart picks by both cost and score (`easy ≤ medium ≤ hard`). Use valid project pins from `.frontier-route.json` first and fall back within neighboring tier bounds when a pin becomes unavailable. Apply the cycle-aware scheduling rules above to determine the launch arguments for this job.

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
