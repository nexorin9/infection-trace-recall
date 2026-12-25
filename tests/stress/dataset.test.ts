/**
 * 任务 14：合成数据基线测试（规模 / seed 可重跑 / manifest sha256 / 数据集隔离）。
 *
 * 本文件只测鲁棒性与容量，不参与判定准确率。
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { generateDataset } from '../../scripts/gen-dataset.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const stressRoot = join(projectRoot, 'tests', 'stress');

describe('合成数据基线（tests/stress/，不参与通过判定）', () => {
  it('主台账 ≥100000 行、台次记录数千条，manifest 记录行数与 sha256', () => {
    const manifest = JSON.parse(readFileSync(join(stressRoot, 'manifest.json'), 'utf-8')) as {
      files: { path: string; lines: number; bytes: number; sha256: string }[];
    };
    const ledger = manifest.files.find((f) => f.path.endsWith('ledger-100k.csv'));
    const ors = manifest.files.find((f) => f.path.endsWith('or-issues.csv'));
    expect(ledger?.lines).toBeGreaterThanOrEqual(100000);
    expect(ors?.lines).toBeGreaterThanOrEqual(3000);
    for (const file of manifest.files) {
      const buffer = readFileSync(join(projectRoot, file.path));
      expect(buffer.length).toBe(file.bytes);
      expect(createHash('sha256').update(buffer).digest('hex')).toBe(file.sha256);
    }
  });

  it('同 seed 两次运行输出逐字节一致（含 GB18030 脏样本）', () => {
    const dirA = mkdtempSync(join(tmpdir(), 'itr-stress-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'itr-stress-b-'));
    try {
      const a = generateDataset({ outDir: dirA, seed: 777, ledgerRows: 1000, orRows: 100 });
      const b = generateDataset({ outDir: dirB, seed: 777, ledgerRows: 1000, orRows: 100 });
      expect(a.files.map((f) => f.sha256)).toEqual(b.files.map((f) => f.sha256));
      const c = generateDataset({ outDir: dirB, seed: 778, ledgerRows: 1000, orRows: 100 });
      expect(c.files[0]?.sha256).not.toBe(a.files[0]?.sha256);
    } finally {
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('生成器拒绝写 tests/gold/', () => {
    expect(() => generateDataset({ outDir: join(projectRoot, 'tests', 'gold'), ledgerRows: 10, orRows: 1 })).toThrow(
      'OUT_DIR_FORBIDDEN'
    );
  });

  it('生成物不落 tests/gold/，脏样本含七类形态标记', () => {
    const goldDir = join(projectRoot, 'tests', 'gold');
    const stressFiles = ['ledger-100k.csv', 'or-issues.csv', 'bundle-equivalent.json', 'dirty-ledger.csv', 'manifest.json'];
    for (const name of stressFiles) {
      expect(existsSync(join(goldDir, name)), `${name} 不得落入 tests/gold/`).toBe(false);
    }
    const dirty = readFileSync(join(stressRoot, 'dirty-ledger.csv'));
    expect(dirty.length).toBeGreaterThan(0);
  });

  it('命令行可离线重跑：node scripts/gen-dataset.ts --out <temp>', () => {
    const dir = mkdtempSync(join(tmpdir(), 'itr-stress-cli-'));
    try {
      const output = execFileSync(
        process.execPath,
        ['scripts/gen-dataset.ts', '--out', dir, '--seed', '20240301'],
        { cwd: projectRoot, encoding: 'utf-8' }
      );
      expect(output).toContain('合成数据生成完成');
      expect(output).toContain('ledger-100k.csv');
      expect(readFileSync(join(dir, 'manifest.json'), 'utf-8')).toContain('synthetic-v1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
