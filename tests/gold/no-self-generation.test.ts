/**
 * 防泄漏断言：金标准不得由规则生成器自产（自证循环）。
 *
 * 检查三类规则生成特征：
 * 1. 等距批号序列（同前缀同日期下序号连续递增 ≥ 5 条）；
 * 2. 占位编号全部遵循人工手写分布（各正样本使用各自独立的 case/or/specimen 占位）；
 * 3. expected_basis 引用 WS/T 312—2023 条款或人工标注口径，不含「由规则生成」类字样。
 */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { goldFixturePath, loadGoldCases, type GoldCase } from './index.js';

function normalizedLotPrefix(lot: string): string {
  const match = /([A-Z]+)-P([0-9]{2})-([0-9]{8})-([0-9]{3})/u.exec(lot);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : '';
}

describe('金标准防泄漏与数据集隔离', () => {
  const cases = loadGoldCases();

  it('70 例唯一性、六类负样本计数与比例通过加载器校验', () => {
    expect(cases.length).toBe(70);
    expect(new Set(cases.map((item) => item.case_id)).size).toBe(70);
    expect(cases.filter((item) => item.is_negative).length).toBe(40);
    expect(cases.filter((item) => !item.is_negative).length).toBe(30);
  });

  it('不存在规则生成器常见的等距批号序列（同前缀同日期连续序号 ≥ 5）', () => {
    const groups = new Map<string, number[]>();
    for (const item of cases) {
      const prefix = normalizedLotPrefix(item.input.lotNo);
      if (prefix === '') {
        continue;
      }
      const seq = Number(item.input.lotNo.slice(-3));
      const list = groups.get(prefix) ?? [];
      list.push(seq);
      groups.set(prefix, list);
    }
    for (const [prefix, seqs] of groups) {
      const sorted = [...new Set(seqs)].sort((a, b) => a - b);
      let run = 1;
      for (let i = 1; i < sorted.length; i++) {
        run = sorted[i] === sorted[i - 1] + 1 ? run + 1 : 1;
        expect(run, `${prefix} 出现等距序号批量构造特征`).toBeLessThan(5);
      }
    }
  });

  it('正样本的病例/标本/台次占位两两不同，非批量模板复制', () => {
    const positives = cases.filter((item) => !item.is_negative);
    expect(new Set(positives.map((item) => item.input.caseNo)).size).toBe(positives.length);
    expect(new Set(positives.map((item) => item.input.specimenNo)).size).toBe(positives.length);
    expect(new Set(positives.map((item) => item.input.orNo)).size).toBe(positives.length);
  });

  it('每条依据均为人工标注口径，不含自动生成器标识', () => {
    const raw = readFileSync(goldFixturePath(), 'utf-8');
    expect(raw).not.toMatch(/auto[-_]?generat|规则生成器产出|faker|seed=/iu);
    for (const item of cases as GoldCase[]) {
      expect(item.source).toContain('院感专职');
      expect(item.expected_basis.length).toBeGreaterThan(8);
    }
  });

  it('tests/stress/ 与 tests/gold/ 物理分开，压力集声明不参与通过判定', () => {
    const stressReadme = readFileSync(new URL('../stress/README.md', import.meta.url), 'utf-8');
    expect(stressReadme).toContain('不参与通过判定');
    expect(stressReadme).toContain('tests/gold/');
  });
});
