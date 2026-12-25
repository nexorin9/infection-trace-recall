/**
 * 任务 36：WS 670 数据元映射表加载 / 校验 / 版本号落库。
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_WS670_MAP,
  loadWs670Map,
  WS670_MAP_VERSION,
  WS670_SECTIONS,
  withMapVersion,
  type Ws670MappingEntry,
} from '../../src/report/ws670-map.js';

describe('WS 670 数据元映射表', () => {
  it('加载默认映射表：四分区齐备、必填项均有且仅有一个来源', () => {
    const map = loadWs670Map();
    expect(map.version).toBe(WS670_MAP_VERSION);
    expect(map.entries.length).toBeGreaterThanOrEqual(16);
    expect(new Set(map.entries.map((e) => e.section))).toEqual(new Set(WS670_SECTIONS));
    expect(map.byLinkId.get('pathogen')?.dataElementId).toBe('WS670-INF-02');
    expect(map.byLinkId.get('nurse_confirm')?.source).toBe('manual');
    for (const entry of map.entries.filter((e) => e.required)) {
      expect(['auto', 'manual']).toContain(entry.source);
      expect(entry.sourceHint.length).toBeGreaterThan(0);
    }
  });

  it('必填数据元缺来源时启动失败并点名', () => {
    const broken = DEFAULT_WS670_MAP.map((entry) =>
      entry.linkId === 'pathogen' ? { ...entry, sourceHint: '' } : entry
    );
    expect(() => loadWs670Map(broken)).toThrow(/pathogen/u);
  });

  it('重复来源声明（同一内部字段两条）启动失败并点名', () => {
    const duplicate: Ws670MappingEntry = {
      ...(DEFAULT_WS670_MAP[0] as Ws670MappingEntry),
      linkId: 'case_no_dup',
      dataElementId: 'WS670-CASE-99',
    };
    expect(() => loadWs670Map([...DEFAULT_WS670_MAP, duplicate])).toThrow(/来源数 2/u);
  });

  it('映射表版本号随上报记录落库', () => {
    const map = loadWs670Map(DEFAULT_WS670_MAP, 'ws670-map-v2');
    const record = withMapVersion({ caseNo: '<CASE-M>', receiptNo: '<ACK-M>' }, map);
    expect(record.ws670_map_version).toBe('ws670-map-v2');
    expect(record.caseNo).toBe('<CASE-M>');
  });
});
