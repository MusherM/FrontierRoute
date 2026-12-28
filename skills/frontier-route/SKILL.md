---
name: frontier-route
description: Orca 本机协调器在试排或分派新 worker 前，用 CLI 结合项目档位、评测、折算价和订阅余量选择 agent、模型和思考档，返回 worker-start 参数。远程任务、继续已有 worker 和执行已分派任务时沿用 Orca 原生流程。
---

# Frontier Route

## 组织任务

遵循用户约束、项目规则及 Orca 原生编排流程。极小修改自己完成。有依赖、写入同一文件或争用设备的任务串行。将独立任务分批，先放有硬性要求的任务，再按优先级排序。每批按顺序预留额度，后面的任务可能改用其他订阅。

每项填写 `level` 和 `bench`，仅传路由参数。任务正文和工作区留给协调器。

- `level` 用 `easy`（经济）、`medium`（均衡，兼容 `routine`）或 `hard`（高分，适合复杂实现、跨模块排障、审查）。需要在批次中标记自己完成的任务用 `direct`。
- `bench` 在代码开发与审查时用 `code`，命令行和环境操作用 `terminal`，数学证明用 `reasoning`，其余用 `general`。
- 用户指定的 `agent`、`model`、`effort` 原样传入对应任务，保留网关完整 ID。按项目规则做额度预检，将跳过的 agent ID 放进各项 `exclude`。
- 自动档优先采用项目配置。需要对照 API 原价时传 `costView: "api"`，本次关闭周期余量调度传 `cycleBalance: false`。仅在明确要求沿用本机偏好时传 `mode: "rules"`。

## 从目标项目试排

在目标工作目录运行本技能目录下的 [scripts/cli.mjs](scripts/cli.mjs)。以下示例使用默认技能路径，其他安装位置按当前 SKILL.md 所在目录替换。CLI 从工作目录向上查找 `.frontier-route.json`，也可用 `--project` 指定项目根目录。

```sh
cli="$HOME/.agents/skills/frontier-route/scripts/cli.mjs"
printf '%s\n' '[{"level":"easy","bench":"code"},{"level":"medium","bench":"terminal","exclude":["claude"]},{"level":"hard","bench":"code","agent":"codex"}]' | node "$cli" batch
```

每次通过 stdin 传一个 JSON 数组（1 至 32 项，最多 128 KiB）。已有文件可用 `batch --file jobs.json`。单项试排可用 `plan --level medium --bench code --json`，需要从任务正文推断难度和类型时用 `plan --spec-file - --json`。

## 读取结果与分派

退出码 0 或 2 都要读取 stdout 的 JSON，2 表示存在暂缓项。退出码 1 时先检查 stderr 的错误信息。

1. 按输入顺序核对 `plans` 的 `decision`、`route` 和用户约束。出现 `cycleShift` 时，`baseRoute` 是图上推荐，`route` 是本次选择。按 `cycleShift.reason` 说明调整原因。若 `score` 为 null，说明该档缺测及实际选择依据。
2. `direct` 由协调器完成，`hold` 保留约束并说明缺少的条件。用户只要求试排时，报告结果后结束。
3. 对获准执行的 `worker` 项，将 `args` 中各参数逐项传给原生 `orca orchestration worker-start`，另附原任务说明和工作区。核对回执的状态、agent、模型和档位。回执不明时先核实原派发，避免重复启动。继续已有 worker 用原生 `send`。
