/**
 * 观察窗与三个时钟口径（手术时间 / 送检日期 / 灭菌日期），口径版本化随 run 落库。
 *
 * 机制同构说明：源产品主路径每一步都有时间语义（HL7 连接 sendAndWait 的超时、
 * Agent 的消息时序）；本产品把时间语义换成院内三种时钟。窗口换算错一条，
 * 整条链的召回率就崩，所以口径（窗口天数 + 边界 + 版本）必须显式可回放。
 */

export const TIMING_VERSIONS = ['window-v1', 'window-v2'] as const;
export type TimingVersion = (typeof TIMING_VERSIONS)[number];
export const DEFAULT_TIMING_VERSION: TimingVersion = 'window-v1';

export type TimingConfig = {
  version: TimingVersion;
  /** 观察窗天数（自手术结束起算）。 */
  windowDays: number;
  /** 边界口径：v1 左闭右开；v2 左闭右闭。 */
  boundary: 'leftClosedRightOpen' | 'leftClosedRightClosed';
};

export const DEFAULT_TIMING_CONFIG: TimingConfig = {
  version: DEFAULT_TIMING_VERSION,
  windowDays: 30,
  boundary: 'leftClosedRightOpen',
};

export type ClockInput = {
  orStart: string;
  orEnd: string;
  caseDate: string;
  sendDate: string;
  sterilizeDate: string;
};

export type WindowResult = {
  inWindow: boolean;
  version: TimingVersion;
  windowDays: number;
  /** 未满足的条件段，便于卡片说明「哪一段没过」。 */
  failures: string[];
};

const DAY_MS = 86400000;

/** 只取日期部分（忽略时分秒），ISO `YYYY-MM-DD` → UTC 毫秒。 */
export function dateOnlyMs(value: string): number | undefined {
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/u.exec(value.trim());
  if (!match) {
    return undefined;
  }
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * 判定三个时钟是否落在观察窗内：
 * - 感染日期 case_date ∈ [orStart, orEnd + windowDays]；
 * - 送检日期 send_date ∈ [orStart, orEnd + windowDays]；
 * - 灭菌日期 sterilizeDate 不得晚于手术开始（批次必须先于手术存在）。
 */
export function inObservationWindow(input: ClockInput, config: TimingConfig = DEFAULT_TIMING_CONFIG): WindowResult {
  const failures: string[] = [];
  const start = dateOnlyMs(input.orStart);
  const end = dateOnlyMs(input.orEnd);
  const caseDate = dateOnlyMs(input.caseDate);
  const sendDate = dateOnlyMs(input.sendDate);
  const sterilizeDate = dateOnlyMs(input.sterilizeDate);

  if (start === undefined || end === undefined || caseDate === undefined || sendDate === undefined) {
    failures.push('CLOCK_MISSING: 手术时间 / 感染日期 / 送检日期缺项');
    return { inWindow: false, version: config.version, windowDays: config.windowDays, failures };
  }
  const windowEnd = end + config.windowDays * DAY_MS;
  const isBeforeEnd = (value: number): boolean =>
    config.boundary === 'leftClosedRightOpen' ? value < windowEnd : value <= windowEnd;
  if (caseDate < start || !isBeforeEnd(caseDate)) {
    failures.push('CASE_DATE_OUT_OF_WINDOW: 感染日期不在观察窗内');
  }
  if (sendDate < start || !isBeforeEnd(sendDate)) {
    failures.push('SEND_DATE_OUT_OF_WINDOW: 送检日期不在观察窗内');
  }
  if (sterilizeDate !== undefined && sterilizeDate > start) {
    failures.push('STERILIZE_AFTER_SURGERY: 灭菌日期晚于手术开始');
  }
  return {
    inWindow: failures.length === 0,
    version: config.version,
    windowDays: config.windowDays,
    failures,
  };
}
