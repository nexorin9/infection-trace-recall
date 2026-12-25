/**
 * 任务 41：幂等键存取与去重验证。
 * 三类核心用例：重复占用只成功一次 / 并发占用只成功一次 / TTL 清理不动终态记录。
 */

import { describe, expect, it } from 'vitest';

import { IdempotencyStore, makeIdempotencyKey } from '../../src/store/idempotency.js';
import { createStoreDb, migrate } from '../../src/store/schema.js';

function freshStore(): IdempotencyStore {
  const db = createStoreDb(':memory:');
  migrate(db);
  return new IdempotencyStore(db);
}

describe('store/idempotency 重复占用', () => {
  it('同 scope + 同 key 连占两次只有第一次执行业务写入', () => {
    const store = freshStore();
    let writes = 0;
    const first = store.claim('report', 'CASE-1|chain-v1', () => {
      writes += 1;
      return { receiptNo: 'R-001' };
    });
    const second = store.claim('report', 'CASE-1|chain-v1', () => {
      writes += 1;
      return { receiptNo: 'R-002' };
    });

    expect(first.acquired).toBe(true);
    expect(first.value).toEqual({ receiptNo: 'R-001' });
    expect(second.acquired).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.value).toBeUndefined();
    expect(writes).toBe(1);
    expect(store.list('report')).toHaveLength(1);
    expect(makeIdempotencyKey('report', 'CASE-1|chain-v1')).toBe('report:CASE-1|chain-v1');
  });

  it('不同 scope 同业务键互不冲突', () => {
    const store = freshStore();
    expect(store.claim('report', 'KEY-1', () => 'report').acquired).toBe(true);
    expect(store.claim('callback', 'KEY-1', () => 'callback').acquired).toBe(true);
    expect(store.claim('command', 'KEY-1', () => 'command').acquired).toBe(true);
    expect(store.list()).toHaveLength(3);
  });

  it('空键与未知作用域直接拒绝', () => {
    const store = freshStore();
    expect(() => store.claim('report', '   ', () => 1)).toThrow('EMPTY_IDEMPOTENCY_KEY');
    expect(() => store.claim('unknown' as 'report', 'K', () => 1)).toThrow('UNKNOWN_IDEMPOTENCY_SCOPE');
  });
});

describe('store/idempotency 并发与原子占用', () => {
  it('20 个并发触发同键只有一个占用者成功', async () => {
    const store = freshStore();
    let writes = 0;
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        Promise.resolve().then(() =>
          store.claim('callback', 'CB-20240301', () => {
            writes += 1;
            return i;
          })
        )
      )
    );
    expect(results.filter((r) => r.acquired)).toHaveLength(1);
    expect(results.filter((r) => r.duplicate)).toHaveLength(19);
    expect(writes).toBe(1);
    expect(store.list('callback')).toHaveLength(1);
  });

  it('占键与业务写入同事务：写入抛错则键不残留，重试可成功', () => {
    const store = freshStore();
    expect(() =>
      store.claim('report', 'CASE-2|v1', () => {
        throw new Error('OUTBOUND_FAILED');
      })
    ).toThrow('OUTBOUND_FAILED');
    expect(store.get('report', 'CASE-2|v1')).toBeUndefined();

    const retry = store.claim('report', 'CASE-2|v1', () => 'ok');
    expect(retry.acquired).toBe(true);
    expect(retry.value).toBe('ok');
    expect(store.list()).toHaveLength(1);
  });
});

describe('store/idempotency TTL 与终态保留', () => {
  it('TTL 清理删除过期非终态键，但不动终态上报记录的键', () => {
    const store = freshStore();
    const t0 = Date.parse('2024-03-01T00:00:00.000Z');
    const ttlMs = 1000;

    // 过期非终态键（回调/指令）
    expect(store.claim('callback', 'CB-OLD', () => 1, { nowMs: t0, ttlMs }).acquired).toBe(true);
    expect(store.claim('command', 'CMD-OLD', () => 1, { nowMs: t0, ttlMs }).acquired).toBe(true);
    // 过期但终态的上报键
    const reported = store.claim('report', 'CASE-TERMINAL|v1', () => 'R-9', {
      nowMs: t0,
      ttlMs,
      state: 'reported',
      terminal: true,
    });
    expect(reported.acquired).toBe(true);
    expect(reported.record.terminal).toBe(true);
    // 未过期的非终态上报键
    expect(store.claim('report', 'CASE-FRESH|v1', () => 'pending', { nowMs: t0, ttlMs: 60_000 }).acquired).toBe(true);

    const deleted = store.purgeExpired(t0 + 5_000);
    expect(deleted).toBe(2);

    const remain = store.list().map((r) => `${r.scope}:${r.key}`);
    expect(remain).toEqual(['report:CASE-FRESH|v1', 'report:CASE-TERMINAL|v1']);
    expect(store.get('report', 'CASE-TERMINAL|v1')?.state).toBe('reported');

    // 终态键即使再清理仍保留，且重复投递仍判重
    expect(store.purgeExpired(t0 + 365 * 24 * 60 * 60 * 1000)).toBe(1);
    expect(store.get('report', 'CASE-TERMINAL|v1')?.terminal).toBe(true);
    expect(store.claim('report', 'CASE-TERMINAL|v1', () => 'MUST_NOT_RUN').duplicate).toBe(true);
  });

  it('markTerminal 可将已占键升级为终态证据', () => {
    const store = freshStore();
    const t0 = Date.parse('2024-03-01T00:00:00.000Z');
    store.claim('report', 'CASE-UPGRADE|v1', () => 'R-1', { nowMs: t0, ttlMs: 1000 });
    store.markTerminal('report', 'CASE-UPGRADE|v1', 'reported');
    expect(store.purgeExpired(t0 + 10_000)).toBe(0);
    expect(store.get('report', 'CASE-UPGRADE|v1')?.terminal).toBe(true);
  });
});
