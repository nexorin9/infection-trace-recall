/**
 * 批次号 / 灭菌器编号 / 日期的归一化层。
 *
 * 为什么需要这一层：消毒供应室的批次台账里，同一个灭菌批次会被写成
 * `B20240301-001`、`B-2024-03-01-001`、`B20240301001`、`B240301-01`、`B20240301-1`
 * 等多种形态（Excel 导出会吃掉前导零、护士手写会加连字符、跨年简写会缩成两位年份）。
 * 不归一化就匹配，链路直接断；乱归一化会把两个不同的批次并成一个，召回面就全错了。
 *
 * 机制同构说明（源产品 → 本产品）：
 * 源产品的私有协议字节流解析器对非法字节序列「拒绝并告警」，而不是静默损坏
 * （`packages/agent/src/bytestream.ts`：非法序列走 `logger.warn` + `throw new Error`，
 * 不写成 U+FFFD 混进结果）。本产品把同一条纪律搬到批次台账：解析不出合法日期、
 * 长度异常、数字段含非数字成分，一律显式报错，不猜、不吞。
 */

/** 前导零处理策略。默认 `pad3`：`001` 与 `1` 收敛为 `001`，但 `0001` 保持 `0001` 不被截断。 */
export type LeadingZeroPolicy = 'pad3' | 'preserve' | 'strip';

/** 两位年份简写处理策略。默认 `expand-2000s`：`24030101` → `20240301`。 */
export type YearShorthandPolicy = 'expand-2000s' | 'none';

export type NormalizePolicy = {
  leadingZero: LeadingZeroPolicy;
  yearShorthand: YearShorthandPolicy;
};

export const DEFAULT_NORMALIZE_POLICY: NormalizePolicy = {
  leadingZero: 'pad3',
  yearShorthand: 'expand-2000s',
};

/** 具名策略：策略名随判定结果落库，便于事后解释「当时按哪版口径归一化」。 */
export const NORMALIZE_POLICIES: Record<string, NormalizePolicy> = {
  'pad3-2000s': { leadingZero: 'pad3', yearShorthand: 'expand-2000s' },
  'preserve-2000s': { leadingZero: 'preserve', yearShorthand: 'expand-2000s' },
  'strip-2000s': { leadingZero: 'strip', yearShorthand: 'expand-2000s' },
  'pad3-no-year-expand': { leadingZero: 'pad3', yearShorthand: 'none' },
};

export type NormalizePolicyName = keyof typeof NORMALIZE_POLICIES;

/** 按策略名解析策略；未知策略名显式报错而不是静默回落到默认。 */
export function resolveNormalizePolicy(name: string): NormalizePolicy {
  const policy = NORMALIZE_POLICIES[name];
  if (!policy) {
    throw new Error(`UNKNOWN_NORMALIZE_POLICY: ${name}`);
  }
  return policy;
}

export function normalizePolicyName(policy: NormalizePolicy): string {
  for (const [name, candidate] of Object.entries(NORMALIZE_POLICIES)) {
    if (
      candidate.leadingZero === policy.leadingZero &&
      candidate.yearShorthand === policy.yearShorthand
    ) {
      return name;
    }
  }
  throw new Error('UNKNOWN_NORMALIZE_POLICY: 自定义策略无可持久化名称');
}

/** 归一化过程记录：每一步做了什么变换都留痕，便于事后解释「为什么这两行被认成同一批」。 */
export type NormalizeResult = {
  raw: string;
  normalized: string;
  policy: NormalizePolicy;
  changes: string[];
  error?: string;
};

export type DateNormalizeResult = {
  raw: string;
  iso?: string;
  changes: string[];
  error?: string;
};

export const ERROR_INVALID_LOT_NO = 'INVALID_LOT_NO';
export const ERROR_INVALID_DATE = 'INVALID_DATE';

/** 全角字符转半角（含表意空格 U+3000）。Excel 从中文系统导出时常见全角数字。 */
export function toHalfWidth(input: string): { value: string; changed: boolean } {
  let out = '';
  let changed = false;
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x3000) {
      out += ' ';
      changed = true;
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
      changed = true;
    } else {
      out += ch;
    }
  }
  return { value: out, changed };
}

/** 去掉所有空白（含中间空白）。台账里批号常被写成 `B 20240301 001`。 */
function stripWhitespace(input: string): string {
  return input.replace(/\s+/gu, '');
}

