#!/usr/bin/env node
/**
 * 任务 14：脚本化脱敏合成数据生成器（固定种子、零网络、可重复）。
 *
 * 用途：容量压测 / 月度增量入库 / 三形态等价性验证 / 脏形态鲁棒性。
 * 边界：产出物只进 tests/stress/，**不参与判定准确率**；准确率只认 tests/gold/ 的人工标注。
 * 禁止落 tests/gold/，也不编造易被误认为真实的住院号 / 批号 / 日期。
 */

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { encode } from 'iconv-lite';

const DEFAULT_SEED = 20240301;
const DEFAULT_LEDGER_ROWS = 100000;
const DEFAULT_OR_ROWS = 5000;
const EQUIVALENT_FACTS = 200;
const GENERATOR_VERSION = 'synthetic-v1';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function assertSafeOutDir(outDir: string): void {
  const normalized = resolve(outDir).replace(/\\/gu, '/');
  if (normalized.includes('/tests/gold')) {
    throw new Error('OUT_DIR_FORBIDDEN: 合成数据不得写入 tests/gold/');
  }
}

export type GeneratedFile = {
  path: string;
  lines: number;
  bytes: number;
  sha256: string;
};

export type GenerateOptions = {
  outDir: string;
  seed?: number;
  ledgerRows?: number;
  orRows?: number;
};

