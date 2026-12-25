/**
 * 任务 23：run 事件链落库 + before 游标分页查询。
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  collectAllEvents,
  EventStore,
  EVENT_TYPES,
  isEventType,
  type EventType,
} from '../../src/trace/events.js';

const dirs: string[] = [];

function makeStore(): EventStore {
  const dir = mkdtempSync(join(tmpdir(), 'cf-events-'));
  dirs.push(dir);
  return new EventStore(join(dir, 'events.db'));
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('run 事件链落库与 before 游标分页', () => {
  it('八类事件各有写入用例，读回字段逐项一致', () => {
    const store = makeStore();
    const types: readonly EventType[] = EVENT_TYPES;
    expect(types.length).toBe(8);
    for (let i = 0; i < types.length; i++) {
      const type = types[i] as EventType;
      expect(isEventType(type)).toBe(true);
      const saved = store.append({
        runId: '<RUN-E>',
        at: `2026-12-24T10:00:0${i}.000Z`,
        type,
        node: '批次',
        actor: 'daemon',
        code: type === 'retry_count' ? 'SOURCE_UNAVAILABLE' : '',
        detail: `事件 ${type}`,
        retryCount: type === 'retry_count' ? 2 : 0,
      });
      expect(saved.seq).toBe(i + 1);
      expect(saved.type).toBe(type);
    }
    const read = store.query({ runId: '<RUN-E>', limit: 20, order: 'asc' });
    expect(read.events.map((e) => e.type)).toEqual([...types]);
    expect(read.events[4]?.retryCount).toBe(2);
    expect(read.events[4]?.code).toBe('SOURCE_UNAVAILABLE');
    expect(read.hasMore).toBe(false);
    expect(read.nextBefore).toBeNull();
    store.close();
  });

  it('写入 20 条事件后按 before 游标翻页，无重复无遗漏且顺序正确', () => {
    const store = makeStore();
    for (let i = 1; i <= 20; i++) {
      store.append({
        runId: '<RUN-20>',
        at: `2026-12-24T00:00:${String(i).padStart(2, '0')}.000Z`,
        type: 'fetch_request',
        node: '病例',
        actor: 'daemon',
        detail: `第 ${i} 条`,
      });
    }
    // 混入另一个 run 的事件，验证分页按 runId 隔离。
    store.append({
      runId: '<RUN-OTHER>',
      type: 'fetch_request',
      node: '病例',
      actor: 'daemon',
    });

    const seen: number[] = [];
    let before: string | undefined;
    let pages = 0;
    for (;;) {
      const page = store.query({ runId: '<RUN-20>', before, limit: 6 });
      pages++;
      expect(page.events.length).toBeLessThanOrEqual(6);
      seen.push(...page.events.map((e) => e.seq));
      if (!page.hasMore) {
        expect(page.nextBefore).toBeNull();
        break;
      }
      expect(page.nextBefore).not.toBeNull();
      before = page.nextBefore as string;
      expect(pages).toBeLessThan(10);
    }
    expect(pages).toBe(4);
    expect(new Set(seen).size).toBe(20);
    expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => 20 - i));
    expect(collectAllEvents(store, '<RUN-20>', 7).map((e) => e.seq)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1)
    );
    store.close();
  });

  it('非法游标与非法事件类型均被拒绝', () => {
    const store = makeStore();
    expect(() => store.query({ before: 'not-a-number' })).toThrow(/INVALID_CURSOR/u);
    expect(() =>
      store.append({ runId: '<RUN-X>', type: 'unknown_event' as EventType, node: '病例', actor: '' })
    ).toThrow(/UNKNOWN_EVENT_TYPE/u);
    store.close();
  });
});
