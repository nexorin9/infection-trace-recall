/**
 * 任务 17：节点状态机合法/非法跃迁与撤回回退。
 */

import { describe, expect, it } from 'vitest';

import {
  classifyTraced,
  LEGAL_TRANSITIONS,
  NodeStateError,
  transition,
  type RunState,
} from '../../src/trace/node-state.js';

const at = '2024-03-07T00:00:00.000Z';

describe('run 状态机', () => {
  it('合法跃迁逐条通过：received → traced_* → awaiting_confirm → confirmed → reported → acknowledged', () => {
    for (const target of ['traced_partial', 'traced_all'] as const) {
      let audit = transition('received', 'tracing', [], { at });
      audit = transition('tracing', target, audit, { at });
      audit = transition(target, 'awaiting_confirm', audit, { at });
      audit = transition('awaiting_confirm', 'confirmed', audit, { at, allConfirmed: true });
      audit = transition('confirmed', 'reported', audit, { at });
      audit = transition('reported', 'acknowledged', audit, { at });
      expect(audit.length).toBe(6);
      expect(audit[5]?.action).toBe('advance');
    }
  });

  it('非法跃迁被拒并记审计：received 不能跳到 confirmed', () => {
    expect(() => transition('received', 'confirmed', [], { at })).toThrow(NodeStateError);
    try {
      transition('received', 'confirmed', [], { at });
    } catch (err) {
      const error = err as NodeStateError;
      expect(error.code).toBe('ILLEGAL_STATE_TRANSITION');
      expect(error.audit[0]?.action).toBe('reject');
      expect(error.audit[0]?.reason).toBe('ILLEGAL_STATE_TRANSITION');
    }
  });

  it('未确认不推进闸门：awaiting_confirm → confirmed 需 allConfirmed', () => {
    expect(() => transition('awaiting_confirm', 'confirmed', [], { at })).toThrow('NOT_ALL_CONFIRMED');
  });

  it('撤回回退到 awaiting_confirm 且必须写明原因并留审计', () => {
    expect(() => transition('confirmed', 'awaiting_confirm', [], { at })).toThrow('WITHDRAW_REASON_REQUIRED');
    const audit = transition('confirmed', 'awaiting_confirm', [], { at, reason: '护士长发现批号录错' });
    expect(audit[0]?.action).toBe('withdraw');
    expect(audit[0]?.to).toBe('awaiting_confirm');
    expect(audit[0]?.reason).toContain('批号录错');
    expect(LEGAL_TRANSITIONS.acknowledged).toContain('awaiting_confirm');
  });

  it('traced 部分/全部口径', () => {
    expect(classifyTraced(4, 4)).toBe('traced_all');
    expect(classifyTraced(4, 3)).toBe('traced_partial');
    expect(classifyTraced(0, 0)).toBe('traced_partial');
  });

  it('全部 8 个状态都有合法跃迁表，无空表', () => {
    const states: RunState[] = ['received', 'tracing', 'traced_partial', 'traced_all', 'awaiting_confirm', 'confirmed', 'reported', 'acknowledged'];
    for (const state of states) {
      expect(LEGAL_TRANSITIONS[state].length).toBeGreaterThan(0);
    }
  });
});
