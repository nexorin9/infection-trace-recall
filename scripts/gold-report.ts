#!/usr/bin/env node
/**
 * 任务 27：金标准对拍回归脚本（一条命令重跑并刷新两份报告）。
 *
 * `node scripts/gold-report.ts`
 * 从 tests/gold/cases.json 读取人工标注的 70 例，调用判定内核 v1 计算混淆矩阵，
 * 输出 reports/gold-matrix.json 与 reports/gold-matrix.md（均带生成时间与金标准版本号），
 * 并逐条落盘误判清单（case_id / 期望判定 / 实际判定 / 命中规则 / 依据原文锚点）。
 * 门槛不达标时以非零码退出，并点名不达标项。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_KERNEL = join(ROOT, 'dist', 'trace', 'kernel.js');
const GOLD_CASES = join(ROOT, 'tests', 'gold', 'cases.json');
const GOLD_INDEX = join(ROOT, 'tests', 'gold', 'index.ts');
const REPORT_DIR = join(ROOT, 'reports');

type KernelModule = {
  KERNEL_VERSION: string;
  THRESHOLDS: { precisionMin: number; recallMin: number; rejectRateMin: number; rejectRateMax: number };
  evaluateKernel: (inputs: unknown[]) => {
    version: string;
    timingVersion: string;
    decisions: Array<{
      id: string;
      verdict: 'linked' | 'reject' | 'unlinked';
      rule: string;
      reasonCode: string;
      basis: string;
      anchor: { sourceFile: string; lineNo: number };
      candidates: unknown[];
      exposure: unknown;
    }>;
  };
  computeConfusionMatrix: (
    decisions: unknown[],
    gold: Array<{ case_id: string; expected_verdict: 'linked' | 'reject' | 'unlinked'; is_negative: boolean; input: unknown }>
  ) => {
    total: number;
    tp: number;
    fp: number;
    fn: number;
    tn: number;
    precision: number;
    recall: number;
    rejectRate: number;
    rejectCount: number;
    misclassifications: Array<{
      case_id: string;
      expected_verdict: string;
      actual_verdict: string;
      rule: string;
      basis: string;
      anchor: { sourceFile: string; lineNo: number };
    }>;
  };
  checkThresholds: (metrics: unknown) => { passed: boolean; failures: string[] };
};

function ensureKernel(): void {
  if (!existsSync(DIST_KERNEL)) {
    execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
  }
}

export function goldVersion(): string {
  const source = readFileSync(GOLD_INDEX, 'utf8');
  const match = /export const GOLD_VERSION = '([^']+)'/u.exec(source);
  if (!match) {
    throw new Error('GOLD_VERSION_NOT_FOUND: tests/gold/index.ts');
  }
  return match[1] as string;
}

export async function runGoldComparison(): Promise<{
  generatedAt: string;
  goldVersion: string;
  kernelVersion: string;
  timingVersion: string;
  thresholds: KernelModule['THRESHOLDS'];
  metrics: ReturnType<KernelModule['computeConfusionMatrix']>;
  passed: boolean;
  failures: string[];
  jsonPath: string;
  mdPath: string;
}> {
  ensureKernel();
  const kernel = (await import(pathToFileURL(DIST_KERNEL).href)) as KernelModule;
  const cases = JSON.parse(readFileSync(GOLD_CASES, 'utf8')) as Array<{
    case_id: string;
    expected_verdict: 'linked' | 'reject' | 'unlinked';
    is_negative: boolean;
    input: unknown;
  }>;
  const run = kernel.evaluateKernel(cases.map((c) => c.input));
  const decisions = run.decisions.map((d, i) => ({ ...d, id: cases[i]?.case_id ?? d.id }));
  const metrics = kernel.computeConfusionMatrix(decisions, cases);
  const check = kernel.checkThresholds(metrics);
  const generatedAt = new Date().toISOString();
  const version = goldVersion();

  const report = {
    generatedAt,
    goldVersion: version,
    kernelVersion: kernel.KERNEL_VERSION,
    timingVersion: run.timingVersion,
    thresholds: kernel.THRESHOLDS,
    metrics,
    passed: check.passed,
    failures: check.failures,
    perCase: decisions.map((d, i) => ({
      case_id: cases[i]?.case_id ?? d.id,
      category: (cases[i] as unknown as Record<string, unknown>)?.category ?? '',
      expected_verdict: cases[i]?.expected_verdict ?? '',
      actual_verdict: d.verdict,
      rule: d.rule,
      reasonCode: d.reasonCode,
      basis: d.basis,
      anchor: d.anchor,
      candidates: d.candidates,
    })),
  };

  mkdirSync(REPORT_DIR, { recursive: true });
  const jsonPath = join(REPORT_DIR, 'gold-matrix.json');
  const mdPath = join(REPORT_DIR, 'gold-matrix.md');
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const lines = [
    '# 金标准对拍混淆矩阵',
    '',
    `- 生成时间：${generatedAt}`,
    `- 金标准版本：${version}（${metrics.total} 例，负样本 ${cases.filter((c) => c.is_negative).length} 例）`,
    `- 内核版本：${kernel.KERNEL_VERSION} · 观察窗口径 ${run.timingVersion}`,
    '',
    '## 三数门槛',
    '',
    '| 指标 | 实测 | 门槛 | 结论 |',
    '|------|------|------|------|',
    `| precision | ${metrics.precision.toFixed(4)} | ≥ ${kernel.THRESHOLDS.precisionMin} | ${metrics.precision >= kernel.THRESHOLDS.precisionMin ? '通过' : '不达标'} |`,
    `| recall | ${metrics.recall.toFixed(4)} | ≥ ${kernel.THRESHOLDS.recallMin} | ${metrics.recall >= kernel.THRESHOLDS.recallMin ? '通过' : '不达标'} |`,
    `| 拒判率 | ${metrics.rejectRate.toFixed(4)}（${metrics.rejectCount}/${metrics.total}） | [${kernel.THRESHOLDS.rejectRateMin}, ${kernel.THRESHOLDS.rejectRateMax}] | ${metrics.rejectRate >= kernel.THRESHOLDS.rejectRateMin && metrics.rejectRate <= kernel.THRESHOLDS.rejectRateMax ? '通过' : '不达标'} |`,
    '',
    `混淆矩阵：TP=${metrics.tp} FP=${metrics.fp} FN=${metrics.fn} TN=${metrics.tn}`,
    '',
    '## 逐条误判清单',
    '',
    ...(metrics.misclassifications.length === 0
      ? ['无误判（0 条）。']
      : [
          '| case_id | 期望判定 | 实际判定 | 命中规则 | 依据 | 原文锚点 |',
          '|---------|----------|----------|----------|------|----------|',
          ...metrics.misclassifications.map(
            (m) =>
              `| ${m.case_id} | ${m.expected_verdict} | ${m.actual_verdict} | ${m.rule} | ${m.basis} | ${m.anchor.sourceFile}:${m.anchor.lineNo} |`
          ),
        ]),
    '',
  ];
  writeFileSync(mdPath, lines.join('\n'), 'utf8');

  return {
    generatedAt,
    goldVersion: version,
    kernelVersion: kernel.KERNEL_VERSION,
    timingVersion: run.timingVersion,
    thresholds: kernel.THRESHOLDS,
    metrics,
    passed: check.passed,
    failures: check.failures,
    jsonPath,
    mdPath,
  };
}

if (process.argv[1] && import.meta.url === `file:///${resolve(process.argv[1]).replace(/\\/gu, '/').replace(/^\/+/u, '')}`) {
  const result = await runGoldComparison();
  console.log(
    `gold=${result.goldVersion} kernel=${result.kernelVersion} precision=${result.metrics.precision.toFixed(4)} recall=${result.metrics.recall.toFixed(4)} rejectRate=${result.metrics.rejectRate.toFixed(4)} misclassifications=${result.metrics.misclassifications.length}`
  );
  console.log(`reports: ${result.jsonPath}, ${result.mdPath}`);
  if (!result.passed) {
    console.error(`THRESHOLD_FAILED: ${result.failures.join('; ')}`);
    process.exitCode = 1;
  }
}
