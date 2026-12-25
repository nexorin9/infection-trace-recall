/**
 * 任务 28：IM 指令注册表（四条指令 / 参数缺失 / 越权）。
 */

import { describe, expect, it } from 'vitest';

import { CommandRouter, defaultCommandSpecs, type CommandHandler, type CommandId } from '../../src/im/router.js';

function makeRouter(calls: string[] = []): CommandRouter {
  const handlers = Object.fromEntries(
    (['trace-case', 'confirm-recall', 'retry-report', 'daily-digest'] as CommandId[]).map((id) => [
      id,
      ((input) => {
        calls.push(`${id}:${input.param}`);
        return { handled: id, param: input.param };
      }) as CommandHandler,
    ])
  ) as Record<CommandId, CommandHandler>;
  return new CommandRouter(defaultCommandSpecs(handlers));
}

describe('IM 指令注册表', () => {
  it('四条指令各一条解析用例，参数与幂等键正确', () => {
    const calls: string[] = [];
    const router = makeRouter(calls);
    const cases = [
      { text: '追查 <CASE-001>', role: 'infection_officer' as const, command: 'trace-case', param: '<CASE-001>', key: 'trace:<CASE-001>' },
      { text: '逐条确认 <ITEM-01>', role: 'head_nurse' as const, command: 'confirm-recall', param: '<ITEM-01>', key: 'confirm:<ITEM-01>' },
      { text: '重投 <CASE-002>', role: 'ops' as const, command: 'retry-report', param: '<CASE-002>', key: 'retry:<CASE-002>' },
      { text: '日报', role: 'infection_officer' as const, command: 'daily-digest', param: '', key: 'digest:all' },
    ];
    for (const c of cases) {
      const result = router.dispatch({ text: c.text, role: c.role, actor: '<ACTOR>' });
      expect(result.ok, `${c.text} 应成功`).toBe(true);
      if (result.ok) {
        expect(result.command).toBe(c.command);
        expect(result.param).toBe(c.param);
        expect(result.idempotencyKey).toBe(c.key);
      }
    }
    expect(calls.length).toBe(4);
  });

  it('参数缺失回可操作提示而非静默', () => {
    const calls: string[] = [];
    const router = makeRouter(calls);
    for (const text of ['追查', '逐条确认', '重投   ']) {
      const result = router.dispatch({ text, role: 'infection_officer', actor: '<ACTOR>' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('PARAM_MISSING');
        expect(result.hint).toContain('用法');
      }
    }
    expect(calls).toEqual([]);
  });

  it('越权调用回拒并记审计', () => {
    const calls: string[] = [];
    const router = makeRouter(calls);
    const result = router.dispatch({ text: '逐条确认 <ITEM-01>', role: 'infection_officer', actor: '<ACTOR>' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('PERMISSION_DENIED');
      expect(result.hint).toContain('head_nurse');
    }
    expect(calls).toEqual([]);
    expect(router.getAudit().some((e) => e.code === 'PERMISSION_DENIED' && e.command === 'confirm-recall')).toBe(true);
  });

  it('未知指令给出可用指令清单', () => {
    const router = makeRouter();
    const result = router.dispatch({ text: '帮我查一下', role: 'ops', actor: '<ACTOR>' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('UNKNOWN_COMMAND');
      expect(result.hint).toContain('追查');
    }
  });
});
