---
name: frontier-route
description: Orca 本机协调器在分派新 worker 前，比较模型与思考档、按订阅折算价与本机额度将简单/中等/困难任务分配到帕累托前沿三档代表点（优先遵守项目 .frontier-route.json）。返回 worker-start 选项。远程任务、继续已有 worker 和已收到 Task 与 Dispatch 的执行者沿用 Orca 原生流程。
---

# Frontier Route

仅用于本机 Orca 协调器。遵循用户要求、项目规则和 `orchestration` 的工作区、任务、消息与恢复流程。用户要求试排时，到第 4 步为止。

1. 简单修改自己完成。依赖、写入同一文件或争用设备的任务串行。其余独立任务组为一批，先排有硬性要求的任务，再按优先级排序。批内按顺序预留，共享额度的后续任务可能换池。
2. 执行项目规定的额度预检。每项传 `level`、`bench`：
   - 极小修改自己完成用 `direct`；
   - 简单任务用 `easy`（自动路由至前沿经济档，优先 `$0` 无限与低折算成本）；
   - 中等任务用 `medium`（兼容 `routine`，自动路由至前沿均衡档）；
   - 困难任务（复杂实现、跨模块排障、审查）用 `hard`（自动路由至前沿高分档）。
   - 代码开发及代码审查用 `code`，命令行和环境操作用 `terminal`，数学证明用 `reasoning`，其余用 `general`。
3. 调用 MCP 的 `frontier_plan`。用户指定的 `agent`、`model`、`effort` 均逐项传入。预检跳过的 agent 放进每项的 `exclude`。默认按固定用户侧帕累托前沿（`costView: "effective"`，无限额度为 `$0`、订阅按套餐先验与本机用量校准折算）严格有序（`简单 ≤ 中等 ≤ 困难`）分配三档；当前项目目录存在 `.frontier-route.json` 时严格锁定项目指定档（仅额度耗尽时自动回退）；未手动锁定的自动档默认结合「周期余量调度」（只参考周限额，5h 限额仅 `< 5%` 时触发借调）优先消耗临近周重置且余量富余的同水平订阅池。仅在需要对照原价或关闭周期调度时传 `costView: "api"` 或 `cycleBalance: false`。仅在用户或项目明确要求沿用既有组合时传 `mode: "rules"`。
4. 核对每项的 `decision` 与用户约束。缺测用 `score: null` 表示，向用户说明该选择依据指定值或本机偏好。费用列同时返回当前口径 `cost` 与原始 `apiCost` 供核对。对 `hold` 说明所缺条件并保留约束，`direct` 自己完成。与用户要求冲突时先核实。试排时直接报告结果。
5. 获准执行的 `worker` 项，将各自的 `args` 数组逐项交给原生 `orca orchestration worker-start`，保留任务说明和工作区。核对回执的状态、agent、模型、档位。回执不明时先核实原派发，避免重复启动。继续已有 worker 用原生 `send`。

```json
{"jobs":[{"level":"easy","bench":"code"},{"level":"medium","bench":"terminal","exclude":["claude"]},{"level":"hard","bench":"code","agent":"codex"}]}
```

MCP 不可用时，从此技能目录解析符号链接后向上两级，在包含 `cli.mjs` 的插件根目录运行 `node cli.mjs batch --file "$jobs"`。`$jobs` 是用 `mktemp` 创建的独立临时文件，只写上面 `jobs` 的数组值，用后清理。单项运行 `node cli.mjs plan --level medium --bench code --json`，校准核对运行 `node cli.mjs calibrate`。退出码 2 表示含有暂缓项，仍要读取 stdout 的 JSON。退出码 1 表示输入或查询出错。仅 `start` 会在当前工作区创建 worker，`connect` 和 `disconnect` 会更新本机 MCP 登记。