/** 去掉分隔符：连字符、下划线、斜杠、反斜杠、点、占位尖括号。 */
function stripSeparators(input: string): string {
  return input.replace(/[-_/\\.<>]+/gu, '');
}

function isValidDateDigits(date: string, minYear = 1900, maxYear = 2100): boolean {
  if (!/^[0-9]{8}$/u.test(date)) {
    return false;
  }
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(4, 6));
  const day = Number(date.slice(6, 8));
  if (year < minYear || year > maxYear || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
  );
}

type ParsedLot = { prefix: string; date: string; seq: string; expandedYear: boolean };

/**
 * 在剥离分隔符后的批号里定位日期段。
 *
 * 前缀本身可能含数字（如 `LOTP01`、`B2`、`OR3`），所以不能假设「第一个数字即为日期起点」。
 * 扫描每个数字起点，找首个合法 8 位日期 + 1–4 位序号；前缀保留全部日期之前的字符，
 * 避免 `LOTP01-...` 与 `LOTP02-...` 归一化后碰撞。
 */
function parseCanonical(value: string, digitPositions: number[]): ParsedLot | undefined {
  for (const dateStart of digitPositions) {
    const seqStart = dateStart + 8;
    const date = value.slice(dateStart, seqStart);
    const seq = value.slice(seqStart);
    if (!/^[0-9]{1,4}$/u.test(seq) || !isValidDateDigits(date)) {
      continue;
    }
    return { prefix: value.slice(0, dateStart), date, seq, expandedYear: false };
  }
  return undefined;
}

/**
 * 简写形态：`前缀 + YYMMDD + 序号`，年份按 20xx 展开。
 * 例：`B24030101` → 日期 20240301，序号 01；`LOTP03-240302-002` → `LOTP03-20240302-002`。
 * 前缀本身可含数字，因此同样扫描全部数字起点，并要求年份落在 2000–2099。
 */
function parseShorthand(
  value: string,
  digitPositions: number[],
  policy: NormalizePolicy
): ParsedLot | undefined {
  if (policy.yearShorthand !== 'expand-2000s') {
    return undefined;
  }
  for (const dateStart of digitPositions) {
    const seqStart = dateStart + 6;
    const year = String(2000 + Number(value.slice(dateStart, dateStart + 2))).padStart(4, '0');
    const date = year + value.slice(dateStart + 2, dateStart + 6);
    const seq = value.slice(seqStart);
    if (!/^[0-9]{1,4}$/u.test(seq) || !isValidDateDigits(date, 2000, 2099)) {
      continue;
    }
    return { prefix: value.slice(0, dateStart), date, seq, expandedYear: true };
  }
  return undefined;
}

function applyLeadingZeroPolicy(seq: string, policy: NormalizePolicy, changes: string[]): string {
  if (policy.leadingZero === 'pad3') {
    if (seq.length < 3) {
      changes.push('pad-seq-zero');
      return seq.padStart(3, '0');
    }
    return seq;
  }
  if (policy.leadingZero === 'strip') {
    const stripped = seq.replace(/^0+(?=.)/u, '');
    if (stripped !== seq) {
      changes.push('strip-seq-zero');
    }
    return stripped;
  }
  return seq;
}

/**
 * 批次号归一化。
 *
 * 归一化是幂等的：`normalizeLotNo(normalizeLotNo(x))` 与 `normalizeLotNo(x)` 必须相等。
 * 这一点在任务 5 有专门断言，本层从实现上就要保证。
 */
