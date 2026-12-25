# 人工基线 benchmark：2 小时 → ≤30 秒

生成时间：2026-12-24T13:56:07.810Z　金标准：gold-70-v1　内核：kernel-v1　窗口口径：window-v2

## 口径说明

- **人工基线（角色估时，非现场秒表实测）**：院感岗位按院内真实步骤估时——翻纸质 CSSD 台账定位批号与灭菌器 4 分钟 + 三通电话（手术室 / 消毒供应室 / 院感科）核实台次与送检 5 分钟 + 手工核对观察窗与 WS 670 必填项并登记 3 分钟 = **12 分钟/例**（720 秒/例）；同 10 例合计 **120 分钟 = 2 小时**。
- **产品路径（本机实测）**：`trace-case` 指令解析 → `evaluateKernel` 判定 → 卡片 AST → CardBody 落地；单例逐次计时，5 轮重复取中位数总耗时。
- **口径边界（诚实标注）**：当前计时覆盖内存内判定与卡片渲染链路，不含真实院内 HIS / LIS / CSSD 网络与数据库 I/O（真实外部系统未实连）；因此加速比只反映判定自动化相对人工翻账与电话核实的量级，不等同于端到端含取数的生产时延。
- 样例：金标准 10 例（阳性 5 / 阴性 5），与金标准回归共用同一份 `tests/gold/cases.json`。

## 核心数字

| 指标 | 数值 | 口径 |
| --- | --- | --- |
| 人工基线 P50 | 720 秒/例（12 分钟） | 院感岗位步骤估时（非现场实测） |
| 人工基线 10 例合计 | 120 分钟（2 小时） | 12 分钟 × 10 例 |
| 产品 P50 | 0.0025 毫秒/例 | 10 例首次实测中位数 |
| 产品 P95 | 0.0171 毫秒/例 | 10 例首次实测 P95 |
| 产品 10 例合计 | 0.0359 毫秒（0 秒） | 5 轮中位数，≤ 30 秒 |
| 加速比（P50） | 288000000× | 人工基线 P50 ÷ 产品 P50 |
| 加速比（10 例合计） | 200557103× | 120 分钟 ÷ 产品 10 例合计 |
| 每条结论带原文锚点 | 10/10 | sourceFile:lineNo 可回放 |

## 同 10 例逐条对照

| 样例 | 类别 | 人工基线索引（秒） | 产品实测（毫秒） | 判定 | 命中规则 | 原文锚点 |
| --- | --- | --- | --- | --- | --- | --- |
| GLD-001 | positive | 720 | 0.37 | linked | R1+R2+R3 | <CSSD-LEDGER>:2 |
| GLD-002 | positive | 720 | 0.08 | linked | R1+R2+R3 | <CSSD-LEDGER>:3 |
| GLD-003 | positive | 720 | 0.04 | linked | R1+R2+R3 | <CSSD-LEDGER>:4 |
| GLD-004 | positive | 720 | 0.02 | linked | R1+R2+R3 | <CSSD-LEDGER>:5 |
| GLD-005 | positive | 720 | 0.07 | linked | R1+R2+R3 | <CSSD-LEDGER>:6 |
| GLD-031 | pathogen_missing | 720 | 0.02 | unlinked | R1 | <CSSD-LEDGER>:7 |
| GLD-032 | pathogen_missing | 720 | 0.03 | unlinked | R1 | <CSSD-LEDGER>:8 |
| GLD-033 | pathogen_missing | 720 | 0.02 | unlinked | R1 | <CSSD-LEDGER>:9 |
| GLD-034 | pathogen_missing | 720 | 0.05 | unlinked | R1 | <CSSD-LEDGER>:10 |
| GLD-035 | pathogen_missing | 720 | 0.03 | unlinked | R1 | <CSSD-LEDGER>:11 |

## 金标准混淆矩阵交叉引用

报告：`reports/gold-matrix.md` / `reports/gold-matrix.json`（`node scripts/gold-report.ts` 可重跑）。

precision=1.0000，recall=1.0000，拒判率=0.1714（12/70），误判=0。
门槛：precision ≥ 0.9、recall ≥ 0.85、拒判率 ∈ [0.1, 0.35]；回归全绿。

## 复现命令

```bash
npm run build
node scripts/gold-report.ts
node scripts/benchmark.ts
```
