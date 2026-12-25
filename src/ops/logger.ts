/**
 * 结构化日志（JSON 行）+ 错误码体系落点。
 *
 * 每条日志可定位到节点：时间、级别、run_id、节点名、错误码、耗时；不落 PHI。
 * 任务 44 会在此补齐「错误码 → 中文原因 → 处置建议」三段映射。
 */

import { ERROR_SEVERITY, SOURCE_ERROR_CODES, isSourceErrorCode, type SourceErrorCode } from '../sources/errors.js';

export type ErrorCodeGuide = {
  /** 中文原因（供 CLI 与卡片错态共用同一份文案）。 */
  reason: string;
  /** 处置建议。 */
  suggestion: string;
};

/** 错误码 → 中文原因 → 处置建议 三段映射，覆盖任务 9 的全部统一错误码。 */
export const ERROR_CODE_GUIDE: Record<SourceErrorCode, ErrorCodeGuide> = {
  SOURCE_UNAVAILABLE: {
    reason: '数据源不可达或服务未启动',
    suggestion: '检查 CF_HIS_DSN / CF_LIS_BASE_URL / CF_CSSD_DROP_DIR 与院内网络连通性，恢复后重投该节点',
  },
  FIELD_RENAMED: {
    reason: '来源字段已改名，映射表失效',
    suggestion: '核对只读视图或接口契约的字段名，更新字段映射后重跑该节点',
  },
  ENCODING_ERROR: {
    reason: '来源文件编码与预期不符或出现无法解码字节',
    suggestion: '确认台账导出编码（UTF-8 / GB18030），重新导出后投递，勿手工改写原文件',
  },
  PERMISSION_DENIED: {
    reason: '当前账号无该数据源或操作的访问权限',
    suggestion: '向信息科申请只读视图 / 接口 / 投递目录的最小权限，勿改用高权限账号绕过',
  },
  ROW_TRUNCATED: {
    reason: '台账行被截断，字段数少于表头',
    suggestion: '要求 CSSD 重新导出完整台账；截断文件整体拒收，禁止部分入库',
  },
  DUPLICATE_KEY: {
    reason: '同一三元键（批号 + 灭菌器 + 灭菌日期）出现重复行',
    suggestion: '核对 CSSD 台账重复记录并以原始行证据人工确认，重复领用不重复计入暴露面',
  },
  TIMEOUT: {
    reason: '取数或上报请求超过配置超时时间',
    suggestion: '检查下游响应耗时与 CF_LIS_TIMEOUT_MS / CF_MODEL_TIMEOUT_MS，超时后按幂等键重试',
  },
  FIELD_MISSING: {
    reason: '病例溯源必需字段为空',
    suggestion: '按缺失字段清单补齐 HIS/LIS/CSSD 对应字段后再触发追溯，禁止猜测填充',
  },
  KEY_INCOMPLETE: {
    reason: '三元键缺少批号、灭菌器编号或灭菌日期分量',
    suggestion: '补齐批次三元键的缺失分量后重跑批次关联节点',
  },
  INVALID_LOT_NO: {
    reason: '批号格式非法或无法归一化',
    suggestion: '核对 CSSD 原始批号写法，确认是否需新增具名归一化策略',
  },
  HEADER_NOT_FOUND: {
    reason: '台账文件缺少表头行',
    suggestion: '确认投递文件为带表头的 CSV，重新导出后投递',
  },
  COLUMN_MISSING: {
    reason: '台账表头缺少必需列',
    suggestion: '按报错列名补齐 CSSD 导出模板列后重新投递，文件整体拒收',
  },
  BINDING_AMBIGUOUS: {
    reason: '标本号或批次命中多个候选病例/台次，基数存在歧义',
    suggestion: '转人工核对候选证据原文后确认，系统不自动判定',
  },
  NOT_FOUND: {
    reason: '按业务键未查到对应记录',
    suggestion: '核对病例号 / 标本号 / 台次号是否正确，确认下游数据是否已同步',
  },
  BUSINESS_ERROR: {
    reason: '下游返回业务错误或未知错误码',
    suggestion: '查看下游返回详情与错误码，联系对应系统管理员定位',
  },
  PARTIAL_SUCCESS: {
    reason: '批量取数或上报仅部分成功',
    suggestion: '按失败行清单逐条补齐或重投，同幂等键不会重复写入成功记录',
  },
  OR_NO_ALIGN_CONFLICT: {
    reason: '手术台次号对齐出现冲突',
    suggestion: '核对 OR 台次号版本（v1/v2）与手术时间，转人工确认冲突台次',
  },
};

export function describeErrorCode(code: SourceErrorCode): ErrorCodeGuide & { code: SourceErrorCode; severity: string } {
  return { code, severity: ERROR_SEVERITY[code], ...ERROR_CODE_GUIDE[code] };
}

/** CLI 与卡片错态共用的单行文案。 */
export function formatErrorGuidance(code: SourceErrorCode, detail = ''): string {
  const guide = ERROR_CODE_GUIDE[code];
  return `${code}｜${guide.reason}${detail ? `（${detail}）` : ''}｜处置：${guide.suggestion}`;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type StructuredLogRecord = {
  ts: string;
  level: LogLevel;
  run_id: string;
  node: string;
  code: SourceErrorCode | '';
  duration_ms: number;
  message: string;
};

export type LogSink = (line: string) => void;

const PHI_KEY_PATTERN = /姓名|身份证|住院号|patient_?name|id_?card|admission_?no/iu;

/** 构造一条结构化日志；字段齐全且拒绝 PHI 字段混入。 */
export function makeLogRecord(input: {
  level?: LogLevel;
  run_id?: string;
  node: string;
  code?: string;
  duration_ms?: number;
  message: string;
  ts?: string;
}): StructuredLogRecord {
  const code = input.code ?? '';
  if (code !== '' && !isSourceErrorCode(code)) {
    throw new Error(`UNKNOWN_ERROR_CODE: ${code}`);
  }
  for (const [key, value] of Object.entries(input)) {
    if (PHI_KEY_PATTERN.test(key)) {
      throw new Error('PHI_IN_LOG: 结构化日志不得含姓名/身份证号/住院号字段');
    }
    if (typeof value === 'string' && PHI_KEY_PATTERN.test(value)) {
      throw new Error('PHI_IN_LOG: 结构化日志不得含姓名/身份证号/住院号');
    }
  }
  return {
    ts: input.ts ?? new Date().toISOString(),
    level: input.level ?? 'info',
    run_id: input.run_id ?? '',
    node: input.node,
    code: code as SourceErrorCode | '',
    duration_ms: input.duration_ms ?? 0,
    message: input.message,
  };
}

export class StructuredLogger {
  private readonly sink: LogSink;

  constructor(sink: LogSink = (line) => console.log(line)) {
    this.sink = sink;
  }

  log(record: StructuredLogRecord): StructuredLogRecord {
    this.sink(JSON.stringify(record));
    return record;
  }

  error(input: {
    run_id?: string;
    node: string;
    code: SourceErrorCode;
    duration_ms?: number;
    message: string;
  }): StructuredLogRecord {
    return this.log(makeLogRecord({ ...input, level: 'error' }));
  }
}