/** 生成全部合成数据并返回 manifest（不写任何网络请求）。 */
export function generateDataset(options: GenerateOptions): {
  files: GeneratedFile[];
  manifest: Record<string, unknown>;
} {
  assertSafeOutDir(options.outDir);
  const seed = options.seed ?? DEFAULT_SEED;
  const ledgerRows = options.ledgerRows ?? DEFAULT_LEDGER_ROWS;
  const orRows = options.orRows ?? DEFAULT_OR_ROWS;
  const random = mulberry32(seed);
  mkdirSync(options.outDir, { recursive: true });

  const files: GeneratedFile[] = [];
  const write = (name: string, content: string | Buffer, lines: number): void => {
    const buffer = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content;
    const target = join(options.outDir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, buffer);
    files.push({
      path: `tests/stress/${name}`,
      lines,
      bytes: buffer.length,
      sha256: sha256(buffer),
    });
  };

  // 主台账：100000 行级，固定种子可重跑；批号用占位前缀 <SYN-LOT>，非真实院内号。
  const header = '批号,灭菌器编号,灭菌日期,灭菌员,器械包名称,手术台次,领用时间';
  const ledgerLines: string[] = [header];
  for (let i = 1; i <= ledgerRows; i++) {
    const month = 1 + (i % 12);
    const day = 1 + (i % 28);
    const lot = `<SYN-LOT-${pad(month, 2)}${pad(day, 2)}-${pad(i, 6)}>`;
    const sterilizer = `SSD-${pad(1 + (i % 6), 2)}`;
    const orNo = `<SYN-OR-${pad(i, 6)}>`;
    // 前导零被吞的脏形态按固定比例出现（1/7），验证归一化收敛
    const writtenLot = i % 7 === 0 ? lot.replace(/-0*(\d+)>?$/, (_, seq: string) => `-${Number(seq)}>`) : lot;
    ledgerLines.push(
      `${writtenLot},${sterilizer},2024-${pad(month, 2)}-${pad(day, 2)},<SYN-OP>,${random() > 0.8 ? '骨科包' : '基础包'},${orNo},2024-${pad(month, 2)}-${pad(day, 2)}T08:00:00`
    );
  }
  write('ledger-100k.csv', `${ledgerLines.join('\n')}\n`, ledgerLines.length);

  // 台次与领用记录：数千条
  const orLines: string[] = ['or_no,room,start_time,surgery_code,incision_type,lot_no'];
  for (let i = 1; i <= orRows; i++) {
    orLines.push(
      `<SYN-OR-${pad(i, 6)}>,OR${pad(1 + (i % 20), 2)},2024-${pad(1 + (i % 12), 2)}-${pad(1 + (i % 28), 2)}T${pad(8 + (i % 8), 2)}:${pad(i % 60, 2)}:00,SYN-CODE-${i % 9},${i % 3 === 0 ? 'II' : 'I'},<SYN-LOT-${pad(i % 12 + 1, 2)}${pad(i % 28 + 1, 2)}-${pad(i, 6)}>`
    );
  }
  write('or-issues.csv', `${orLines.join('\n')}\n`, orLines.length);

  // 三形态等价的同一批业务事实（脱敏占位）
  const equivalent = Array.from({ length: EQUIVALENT_FACTS }, (_, index) => {
    const i = index + 1;
    return {
      case_no: `<SYN-CASE-${pad(i, 5)}>`,
      specimen_no: `<SYN-SPEC-${pad(i, 5)}>`,
      or_no: `<SYN-OR-${pad(i, 5)}>`,
      lot_no: `<SYN-LOT-${pad(i, 5)}>`,
      sterilizer_id: `SSD-${pad(1 + (i % 6), 2)}`,
      sterilize_date: `2024-${pad(1 + (i % 12), 2)}-${pad(1 + (i % 28), 2)}`,
      pathogen: i % 2 === 0 ? 'SYN-PATHOGEN-A' : 'SYN-PATHOGEN-B',
      form_variants: {
        his_sql: `SELECT * FROM V_HIS_SYN WHERE case_no = '<SYN-CASE-${pad(i, 5)}>'`,
        lis_http: `GET /api/v1/microbiology/<SYN-SPEC-${pad(i, 5)}>`,
        cssd_drop: `<SYN-LOT-${pad(i, 5)}>,SSD-${pad(1 + (i % 6), 2)},2024-${pad(1 + (i % 12), 2)}-${pad(1 + (i % 28), 2)},<SYN-OR-${pad(i, 5)}>`,
      },
    };
  });
  const equivalentJson = `${JSON.stringify(equivalent, null, 2)}\n`;
  write('bundle-equivalent.json', equivalentJson, equivalentJson.split('\n').length - 1);

  // 脏形态样本：多表头 / 合并续行 / GB18030 生僻字 / 前导零 / 重复批次号 / 截断行
  const dirtyLines = [
    '消毒供应室合成台账（非真实数据）',
    '导出日期：<SYN-DATE>',
    '批次级信息,批次级信息,批次级信息,领用信息',
    header,
    '<SYN-LOT-0301-000001>,SSD-A01,2024-03-01,郜某某,骨科包,<SYN-OR-000001>,2024-03-05T08:00:00',
    ',,,,,骨科包,<SYN-OR-000002>,2024-03-05T10:00:00',
    '<SYN-LOT-0301-1>,SSD-A01,2024-03-01,昝某某,骨科包,<SYN-OR-000003>,2024-03-05T11:00:00',
    '<SYN-LOT-0301-000001>,SSD-A01,2024-03-01,郜某某,骨科包,<SYN-OR-000004>,2024-03-05T12:00:00',
    '<SYN-LOT-0302-000005>,SSD-A02,"2024-03-02,冼某某,骨科包,<SYN-OR-000005>',
  ];
  write('dirty-ledger.csv', encode(`${dirtyLines.join('\n')}\n`, 'gb18030'), dirtyLines.length);

  const manifest = {
    generator_version: GENERATOR_VERSION,
    seed,
    params: { ledgerRows, orRows, equivalentFacts: EQUIVALENT_FACTS },
    generated_at: 'fixed-seed-no-wall-clock',
    note: '合成数据，不参与判定准确率；来源与边界见 docs/synthetic-data.md',
    files,
  };
  write('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, 0);
  return { files, manifest };
}

function main(): void {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const seedIndex = args.indexOf('--seed');
  const outDir = outIndex >= 0 ? (args[outIndex + 1] as string) : resolve('tests/stress');
  const seed = seedIndex >= 0 ? Number(args[seedIndex + 1]) : DEFAULT_SEED;
  const { files } = generateDataset({ outDir, seed });
  console.log(`合成数据生成完成：${outDir}`);
  for (const file of files) {
    console.log(`  ${file.path}  ${file.lines} 行  ${file.bytes} 字节  sha256=${file.sha256.slice(0, 12)}…`);
  }
}

if (process.argv[1] && import.meta.url === `file:///${resolve(process.argv[1]).replace(/\\/gu, '/')}`) {
  main();
}
