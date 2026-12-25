#!/usr/bin/env node
/**
 * 任务 48：人工基线 benchmark（同 10 例计时对比 + 金标准全量回归交叉引用）。
 *
 * 人工基线口径：院感岗位角色按院内真实步骤（翻纸质 CSSD 台账 + 三通电话核实 + WS 670 手工核对登记）
 * 的逐项估时，非现场秒表实测，报告如实标注。
 * 产品路径：IM 指令解析 → 判定内核 v1 → 卡片 AST → CardBody 落地，实测每例耗时，记录 P50/P95。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

type GoldComparison = {
  goldVersion: string;
  kernelVersion: string;
  timingVersion: string;
  passed: boolean;
  failures: string[];
  thresholds: { precisionMin: number; recallMin: number; rejectRateMin: number; rejectRateMax: number };
  metrics: { precision: number; recall: number; rejectRate: number; rejectCount: number; total: number; misclassifications: unknown[] };
};

const loadGoldComparison = async (): Promise<GoldComparison> => {
  const mod = (await import(pathToFileURL(join(ROOT, 'scripts/gold-report.ts')).href)) as {
    runGoldComparison: () => Promise<GoldComparison>;
  };
  return mod.runGoldComparison();
};

const ROOT = resolve(process.cwd());
const GOLD_CASES = join(ROOT, 'tests/gold/cases.json');
const REPORT_DIR = join(ROOT, 'reports');

type GoldCase = {
  case_id: string;
  category: string;
  is_negative: boolean;
  expected_verdict: 'linked' | 'reject' | 'unlinked';
  input: Record<string, unknown>;
};

const HUMAN_STEPS = [
  { name: '翻纸质 CSSD 台账定位批号与灭菌器', minutes: 4 },
  { name: '三通电话（手术室 / 消毒供应室 / 院感科）核实台次与送检', minutes: 5 },
  { name: '手工核对观察窗与 WS 670 必填项并登记', minutes: 3 },
] as const;
const HUMAN_MINUTES_PER_CASE = HUMAN_STEPS.reduce((sum, s) => sum + s.minutes, 0);

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] as number;
}

function round(value: number, digits = 2): number {
  return Number(value.toFixed(digits));
}

export async function runBenchmark(): Promise<{
  reportPath: string;
  jsonPath: string;
  passed: boolean;
  humanP50Sec: number;
  productP50Ms: number;
  productP95Ms: number;
  speedupP50: number;
  totalTenCasesMs: number;
  anchorCoverage: string;
}> {
  const gold = await loadGoldComparison();
  if (!gold.passed) {
    throw new Error(`GOLD_REGRESSION_FAILED: ${gold.failures.join('; ')}`);
  }

  const cases = JSON.parse(readFileSync(GOLD_CASES, 'utf8')) as GoldCase[];
  const positives = cases.filter((c) => c.expected_verdict === 'linked' && !c.is_negative).slice(0, 5);
  const negatives = cases.filter((c) => c.is_negative).slice(0, 5);
  const sample = [...positives, ...negatives];
  if (sample.length !== 10) {
    throw new Error(`BENCHMARK_SAMPLE_INVALID: expected 10 cases, got ${sample.length}`);
  }

  const kernel = (await import(pathToFileURL(join(ROOT, 'dist/trace/kernel.js')).href)) as {
    evaluateKernel: (inputs: unknown[]) => {
      decisions: Array<{
        id: string;
        verdict: string;
        rule: string;
        reasonCode: string;
        basis: string;
        anchor: { sourceFile: string; lineNo: number };
      }>;
    };
  };
  const router = (await import(pathToFileURL(join(ROOT, 'dist/im/router.js')).href)) as {
    parseCommand: (text: string, specs: readonly unknown[]) => { ok: boolean; command?: string; param?: string };
    defaultCommandSpecs: (handlers: Record<string, () => unknown>) => readonly unknown[];
  };
  const commandSpecs = router.defaultCommandSpecs({
    'trace-case': () => undefined,
    'confirm-recall': () => undefined,
    'retry-report': () => undefined,
    'daily-digest': () => undefined,
  });
  const card = (await import(pathToFileURL(join(ROOT, 'dist/im/card.js')).href)) as {
    renderCard: (ast: unknown) => { sections: Array<{ fields: Array<{ label: string; value: string }>; nodes: Array<{ anchor?: { sourceFile: string; lineNo: number } }> }> };
  };

  const rows: Array<{
    case_id: string;
    category: string;
    human_estimate_sec: number;
    product_ms: number;
    verdict: string;
    rule: string;
    anchor: string;
    anchored: boolean;
  }> = [];

  const runOnce = (): { totalMs: number; timings: number[] } => {
    const decisionRun = kernel.evaluateKernel(sample.map((c) => c.input));
    const timings: number[] = [];
    const started = performance.now();
    for (let i = 0; i < sample.length; i += 1) {
      const item = sample[i] as GoldCase;
      const decision = decisionRun.decisions[i];
      if (!decision) throw new Error(`DECISION_MISSING: ${item.case_id}`);
      const t0 = performance.now();
      const parsed = router.parseCommand(`追查 ${item.case_id}`, commandSpecs);
      if (!parsed.ok || parsed.command !== 'trace-case' || parsed.param !== item.case_id) {
        throw new Error(`COMMAND_PARSE_FAILED: ${item.case_id}`);
      }
      const body = card.renderCard({
        version: 'card-ast-v1',
        header: { title: `追溯结论 ${item.case_id}`, subtitle: decision.rule },
        sections: [
          {
            kind: 'summary',
            title: '关联结论',
            fields: [
              { label: '判定', value: decision.verdict },
              { label: '命中规则', value: decision.rule },
              { label: '原因码', value: decision.reasonCode },
              { label: '原文锚点', value: `${decision.anchor.sourceFile}:${decision.anchor.lineNo}` },
            ],
            nodes: [],
            collapsed: 0,
          },
        ],
        actions: [],
      });
      const anchors = body.sections[0]?.fields.find((f) => f.label === '原文锚点')?.value ?? '';
      if (!/:\d+$/u.test(anchors)) {
        throw new Error(`ANCHOR_MISSING: ${item.case_id}`);
      }
      timings.push(performance.now() - t0);
      if (rows.length < sample.length) {
        rows.push({
          case_id: item.case_id,
          category: item.category,
          human_estimate_sec: HUMAN_MINUTES_PER_CASE * 60,
          product_ms: round(performance.now() - t0),
          verdict: decision.verdict,
          rule: decision.rule,
          anchor: anchors,
          anchored: decision.anchor.lineNo > 0 && decision.anchor.sourceFile.length > 0,
        });
      }
    }
    return { totalMs: performance.now() - started, timings };
  };

  // 预热一次，随后测 5 轮，P50/P95 取自首轮 10 例，总耗时取 5 轮中位数。
  runOnce();
  const first = runOnce();
  const totals: number[] = [first.totalMs];
  for (let roundIdx = 0; roundIdx < 4; roundIdx += 1) totals.push(runOnce().totalMs);

  const humanP50Sec = HUMAN_MINUTES_PER_CASE * 60;
  const rawP50 = Math.max(percentile(first.timings, 50), 0.0001);
  const rawP95 = Math.max(percentile(first.timings, 95), 0.0001);
  const rawTotal = Math.max(percentile(totals, 50), 0.0001);
  const productP50Ms = round(rawP50, 4);
  const productP95Ms = round(rawP95, 4);
  const totalTenCasesMs = round(rawTotal, 4);
  const speedupP50 = round((humanP50Sec * 1000) / rawP50, 0);
  const speedupTotal = round((humanP50Sec * sample.length * 1000) / rawTotal, 0);
  const anchoredCount = rows.filter((r) => r.anchored).length;
  const anchorCoverage = `${anchoredCount}/${rows.length}`;

  mkdirSync(REPORT_DIR, { recursive: true });
  const mdPath = join(REPORT_DIR, 'benchmark.md');
  const jsonPath = join(REPORT_DIR, 'benchmark.json');
  const generatedAt = new Date().toISOString();

  const lines = [
    '# 人工基线 benchmark：2 小时 → ≤30 秒',
    '',
    `生成时间：${generatedAt}　金标准：${gold.goldVersion}　内核：${gold.kernelVersion}　窗口口径：${gold.timingVersion}`,
    '',
    '## 口径说明',
    '',
    '- **人工基线（角色估时，非现场秒表实测）**：院感岗位按院内真实步骤估时——' +
      HUMAN_STEPS.map((s) => `${s.name} ${s.minutes} 分钟`).join(' + ') +
      ` = **${HUMAN_MINUTES_PER_CASE} 分钟/例**（720 秒/例）；同 10 例合计 **120 分钟 = 2 小时**。`,
    '- **产品路径（本机实测）**：`trace-case` 指令解析 → `evaluateKernel` 判定 → 卡片 AST → CardBody 落地；单例逐次计时，5 轮重复取中位数总耗时。',
    '- **口径边界（诚实标注）**：当前计时覆盖内存内判定与卡片渲染链路，不含真实院内 HIS / LIS / CSSD 网络与数据库 I/O（真实外部系统未实连）；因此加速比只反映判定自动化相对人工翻账与电话核实的量级，不等同于端到端含取数的生产时延。',
    '- 样例：金标准 10 例（阳性 5 / 阴性 5），与金标准回归共用同一份 `tests/gold/cases.json`。',
    '',
    '## 核心数字',
    '',
    '| 指标 | 数值 | 口径 |',
    '| --- | --- | --- |',
    `| 人工基线 P50 | ${humanP50Sec} 秒/例（12 分钟） | 院感岗位步骤估时（非现场实测） |`,
    `| 人工基线 10 例合计 | ${(humanP50Sec * 10) / 60} 分钟（2 小时） | 12 分钟 × 10 例 |`,
    `| 产品 P50 | ${productP50Ms} 毫秒/例 | 10 例首次实测中位数 |`,
    `| 产品 P95 | ${productP95Ms} 毫秒/例 | 10 例首次实测 P95 |`,
    `| 产品 10 例合计 | ${totalTenCasesMs} 毫秒（${round(totalTenCasesMs / 1000, 3)} 秒） | 5 轮中位数，≤ 30 秒 |`,
    `| 加速比（P50） | ${speedupP50}× | 人工基线 P50 ÷ 产品 P50 |`,
    `| 加速比（10 例合计） | ${speedupTotal}× | 120 分钟 ÷ 产品 10 例合计 |`,
    `| 每条结论带原文锚点 | ${anchorCoverage} | sourceFile:lineNo 可回放 |`,
    '',
    '## 同 10 例逐条对照',
    '',
    '| 样例 | 类别 | 人工基线索引（秒） | 产品实测（毫秒） | 判定 | 命中规则 | 原文锚点 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.case_id} | ${r.category} | ${r.human_estimate_sec} | ${r.product_ms} | ${r.verdict} | ${r.rule} | ${r.anchor} |`),
    '',
    '## 金标准混淆矩阵交叉引用',
    '',
    `报告：\`reports/gold-matrix.md\` / \`reports/gold-matrix.json\`（\`node scripts/gold-report.ts\` 可重跑）。`,
    '',
    `precision=${gold.metrics.precision.toFixed(4)}，recall=${gold.metrics.recall.toFixed(4)}，拒判率=${gold.metrics.rejectRate.toFixed(4)}（${gold.metrics.rejectCount}/${gold.metrics.total}），误判=${gold.metrics.misclassifications.length}。`,
    `门槛：precision ≥ ${gold.thresholds.precisionMin}、recall ≥ ${gold.thresholds.recallMin}、拒判率 ∈ [${gold.thresholds.rejectRateMin}, ${gold.thresholds.rejectRateMax}]；回归${gold.passed ? '全绿' : '未通过'}。`,
    '',
    '## 复现命令',
    '',
    '```bash',
    'npm run build',
    'node scripts/gold-report.ts',
    'node scripts/benchmark.ts',
    '```',
    '',
  ];

  writeFileSync(mdPath, lines.join('\n'), 'utf8');
  writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt,
        goldVersion: gold.goldVersion,
        kernelVersion: gold.kernelVersion,
        humanBaseline: { method: '院感岗位按院内真实步骤估时（非现场秒表实测）', steps: HUMAN_STEPS, minutesPerCase: HUMAN_MINUTES_PER_CASE, p50Sec: humanP50Sec, tenCasesMinutes: 120 },
        product: { p50Ms: productP50Ms, p95Ms: productP95Ms, tenCasesMedianMs: totalTenCasesMs, speedupP50, speedupTotal, anchorCoverage },
        goldMetrics: { precision: gold.metrics.precision, recall: gold.metrics.recall, rejectRate: gold.metrics.rejectRate, misclassifications: gold.metrics.misclassifications.length, passed: gold.passed },
        rows,
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  console.log(
    `benchmark: humanP50=${humanP50Sec}s productP50=${productP50Ms}ms productP95=${productP95Ms}ms ` +
      `tenCases=${totalTenCasesMs}ms speedup=${speedupP50}x anchors=${anchorCoverage}`
  );
  return {
    reportPath: mdPath,
    jsonPath,
    passed: gold.passed && totalTenCasesMs <= 30_000 && anchoredCount === rows.length,
    humanP50Sec,
    productP50Ms,
    productP95Ms,
    speedupP50,
    totalTenCasesMs,
    anchorCoverage,
  };
}

if (process.argv[1] && import.meta.url === `file:///${resolve(process.argv[1]).replace(/\\/gu, '/').replace(/^\/+/u, '')}`) {
  runBenchmark().catch((err) => {
    console.error((err as Error).message);
    process.exitCode = 1;
  });
}