export function normalizeLotNo(
  raw: string,
  policy: NormalizePolicy = DEFAULT_NORMALIZE_POLICY
): NormalizeResult {
  const changes: string[] = [];
  let value = raw;

  const trimmed = value.trim();
  if (trimmed !== value) {
    changes.push('trim');
    value = trimmed;
  }

  const half = toHalfWidth(value);
  if (half.changed) {
    changes.push('fullwidth-to-halfwidth');
    value = half.value;
  }

  const upper = value.toUpperCase();
  if (upper !== value) {
    changes.push('uppercase');
    value = upper;
  }

  const noSpace = stripWhitespace(value);
  if (noSpace !== value) {
    changes.push('remove-whitespace');
    value = noSpace;
  }

  const noSep = stripSeparators(value);
  if (noSep !== value) {
    changes.push('remove-separator');
    value = noSep;
  }

  if (value.length === 0) {
    return { raw, normalized: '', policy, changes, error: `${ERROR_INVALID_LOT_NO}: 批号为空` };
  }

  const digitPositions: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] as string;
    if (/^[0-9]$/u.test(ch)) {
      digitPositions.push(i);
    }
  }
  if (digitPositions.length === 0) {
    return {
      raw,
      normalized: '',
      policy,
      changes,
      error: `${ERROR_INVALID_LOT_NO}: 批号不含数字成分`,
    };
  }
  // 日期段之后只允许数字（序号），不允许夹杂字母。
  const lastDigit = digitPositions[digitPositions.length - 1] as number;
  const tail = value.slice(lastDigit + 1);
  if (tail.length > 0) {
    return {
      raw,
      normalized: '',
      policy,
      changes,
      error: `${ERROR_INVALID_LOT_NO}: 批号数字段含非数字成分`,
    };
  }

  let parsed = parseCanonical(value, digitPositions);
  if (!parsed) {
    parsed = parseShorthand(value, digitPositions, policy);
  }
  if (!parsed) {
    return {
      raw,
      normalized: '',
      policy,
      changes,
      error: `${ERROR_INVALID_LOT_NO}: 批号数字段长度或日期成分不可解析`,
    };
  }
  if (parsed.expandedYear) {
    changes.push('expand-year-shorthand');
  }

  const seq = applyLeadingZeroPolicy(parsed.seq, policy, changes);
  const normalized = `${parsed.prefix}-${parsed.date}-${seq}`;
  return { raw, normalized, policy, changes };
}

/** 灭菌器编号归一化：去空白、转半角、大写；保留连字符（`SSD-A01` 是设备台号的一部分）。 */
export function normalizeSterilizerId(raw: string): NormalizeResult {
  const changes: string[] = [];
  let value = raw.trim();
  if (value !== raw) {
    changes.push('trim');
  }
  const half = toHalfWidth(value);
  if (half.changed) {
    changes.push('fullwidth-to-halfwidth');
    value = half.value;
  }
  const upper = value.toUpperCase();
  if (upper !== value) {
    changes.push('uppercase');
    value = upper;
  }
  const noSpace = stripWhitespace(value);
  if (noSpace !== value) {
    changes.push('remove-whitespace');
    value = noSpace;
  }
  return { raw, normalized: value, policy: DEFAULT_NORMALIZE_POLICY, changes };
}

const TEXT_DATE_PATTERNS: RegExp[] = [
  /^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})$/u,
  /^([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日$/u,
  /^([0-9]{4})([0-9]{2})([0-9]{2})$/u,
];

/** Excel 日期序列号基准日（1899-12-30）。 */
const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);

/**
 * 日期归一化：支持 `2024-03-05` / `2024/03/05` / `2024年3月5日` / `20240305` /
 * `2024-03-05 09:12:00`（取日期部分）/ Excel 序列号。
 */
export function normalizeDate(raw: string): DateNormalizeResult {
  const changes: string[] = [];
  let value = raw.trim();
  if (value !== raw) {
    changes.push('trim');
  }
  const half = toHalfWidth(value);
  if (half.changed) {
    changes.push('fullwidth-to-halfwidth');
    value = half.value;
  }
  value = stripWhitespace(value);
  if (value !== raw.trim()) {
    changes.push('remove-whitespace');
  }

  if (value.length === 0) {
    return { raw, changes, error: `${ERROR_INVALID_DATE}: 日期为空` };
  }

  // 带时间的写法先截到日期部分。
  const datePart = value.split(/[T ]/u)[0] ?? value;
  if (datePart !== value) {
    changes.push('take-date-part');
  }

  for (const pattern of TEXT_DATE_PATTERNS) {
    const match = pattern.exec(datePart);
    if (match) {
      const year = match[1] ?? '';
      const month = match[2] ?? '';
      const day = match[3] ?? '';
      const iso = `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
      if (isValidDateDigits(`${year.padStart(4, '0')}${month.padStart(2, '0')}${day.padStart(2, '0')}`)) {
        return { raw, iso, changes };
      }
      return { raw, changes, error: `${ERROR_INVALID_DATE}: 日期不存在` };
    }
  }

  if (/^[0-9]{1,6}$/u.test(datePart)) {
    const serial = Number(datePart);
    if (serial >= 1 && serial <= 100000) {
      const ms = EXCEL_EPOCH_UTC + serial * 86400000;
      const dt = new Date(ms);
      const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
        dt.getUTCDate()
      ).padStart(2, '0')}`;
      changes.push('excel-serial');
      return { raw, iso, changes };
    }
  }

  return { raw, changes, error: `${ERROR_INVALID_DATE}: 日期格式不可解析` };
}
