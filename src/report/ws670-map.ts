/**
 * WS 670 数据元映射表（映射表驱动，可替换而不动代码）。
 *
 * 依据：`domain/corpus/records/wst312_2023_医院感染监测标准.txt` §6.3.6
 * 「使用医院感染信息化监测系统收集的资料至少应满足 WS 670 的要求」。
 * WS 670 分区与数据元编号原文未收录于 domain/，凡引其具体条款或编号处均为
 * **(经验推断 / 待官方 PDF 复核)**，不写进硬规则；换个统筹区版本只改表不改代码。
 *
 * 映射表结构：内部字段 → 数据元标识 → 分区 → 是否必填 → 取值来源（自动取数 / 人工填写）。
 * 加载时校验：必填数据元有且仅有一个来源；缺来源或重复来源即启动失败并点名。
 */

export const WS670_MAP_VERSION = 'ws670-map-v1';

export const WS670_SECTIONS = ['case_info', 'infection_info', 'operation_info', 'exposure_info'] as const;
export type Ws670Section = (typeof WS670_SECTIONS)[number];

export type Ws670SourceKind = 'auto' | 'manual';

export type Ws670MappingEntry = {
  /** 上报清单的逐条核对键（与 completeness.ts 的 linkId 一致）。 */
  linkId: string;
  /** 产品内部字段名。 */
  internalField: string;
  /** WS 670 数据元标识（经验推断 / 待官方 PDF 复核）。 */
  dataElementId: string;
  section: Ws670Section;
  required: boolean;
  /** 取值来源：自动取数或人工填写，二者互斥且有且仅有一个。 */
  source: Ws670SourceKind;
  /** 来源提示：去哪个系统补或由哪个岗位填写。 */
  sourceHint: string;
};

export type Ws670Map = {
  version: string;
  entries: readonly Ws670MappingEntry[];
  byLinkId: ReadonlyMap<string, Ws670MappingEntry>;
};

/**
 * 默认映射表（经验推断 / 待官方 PDF 复核）。
 * 分区仅作上报请求体分组，不宣称与官方 WS 670 分区编号一一对应。
 */
export const DEFAULT_WS670_MAP: readonly Ws670MappingEntry[] = [
  { linkId: 'case_no', internalField: 'caseNo', dataElementId: 'WS670-CASE-01', section: 'case_info', required: true, source: 'auto', sourceHint: 'HIS 只读视图' },
  { linkId: 'case_date', internalField: 'caseDate', dataElementId: 'WS670-CASE-02', section: 'case_info', required: true, source: 'auto', sourceHint: 'HIS 只读视图' },
  { linkId: 'infection_site_code', internalField: 'infectionSiteCode', dataElementId: 'WS670-INF-01', section: 'infection_info', required: true, source: 'auto', sourceHint: 'HIS 只读视图' },
  { linkId: 'pathogen', internalField: 'pathogen', dataElementId: 'WS670-INF-02', section: 'infection_info', required: true, source: 'auto', sourceHint: 'LIS 微生物接口' },
  { linkId: 'send_date', internalField: 'sendDate', dataElementId: 'WS670-INF-03', section: 'infection_info', required: true, source: 'auto', sourceHint: 'LIS 微生物接口' },
  { linkId: 'site_desc', internalField: 'siteDesc', dataElementId: 'WS670-INF-04', section: 'infection_info', required: false, source: 'manual', sourceHint: '院感专职人工填写' },
  { linkId: 'or_no', internalField: 'orNo', dataElementId: 'WS670-OP-01', section: 'operation_info', required: true, source: 'auto', sourceHint: 'HIS 只读视图' },
  { linkId: 'or_start', internalField: 'orStart', dataElementId: 'WS670-OP-02', section: 'operation_info', required: true, source: 'auto', sourceHint: 'HIS 只读视图' },
  { linkId: 'or_end', internalField: 'orEnd', dataElementId: 'WS670-OP-03', section: 'operation_info', required: true, source: 'auto', sourceHint: 'HIS 只读视图' },
  { linkId: 'surgery_code', internalField: 'surgeryCode', dataElementId: 'WS670-OP-04', section: 'operation_info', required: true, source: 'auto', sourceHint: 'HIS 只读视图' },
  { linkId: 'incision_type', internalField: 'incisionType', dataElementId: 'WS670-OP-05', section: 'operation_info', required: true, source: 'auto', sourceHint: 'HIS 手术记录' },
  { linkId: 'lot_no', internalField: 'lotNo', dataElementId: 'WS670-EXP-01', section: 'exposure_info', required: true, source: 'auto', sourceHint: 'CSSD 批次台账' },
  { linkId: 'sterilizer_id', internalField: 'sterilizerId', dataElementId: 'WS670-EXP-02', section: 'exposure_info', required: true, source: 'auto', sourceHint: 'CSSD 批次台账' },
  { linkId: 'sterilize_date', internalField: 'sterilizeDate', dataElementId: 'WS670-EXP-03', section: 'exposure_info', required: true, source: 'auto', sourceHint: 'CSSD 批次台账' },
  { linkId: 'issued_or_no', internalField: 'issuedOrNo', dataElementId: 'WS670-EXP-04', section: 'exposure_info', required: true, source: 'auto', sourceHint: 'CSSD 批次台账' },
  { linkId: 'issued_at', internalField: 'issuedAt', dataElementId: 'WS670-EXP-05', section: 'exposure_info', required: true, source: 'auto', sourceHint: 'CSSD 批次台账' },
  { linkId: 'same_lot_or_nos', internalField: 'sameLotOrNos', dataElementId: 'WS670-EXP-06', section: 'exposure_info', required: true, source: 'auto', sourceHint: 'R3 同批暴露面聚合' },
  { linkId: 'nurse_confirm', internalField: 'nurseConfirm', dataElementId: 'WS670-INF-05', section: 'infection_info', required: true, source: 'manual', sourceHint: '消毒供应室护士长逐条确认' },
];

