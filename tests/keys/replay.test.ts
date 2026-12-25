/**
 * 任务 7：台次号合成规则版本化与重放一致性。
 */

import { describe, expect, it } from 'vitest';

import {
  alignOrNo,
  CASE_KEY_VERSIONS,
  DEFAULT_CASE_KEY_VERSION,
  orNoEquals,
  synthesizeOrNo,
} from '../../src/keys/case-key.js';

const input = { room: '3号手术间', start: '2024-03-05T08:30:00' };

describe('台次号合成与版本化重放', () => {
  it('同一输入重放两次得同一台次号', () => {
    const first = synthesizeOrNo(input);
    const second = synthesizeOrNo(input);
    expect(first.orNo).toBe(second.orNo);
    expect(first.orNo).toBe('OR2-OR3-20240305-0830-00');
    expect(first.version).toBe(DEFAULT_CASE_KEY_VERSION);
  });

  it('旧版本参数可回放出旧号，且版本升级后新号不同但可双向对齐', () => {
    const v1 = synthesizeOrNo(input, 'v1');
    const v2 = synthesizeOrNo(input, 'v2');
    expect(v1.orNo).toBe('OR-OR3-20240305-0830');
    expect(v2.orNo).toBe('OR2-OR3-20240305-0830-00');
    expect(v1.orNo).not.toBe(v2.orNo);
    // 历史判定记录按 v1 重放仍得 v1 号
    expect(synthesizeOrNo(input, 'v1').orNo).toBe(v1.orNo);
    for (const version of CASE_KEY_VERSIONS) {
      expect(alignOrNo(v1.orNo, input, version).orNo).toBe(synthesizeOrNo(input, version).orNo);
      expect(alignOrNo(v2.orNo, input, version).orNo).toBe(synthesizeOrNo(input, version).orNo);
    }
  });

  it('跨源台次号对齐：CSSD 异写与 HIS 合成号收敛到同一形式', () => {
    const his = synthesizeOrNo(input).orNo;
    const cssd = ' or2-or3-20240305-0830-00 ';
    expect(orNoEquals(his, cssd, input)).toBe(true);
    expect(alignOrNo('', input).orNo).toBe(his);
  });

  it('冲突台次号显式拒绝，不静默归一', () => {
    expect(() => alignOrNo('OR2-OR9-20240305-0830-00', input)).toThrow('OR_NO_ALIGN_CONFLICT');
    expect(() => synthesizeOrNo({ room: '', start: input.start })).toThrow('INVALID_ROOM');
    expect(() => synthesizeOrNo({ room: 'OR3', start: 'bad-date' })).toThrow('INVALID_OR_START');
  });
});
