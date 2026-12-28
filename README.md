中文：[README_zh.md](README_zh.md) · [Install in Orca](https://orca.dev/plugins/musherm/frontierroute) · [Try a batch](#try-it) · [Upgrade](#upgrade)

# ![Frontier Route](assets/cover.png)

Frontier Route helps you choose a model and reasoning effort for each local Orca task. Compare benchmark scores with estimated costs, pin choices per project, and use spare subscription quota before it resets.

The sidebar follows Orca’s language. Use the globe in the header to choose English or Simplified Chinese. The chart shows estimated costs in US dollars per task for General and per suite for Code, Terminal and Reasoning.

## Install

Use the Orca store or run the command below. You’ll need Orca 1.4.276+, the local Orca CLI and Node.js 22+ on your `PATH`. [CodexBar](https://github.com/steipete/CodexBar) is optional.

```sh
orca plugin install musherm.frontier-route --catalog community
```

1. Review the trusted worker, sidebar and workspace read access. If the CLI asks for approval, run the exact `--approve` command it prints.
2. Open **Frontier Route** and select **Setup** in the right sidebar. On macOS or Linux, run the displayed command to link the [`$frontier-route` skill](skills/frontier-route/SKILL.md).
3. Open a new coordinator session in the project you want to use and try this prompt.

> Use `$frontier-route` to plan one medium coding task. Show the recommendation only.

<details>
<summary>Install from GitHub or use just the skill and CLI</summary>

To install the sidebar from the latest GitHub version tag, run the following command and follow the same approval and linking steps.

```sh
orca plugin install MusherM/FrontierRoute
```

To use the skill and CLI directly from a clone, run these commands on macOS or Linux. Check the target of any existing skill with the same name first.

```sh
git clone https://github.com/MusherM/FrontierRoute.git
cd FrontierRoute
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skills/frontier-route" "$HOME/.agents/skills/"
```

Keep the full clone together. The skill loads the CLI from that directory. To add the sidebar from this clone, run the following commands in the repository root.

```sh
orca plugin inspect .
orca plugin install .
```

</details>

### Upgrade

**v0.5.0 replaces the v0.4.4 MCP tool with the skill and CLI.** Your project settings and local pricing and quota policies carry over. You can disconnect the old tool in the old sidebar’s **接入** tab before updating. The new version ignores the old registration.

For an existing GitHub installation, run the following command.

```sh
orca plugin update musherm.frontier-route
```

Open **Setup** to link the skill. If `~/.agents/skills/frontier-route` points to an older installation, update the link to the path shown there. Start a new coordinator session.

When migrating from the MCP tool `frontier_plan`, pass the `jobs` array directly to [`batch`](#try-it) without the surrounding object. Existing `batch --file` commands still work.

## Choose models for a project

In **Plan**, choose a benchmark for general work, coding, terminal tasks or reasoning. Hover over a point to see its model and reasoning effort. The Pareto frontier shows how much more you would pay to reach a higher score.

| Compare cost and score | Pin a model to a difficulty |
| --- | --- |
| ![Model costs and benchmark scores on the Pareto frontier](assets/frontier.png) | ![Project choices for easy, medium and hard tasks](assets/tiers.png) |

The chart marks up to three choices. **Easy** favors the lowest cost, including unlimited routes at `$0`. **Medium** balances score and cost. **Hard** favors the highest available score.

Select a tier card, then click an eligible point to save that choice to **`.frontier-route.json`** in the project root. The CLI reads it automatically. Reset a single tier or all three to return to automatic selection. If you use a gateway such as Pi, first assign it a quota source under **Quota**.

<details>
<summary>How the chart handles pricing and tier order</summary>

Each benchmark has a fixed frontier for the selected cost view. The left side separates `$0` routes from the logarithmic dollar scale. Use the chart menu to switch price views and hover over the help button for the formula and current multipliers.

- **Effective cost** (`effective`, default) starts unlimited routes at `$0`. For subscriptions, the conversion factor is `weekly fee ÷ weekly API-equivalent capacity × model multiplier`. Metered API budgets use the full list price or your configured discount.
- **API price** (`api`) uses the published API cost of each benchmark task or suite.

The chart, worker and router keep both cost and score in order (`easy ≤ medium ≤ hard`). Neighboring tiers can share a point. The chart dims points that would break the order. The worker saves the file atomically.

</details>

## Try it

After linking the skill, run this preview from any target project. It plans two jobs and prints the recommendations without launching workers.

```sh
cli="$HOME/.agents/skills/frontier-route/scripts/cli.mjs"
printf '%s\n' '[{"level":"medium","bench":"code"},{"level":"hard","bench":"terminal"}]' |
  node "$cli" batch
```

| See which subscription the job will use | Review the batch in the terminal |
| --- | --- |
| ![A job switches to a subscription with spare quota before reset](assets/quota.png) | ![CLI preview of an ordered batch of tasks](assets/batch.png) |

Read `plans` in input order. Each `worker` decision includes the agent, full model ID and reasoning effort in `route`, plus native launch arguments in `args`. A `direct` job stays with the coordinator. A `hold` job keeps its constraints until they can be met. See the [CLI reference](#cli-reference) for input formats and exit codes.

## When does cycle-aware scheduling switch models?

**If you have several subscriptions, this setting helps use quota before it resets and saves capacity on plans that are running low.** A reset is when the provider starts a new usage period and refreshes the allowance for that period.

The **Quota balancing** switch below the three tier cards is on by default. Turn it off to follow the chart. To keep just one tier fixed, pin that tier on the chart.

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

- A switch requires automatic mode and two different, available, metered subscriptions. It skips usable project pins, explicit `agent`, `model` or `effort` constraints, unlimited routes, pay-as-you-go API budgets and the **API price** view. Ordinary fallback for unavailable quota works independently.
- An easy or medium candidate must score at least **95%** of the original model's benchmark score. Hard requires **97%**. Medium must also reach the easy baseline, and hard must reach the medium baseline. Using available quota can mean a higher effective cost or a slightly lower score.
- The card's **This job uses** line and the launch arguments show this job's choice. The CLI returns it in `route` and `args`. A switch also includes the chart pick in `baseRoute` and an explanation in `cycleShift.reason`.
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

## CLI reference

Run these examples from the plugin root. Use `--project` to select the target project.

Help and terminal summaries follow the first nonempty value of `LC_ALL`, `LC_MESSAGES` and `LANG`. Try `LC_ALL=en_US.UTF-8 node cli.mjs --help` for English or `LC_ALL=zh_CN.UTF-8 node cli.mjs --help` for Chinese. Changing the language preserves JSON decisions, launch arguments and exit codes.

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

| Option | How it works |
| --- | --- |
| `--level` | Choose `easy`, `medium` (alias `routine`), `hard` or `direct`. |
| `--bench` | Choose `general`, `code`, `terminal` or `reasoning`. |
| `--project PATH` | Select a project root. By default the CLI searches upward from the current directory for `.frontier-route.json`. |
| `--cost-view` | Choose `effective` (default), `scarcity` or `api`. |
| `--generic` | Use only the bundled defaults. |
| `--config PATH` | Load a JSON file in place of the user profile. |
| `--source` | `both` (default) combines Orca and CodexBar. `orca` uses local Orca data. `codexbar` reads the system account reported by CodexBar. |

Use `node cli.mjs calibrate --reset [--pool codex]` to clear cached calibration observations.

`batch` reads a JSON array from stdin by default. You can also specify `--stdin` or `--file -`. Use `--file jobs.json` for the same array stored in a file. A batch contains 1 to 32 items up to 128 KiB in total. Each job requires `level` and `bench`.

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

The CLI writes the `plans` array to stdout in input order. Exit code 0 means completion. Code 2 means at least one job is on hold and all decisions are still available. For code 1, check stderr for the error.

- For a `worker` decision, pass `args` as separate arguments to `orca orchestration worker-start` with the task and workspace chosen by the coordinator.
- `agent`, `model`, and `effort` constrain the choice. Use a full gateway ID to pin a specific route. `exclude` skips specified agents. `minScore` requires measured data for that effort.
- Both `plan` and `start` take `--spec-file task.md` or `--spec-file -` (task text from stdin, up to 256 KiB). Explicit level and benchmark options take precedence. Only `start` with a `worker` decision launches a worker in the current local worktree and sends the original text once via stdin.

## Quotas, subscription pricing and calibration

Native Codex and Claude Code use their own subscription windows. Antigravity tracks Gemini separately from third-party models. Scoped Claude family windows apply alongside shared windows. Each route uses its tightest applicable window. Subscription snapshots expire after 10 minutes or at reset.

In **Quota**, assign a quota source to API gateways such as Pi before using them for automatic routing. The planner resolves bindings in this order.

1. Exact `agent/model`
2. Longest matching `agent/provider/*` prefix
3. Agent ID
4. Native detection

Use `unlimited` for a route with no usage limit or usage API. The effective cost defaults to `$0`. In **Quota**, set a percentage of the API list price per agent, gateway prefix or model. For example, use `100%` for full price, `30%` for a discounted gateway or `0%` for a free route. The sidebar saves these factors under `pricing.scopes`.

<details>
<summary>How plan prices adapt to local usage</summary>

1. **Bundled estimates.** [data/pricing.json](data/pricing.json) contains plan fees, estimated weekly API-equivalent capacities and model multipliers for Codex, Claude, Antigravity (separate Gemini and third-party pools) and MiniMax. Frontier Route detects plan tiers such as Codex `pro` and `plus` from `orca account list` and CodexBar. If CodexBar is unavailable, it uses the bundled estimates and shows a hint in the sidebar.
2. **Local calibration.** With CodexBar installed, Frontier Route reads daily API-equivalent spend from `codexbar cost --days 7 --format json` and discards project paths and session details in memory. It compares the totals with changes in weekly quota usage and saves observations in `~/.config/frontier-route/calibration.json`. Bayesian smoothing blends these observations with the estimates to limit fluctuations at low usage and reflect sustained changes in cache hit rates or provider limits.
3. **Manual adjustments.** The **Quota** tab and `policy.json` let you adjust the plan, monthly fee, weekly capacity and price factors. You can set a company-paid subscription to `0%` or a discounted gateway to `30%`. Profile settings also support model multipliers.

</details>

<details>
<summary>Configure a shared API budget, balances and price overrides</summary>

This `policy.json` example combines an unlimited route, a shared API budget and custom plan pricing.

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

A local billing tool can update `balances.json` atomically alongside `policy.json`. Set `updatedAt` to the time of each reading.

```json
{"version":1,"balances":{"team":{"unit":"USD","remaining":25,"updatedAt":"2026-12-01T10:00:00Z"}}}
```

| `feed` | Data used |
|---|---|
| `manual` | Set remaining balance in the sidebar. JSON profiles provide `remaining`, `updatedAt`, and optional `resetAt`. |
| `file` | Reads matching named entry from `balances.json`. |
| `orca:deepseek` | Reads prepaid balance of the explicitly linked DeepSeek account in `USD` or `CNY`. |
| `codexbar:provider-id` | Reads `credits.remaining` when CodexBar reports one matching provider with exact unit match. |

Units are `USD`, `CNY`, `credits`, `requests`, or `tokens`. Default reserve is 5%. Each subscription choice reserves 5 percentage points for later tasks in the same batch. API budgets reserve `100 × perJob / limit` points.

</details>

## Model selection

1. Scan local `agent installed` and `agent models`, matching the final ID segment strictly against [data/bench.json](data/bench.json). Verified aliases map `agent/model-id` to canonical benchmark names.
2. Convert each route's benchmark API cost into `effectiveCost` and `scarcityCost`, and evaluate quota availability.
3. For identical `(model, effort)`, prefer native dedicated harnesses (`codex` for GPT, `claude` for Claude, `dsh` for DeepSeek, `antigravity` for Gemini) whenever the native route has usable subscription/unlimited quota or comparable cost. A non-native gateway takes over when the native route lacks quota, or competes when the native route burns pay-as-you-go API cash while the gateway is strictly cheaper (such as `$0` unlimited).
4. Filter eligible routes by `score >= floor` and compute the 2D `(cost, score)` Pareto frontier. A `$0` unlimited model anchors the left edge and dominates any paid model at equal or lower score. Keep at most three representatives. These are economy (lowest cost, including `$0`), balanced (lowest cost reaching `qualityRatio`, or maximum normalized lift over `log1p` cost), and quality (highest score).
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