/** 加载并校验映射表：任何必填数据元缺来源或重复来源都启动失败并点名。 */
export function loadWs670Map(
  entries: readonly Ws670MappingEntry[] = DEFAULT_WS670_MAP,
  version = WS670_MAP_VERSION
): Ws670Map {
  const problems: string[] = [];
  const byLinkId = new Map<string, Ws670MappingEntry>();
  const dataElementIds = new Set<string>();
  const internalFields = new Set<string>();

  for (const entry of entries) {
    if (byLinkId.has(entry.linkId)) {
      problems.push(`重复 linkId：${entry.linkId}`);
    }
    if (dataElementIds.has(entry.dataElementId)) {
      problems.push(`重复 dataElementId：${entry.dataElementId}`);
    }
    if (internalFields.has(entry.internalField)) {
      problems.push(`重复 internalField：${entry.internalField}`);
    }
    byLinkId.set(entry.linkId, entry);
    dataElementIds.add(entry.dataElementId);
    internalFields.add(entry.internalField);

    if (!WS670_SECTIONS.includes(entry.section)) {
      problems.push(`${entry.linkId} 分区非法：${entry.section}`);
    }
    if (entry.source !== 'auto' && entry.source !== 'manual') {
      problems.push(`${entry.linkId} 取值来源非法：${String(entry.source)}`);
    }
    if (entry.required && (entry.sourceHint ?? '').trim().length === 0) {
      problems.push(`${entry.linkId} 必填数据元缺来源提示`);
    }
    if (entry.source === 'manual' && (entry.sourceHint ?? '').trim().length === 0) {
      problems.push(`${entry.linkId} 人工填写项缺来源提示`);
    }
  }

  // 必填数据元有且仅有一个来源：此处每个 linkId 是唯一条目，来源为 auto|manual 单值；
  // 同时在映射表层面检查「同一 internalField 不被声明两次」。
  for (const entry of entries) {
    if (entry.required) {
      const declared = entries.filter((e) => e.internalField === entry.internalField);
      if (declared.length !== 1) {
        problems.push(`必填数据元 ${entry.dataElementId} 来源数 ${declared.length} ≠ 1`);
      }
    }
  }

  if (problems.length > 0) {
    throw new Error(`WS670_MAP_INVALID (${version}):\n${problems.join('\n')}`);
  }
  return { version, entries, byLinkId };
}

/** 将映射表版本写入上报记录，便于事后解释「当时按哪版口径报的」。 */
export function withMapVersion<T extends Record<string, unknown>>(
  record: T,
  map: Ws670Map
): T & { ws670_map_version: string } {
  return { ...record, ws670_map_version: map.version };
}
