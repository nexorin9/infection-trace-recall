/**
 * 台次号（or_no）合成规则与版本化。
 *
 * 为什么台次号要派生：HIS 手术操作记录里「手术间 + 手术开始时间」才是唯一事实，
 * 而不同厂商导出的台次号写法各不相同；CSSD 台账上的领用台次号又是另一套写法。
 * 本产品把 or_no 定为唯一派生键，规则带版本号并随 run 落库——
 * 否则换规则后，历史判定就再也回放出同一个台次号了。
 *
 * 机制同构说明（源产品 → 本产品）：源产品用 `Identifier{system,value}` 把业务对象
 * 绑定到外部系统并保留 system 版本语义（`packages/dosespot-core/src/pharmacy-utils.ts`）。
 * 本产品把 `system` 换成规则版本号，把 `value` 换成合成台次号。
 */

export type CaseKeyVersion = 'v1' | 'v2';
export const DEFAULT_CASE_KEY_VERSION: CaseKeyVersion = 'v2';
export const CASE_KEY_VERSIONS: readonly CaseKeyVersion[] = ['v1', 'v2'];

export type CaseKeyInput = {
  /** 手术间号，例 `OR-03`、`3号手术间`。 */
  room: string;
  /** 手术开始时间，ISO `YYYY-MM-DDTHH:mm[:ss]` 或 `YYYY-MM-DD HH:mm[:ss]`。 */
  start: string;
};

export type CaseKeyResult = {
  orNo: string;
  version: CaseKeyVersion;
  /** 归一化后的手术间号与开始时间，便于事后解释。 */
  room: string;
  startIso: string;
};

/** 把手术间号归一到紧凑大写形态（去空白、全角转半角）。 */
export function normalizeRoom(raw: string): string {
  const half = raw.replace(/[！-～]/gu, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
  const cleaned = half.replace(/号手术间|手术间|手术室/gu, '').replace(/\s+/gu, '').toUpperCase();
  if (cleaned.length === 0) {
    throw new Error('INVALID_ROOM: 手术间号为空');
  }
  // 纯数字手术间号补 OR 前缀，避免 `3号手术间` 与 `OR-03` 跨源写法分叉。
  return /^[0-9]+$/u.test(cleaned) ? `OR${cleaned}` : cleaned;
}

/** 把开始时间拆成日期、时、分、秒（缺秒按 00）。 */
export function parseStart(raw: string): { date: string; hhmm: string; ss: string } {
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?/u.exec(
    raw.trim()
  );
  if (!match) {
    throw new Error(`INVALID_OR_START: 手术开始时间不可解析：${raw}`);
  }
  const [, y, m, d, hh, mm, ss] = match;
  return { date: `${y}${m}${d}`, hhmm: `${hh}${mm}`, ss: ss ?? '00' };
}

/**
 * 按指定版本合成台次号。
 *
 * - `v1`：`OR-<手术间>-<YYYYMMDD>-<HHmm>`（历史口径，重放旧判定必须仍用此版）
 * - `v2`：`OR2-<手术间>-<YYYYMMDD>-<HHmm>-<ss>`（补入秒位，消除同间同分钟连台碰撞）
 */
export function synthesizeOrNo(
  input: CaseKeyInput,
  version: CaseKeyVersion = DEFAULT_CASE_KEY_VERSION
): CaseKeyResult {
  const room = normalizeRoom(input.room);
  const { date, hhmm, ss } = parseStart(input.start);
  const orNo =
    version === 'v1'
      ? `OR-${room}-${date}-${hhmm}`
      : `OR2-${room}-${date}-${hhmm}-${ss}`;
  return {
    orNo,
    version,
    room,
    startIso: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}:${ss}`,
  };
}

/**
 * 跨源台次号对齐：HIS 或 CSSD 给出的写法不一致时，按同一规则版本归一到同一形式。
 *
 * - 若入参已符合目标版本的规范形态，直接返回规范化结果；
 * - 若入参是另一版本或异写，但提供了 room + start，则按目标版本合成并校验原值非空；
 * - 若入参为空且提供了 room + start，则按目标版本合成。
 */
export function alignOrNo(
  raw: string,
  input: CaseKeyInput,
  version: CaseKeyVersion = DEFAULT_CASE_KEY_VERSION
): CaseKeyResult {
  const synthesized = synthesizeOrNo(input, version);
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return synthesized;
  }
  const normalizedRaw = trimmed.replace(/\s+/gu, '').toUpperCase();
  const canonical = synthesized.orNo.toUpperCase();
  if (normalizedRaw === canonical) {
    return synthesized;
  }
  // 异写来自另一版本或院内别的导出模板：只接受能明确映射到同一 room + start 的旧版本形态。
  for (const other of CASE_KEY_VERSIONS) {
    if (other === version) {
      continue;
    }
    if (normalizedRaw === synthesizeOrNo(input, other).orNo.toUpperCase()) {
      return synthesized;
    }
  }
  throw new Error(`OR_NO_ALIGN_CONFLICT: 台次号 ${raw} 与手术间+开始时间不一致`);
}

/** 两个跨源台次号是否指向同一台次（按指定版本对齐后比较）。 */
export function orNoEquals(
  a: string,
  b: string,
  input: CaseKeyInput,
  version: CaseKeyVersion = DEFAULT_CASE_KEY_VERSION
): boolean {
  return alignOrNo(a, input, version).orNo === alignOrNo(b, input, version).orNo;
}
