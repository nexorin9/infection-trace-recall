/**
 * R4 必填数据元齐备性校验（缺一项就拒写，并逐条列缺项）。
 *
 * 改写源产品 `packages/health-gorilla-core/src/aoe.ts` 的
 * getMissingRequiredQuestionnaireItems（逐 linkId 查缺）：本产品在上报前查 WS 670 必填数据元，
 * 缺项逐条列出（linkId / 中文字段名 / 取值来源提示）并拒写。
 * 拒写不等于失败——院感专职要看到「还差哪几项」才能去补。
 */

import { loadWs670Map, type Ws670Map, type Ws670MappingEntry } from './ws670-map.js';

export const FIELD_LABELS: Record<string, string> = {
  case_no: '病例号',
  case_date: '病例登记日期',
  infection_site_code: '感染部位编码',
  pathogen: '病原体名称',
  send_date: '标本送检日期',
  site_desc: '感染部位描述',
  or_no: '手术台次号',
  or_start: '手术开始时间',
  or_end: '手术结束时间',
  surgery_code: '手术部位编码',
  incision_type: '切口类型',
  lot_no: '灭菌批号',
  sterilizer_id: '灭菌器编号',
  sterilize_date: '灭菌日期',
  issued_or_no: '领用台次号',
  issued_at: '领用时间',
  same_lot_or_nos: '同批暴露台次集合',
  nurse_confirm: '护士长逐条确认',
};

export type MissingItem = {
  linkId: string;
  label: string;
  dataElementId: string;
  source: Ws670MappingEntry['source'];
  sourceHint: string;
};

export type CompletenessResult = {
  ok: boolean;
  checked: number;
  missing: MissingItem[];
};

function isPresent(value: unknown): boolean {
  if (value === undefined || value === null || value === false) {
    return false;
  }
  if (typeof value === 'string') {
    return value.trim().length > 0;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return true;
}

/** 按 linkId 逐条查必填项；缺项带中文字段名与来源定位提示。 */
export function checkCompleteness(
  record: Record<string, unknown>,
  map: Ws670Map = loadWs670Map()
): CompletenessResult {
  const required = map.entries.filter((entry) => entry.required);
  const missing: MissingItem[] = [];
  for (const entry of required) {
    if (!isPresent(record[entry.internalField])) {
      missing.push({
        linkId: entry.linkId,
        label: FIELD_LABELS[entry.linkId] ?? entry.internalField,
        dataElementId: entry.dataElementId,
        source: entry.source,
        sourceHint: entry.sourceHint,
      });
    }
  }
  return { ok: missing.length === 0, checked: required.length, missing };
}

export type OutboundGuardResult<T> =
  | { ok: true; outboundCalls: 1; response: T }
  | { ok: false; code: 'REQUIRED_FIELD_MISSING'; outboundCalls: 0; missing: MissingItem[] };

/** 先校验后出站：校验不过时出站调用次数恒为 0。 */
export async function guardBeforeOutbound<T>(
  record: Record<string, unknown>,
  send: (payload: Record<string, unknown>) => Promise<T>,
  map: Ws670Map = loadWs670Map()
): Promise<OutboundGuardResult<T>> {
  const check = checkCompleteness(record, map);
  if (!check.ok) {
    return { ok: false, code: 'REQUIRED_FIELD_MISSING', outboundCalls: 0, missing: check.missing };
  }
  const response = await send(record);
  return { ok: true, outboundCalls: 1, response };
}
