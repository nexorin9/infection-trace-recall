/**
 * 三形态取数的统一内部结构 `CaseTraceBundle` 与 `SourcePort` 端口。
 *
 * 数据库视图 / 正式接口 / 文件投递三种院内形态字段形态各异，但进入追查内核前
 * 必须落到同一个结构，逐字段可比较——否则「同一份样例走三条路」根本无法验收。
 *
 * 不落患者可识别明细：只含 case_no / or_no / lot_no / specimen_no 等业务键与证据锚点，
 * 不含姓名 / 身份证号 / 住院号。
 */

import type { EvidenceAnchor } from '../keys/evidence.js';
import { makeFailedRow, type FailedRow } from './errors.js';

export type SourceId = 'his-sql' | 'lis-http' | 'cssd-drop';

export type CaseTraceBundle = {
  case_no: string;
  case_date: string;
  dept: string;
  surgery_name: string;
  surgery_code: string;
  incision_type: string;
  or_no: string;
  or_start: string;
  or_end: string;
  lot_no: string;
  sterilizer_id: string;
  sterilize_date: string;
  issued_or_no: string;
  issued_at: string;
  specimen_no: string;
  pathogen: string;
  send_date: string;
  report_date: string;
  site_desc: string;
  evidence: EvidenceAnchor[];
};

export const BUNDLE_FIELDS = [
  'case_no',
  'case_date',
  'dept',
  'surgery_name',
  'surgery_code',
  'incision_type',
  'or_no',
  'or_start',
  'or_end',
  'lot_no',
  'sterilizer_id',
  'sterilize_date',
  'issued_or_no',
  'issued_at',
  'specimen_no',
  'pathogen',
  'send_date',
  'report_date',
  'site_desc',
] as const;

export type BundleScalarField = (typeof BUNDLE_FIELDS)[number];

/** 创建一个所有标量字段均为空串的 bundle，避免各适配器漏字段。 */
export function emptyBundle(): CaseTraceBundle {
  const bundle = {} as CaseTraceBundle;
  for (const field of BUNDLE_FIELDS) {
    (bundle as unknown as Record<string, string>)[field] = '';
  }
  bundle.evidence = [];
  return bundle;
}

export type SourceFetchOptions = {
  /** 指定病例号或台次号；CSSD 投递源可按台次号过滤。 */
  caseNo?: string;
  /** 指定标本号；LIS 源按标本号取数。 */
  specimenNo?: string;
  /** 覆盖配置面取数目录/端点（测试替身用，生产走环境变量）。 */
  override?: string;
  /** 视图列名 / 列别名覆盖表。 */
  columnMap?: Record<string, string>;
};

export type SourceFetchResult = {
  source: SourceId;
  bundles: CaseTraceBundle[];
  failedRows: FailedRow[];
};

/** 三适配器共同实现的端口：只输出统一结构 + 失败行，不抛异常中断整批。 */
export interface SourcePort {
  readonly id: SourceId;
  fetch(options?: SourceFetchOptions): Promise<SourceFetchResult>;
}

/** 逐字段深比较（顺序不敏感的 evidence 按 sourceFile+lineNo+rawLine 排序后比较）。 */
export function bundlesEqual(a: CaseTraceBundle, b: CaseTraceBundle): boolean {
  for (const field of BUNDLE_FIELDS) {
    if (a[field] !== b[field]) {
      return false;
    }
  }
  const sortEvidence = (list: EvidenceAnchor[]) =>
    [...list]
      .map((e) => `${e.sourceFile}:${e.lineNo}:${e.rawLine}`)
      .sort();
  const ea = sortEvidence(a.evidence);
  const eb = sortEvidence(b.evidence);
  return ea.length === eb.length && ea.every((value, index) => value === eb[index]);
}

/** 必填字段清单（适配器按各自来源要求校验；缺一项落 FIELD_MISSING 失败行）。 */
export const BUNDLE_REQUIRED_FIELDS: readonly BundleScalarField[] = BUNDLE_FIELDS;

/** 统一必填字段检查：三适配器共用，保证「缺同一字段落同一错误码」。 */
export function missingBundleFields(bundle: CaseTraceBundle): BundleScalarField[] {
  return BUNDLE_REQUIRED_FIELDS.filter((field) => bundle[field].trim().length === 0);
}

/** 三适配器共用的统一齐备性闸门：缺必填字段落 FIELD_MISSING 失败行，不产出半截 bundle。 */
export function bundleCompletenessFailedRow(
  bundle: CaseTraceBundle,
  name: string
): FailedRow | undefined {
  const missing = missingBundleFields(bundle);
  if (missing.length === 0) {
    return undefined;
  }
  return makeFailedRow('FIELD_MISSING', bundle.case_no || name, name, `缺必填字段：${missing.join('、')}`);
}

const FIELD_ABSENCE_CODES = new Set(['FIELD_RENAMED', 'COLUMN_MISSING', 'KEY_INCOMPLETE']);

/**
 * 三适配器失败码到统一契约码的归一：
 * 视图列改名 / 台账缺列 / 三元键缺分量在「缺同一字段」语义下统一落 FIELD_MISSING；
 * 各适配器仍保留自己的细分码供运维排障（见各自测试）。
 */
export function unifyFetchResult(result: SourceFetchResult): SourceFetchResult {
  return {
    ...result,
    failedRows: result.failedRows.map((row) =>
      FIELD_ABSENCE_CODES.has(row.code)
        ? { ...row, code: 'FIELD_MISSING' as const, severity: 'error' as const }
        : row
    ),
  };
}
