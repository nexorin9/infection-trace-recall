/**
 * 任务 15：观察窗与三个时钟口径测试（窗口内 / 外 / 边界 / 缺时钟）。
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TIMING_CONFIG,
  inObservationWindow,
  type ClockInput,
  type TimingConfig,
} from '../../src/trace/timing.js';

const base: ClockInput = {
  orStart: '2024-03-05T08:30:00',
  orEnd: '2024-03-05T10:15:00',
  caseDate: '2024-03-07',
  sendDate: '2024-03-07',
  sterilizeDate: '2024-03-01',
};

describe('观察窗与三个时钟口径', () => {
  it('窗口内：三个时钟口径一致', () => {
    const r = inObservationWindow(base);
    expect(r.inWindow).toBe(true);
    expect(r.failures).toEqual([]);
    expect(r.version).toBe(DEFAULT_TIMING_CONFIG.version);
    expect(r.windowDays).toBe(30);
  });

  it('窗口外：感染日期与送检日期都超窗', () => {
    const r = inObservationWindow({ ...base, caseDate: '2024-05-01', sendDate: '2024-05-01' });
    expect(r.inWindow).toBe(false);
    expect(r.failures).toContain('CASE_DATE_OUT_OF_WINDOW: 感染日期不在观察窗内');
    expect(r.failures).toContain('SEND_DATE_OUT_OF_WINDOW: 送检日期不在观察窗内');
  });

  it('边界：v1 左闭右开拒绝恰好第 30 日，v2 左闭右闭接受', () => {
    const boundaryInput = { ...base, caseDate: '2024-04-04', sendDate: '2024-04-04' };
    const v1: TimingConfig = DEFAULT_TIMING_CONFIG;
    const v2: TimingConfig = { ...DEFAULT_TIMING_CONFIG, version: 'window-v2', boundary: 'leftClosedRightClosed' };
    expect(inObservationWindow(boundaryInput, v1).inWindow).toBe(false);
    expect(inObservationWindow(boundaryInput, v2).inWindow).toBe(true);
    expect(inObservationWindow(boundaryInput, v2).version).toBe('window-v2');
  });

  it('缺时钟：显式报 CLOCK_MISSING，不猜日期', () => {
    const r = inObservationWindow({ ...base, sendDate: '' });
    expect(r.inWindow).toBe(false);
    expect(r.failures[0]).toContain('CLOCK_MISSING');
  });

  it('灭菌日期晚于手术开始：违反先灭菌后手术，拒绝', () => {
    const r = inObservationWindow({ ...base, sterilizeDate: '2024-03-10' });
    expect(r.inWindow).toBe(false);
    expect(r.failures[0]).toContain('STERILIZE_AFTER_SURGERY');
  });
});
