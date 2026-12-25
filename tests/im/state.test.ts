/**
 * 任务 32：卡片七态 + 加载/空/错三态 + 按钮重复点击闸门 + 令牌一致性。
 */

import { describe, expect, it } from 'vitest';

import { renderCard } from '../../src/im/card.js';
import {
  ActionSubmissionGuard,
  applyActionFeedback,
  assertSevenStatesImplemented,
  buildEmptyCard,
  buildErrorCard,
  buildLoadingCard,
  stateStyle,
} from '../../src/im/state.js';
import { theme, type StateKey } from '../../src/im/theme.js';

const SEVEN: readonly StateKey[] = [
  'default',
  'hover',
  'pressed',
  'focusVisible',
  'disabled',
  'loading',
  'emptyError',
];

describe('卡片七态与三态', () => {
  it('七态齐备，样式全部来自令牌且焦点可见样式非 none', () => {
    expect(theme.state).toEqual([...SEVEN]);
    expect(assertSevenStatesImplemented()).toBe(true);
    for (const state of SEVEN) {
      const style = stateStyle(state);
      expect(style.state).toBe(state);
      expect(style.color.length).toBeGreaterThan(0);
      expect(style.background.length).toBeGreaterThan(0);
      expect(style.focusRing).toBe(theme.color.ring);
      expect(style.offsetPx).toBe(state === 'pressed' ? 1 : 0);
    }
    expect(stateStyle('disabled').color).toBe(theme.color.textPlaceholder);
    expect(stateStyle('emptyError').color).toBe(theme.color.danger);
  });

  it('加载态：骨架块与进度文案，按钮禁用', () => {
    const ast = buildLoadingCard({ caseNo: '<CASE-S>', done: 2, total: 4 });
    expect(ast.header.subtitle).toContain('正在追查：已取回 2/4 节点');
    expect(ast.sections[0]?.fields?.some((f) => f.value.includes('░'))).toBe(true);
    expect(ast.actions[0]?.disabled).toBe(true);
    expect(renderCard(ast).header.status).toBe('tracing');
  });

  it('空态：明确结论与两个下一步动作，不留白屏', () => {
    const ast = buildEmptyCard({ caseNo: '<CASE-S>', missingSource: 'LIS 微生物结果未命中' });
    expect(ast.header.subtitle).toContain('本次未查到关联台次');
    expect(ast.sections[0]?.fields?.some((f) => f.value === 'LIS 微生物结果未命中')).toBe(true);
    expect(ast.actions.map((a) => a.label)).toEqual(['换病例号重查', '看日报漏报']);
    expect(ast.actions.filter((a) => a.kind === 'primary').length).toBe(1);
  });

  it('错态：点名来源与原因码，带重试动作', () => {
    const ast = buildErrorCard({
      caseNo: '<CASE-S>',
      node: 'LIS 微生物查询',
      reasonCode: 'SOURCE_UNAVAILABLE',
      missingSource: 'LIS 微生物接口',
      anchor: { sourceFile: '<LIS>', lineNo: 12 },
    });
    expect(ast.header.subtitle).toContain('LIS 微生物查询');
    expect(ast.header.subtitle).toContain('SOURCE_UNAVAILABLE');
    expect(ast.sections[0]?.fields?.some((f) => f.value === '<LIS>:12')).toBe(true);
    expect(ast.actions[0]?.id).toBe('retry');
  });

  it('操作反馈：提交中 → 已确认，按钮禁用且重复点击只提交一次', () => {
    const ast = buildEmptyCard({ caseNo: '<CASE-S>', missingSource: '<SRC>' });
    const guard = new ActionSubmissionGuard();
    const first = guard.trySubmit('confirm', '<KEY-1>');
    const second = guard.trySubmit('confirm', '<KEY-1>');
    expect(first).toBe(true);
    expect(second).toBe(false);
    const submitting = applyActionFeedback(ast, 'retrace', 'submitting');
    expect(submitting.actions[0]?.label).toBe('重查中');
    expect(submitting.actions[0]?.disabled).toBe(true);
    const errorAst = buildErrorCard({
      caseNo: '<CASE-S>',
      node: 'LIS 微生物查询',
      reasonCode: 'SOURCE_UNAVAILABLE',
      missingSource: 'LIS 微生物接口',
    });
    const retrySubmitting = applyActionFeedback(errorAst, 'retry', 'submitting');
    expect(retrySubmitting.actions[0]?.label).toBe('重投中');
    expect(retrySubmitting.actions[0]?.disabled).toBe(true);
    const done = applyActionFeedback(retrySubmitting, 'retry', 'done');
    expect(done.actions[0]?.label).toBe('已重投');
    expect(done.actions[0]?.disabled).toBe(true);
  });
});
