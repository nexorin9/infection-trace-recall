/**
 * 受理级 / 应用级两级回执 + 超时挂起不丢弃。
 *
 * 改写源产品 `packages/hl7/src/connection.ts` 的 pendingMessages 与
 * `sendAndWait({returnAck, timeoutMs})`：源仓库把远端端点当链上节点，
 * 本产品把「链上一个待取回节点」当远端；超时必须显式落 pending 并出现在
 * 「未关联上的节点」段，消失会让院感专职误以为「没有关联」。
 */

export type AckLevel = 'none' | 'acceptance' | 'application' | 'failed';

export type AckResponse = {
  accepted?: boolean;
  /** 应用级回执里带判定结果（任意非空值即视为已产出结果）。 */
  applicationResult?: unknown;
  errorCode?: string;
};

export type AckRow = {
  node: string;
  acceptance: 'yes' | 'no' | 'timeout';
  application: 'yes' | 'no' | 'timeout';
  level: AckLevel;
  errorCode: string;
};

export type PendingNode = {
  node: string;
  pendingSinceMs: number;
  retries: number;
  reasonCode: string;
};

export type AckCollection = {
  rows: AckRow[];
  pending: PendingNode[];
  /** 未关联段：超时与失败节点都在此显式列出。 */
  unlinkedSection: { node: string; reason: string; retryable: boolean }[];
};

/** 回执分类器：把一次取回的返回映射为受理级 / 应用级 / 失败三级。 */
export function classifyAck(response: AckResponse | undefined, timedOut: boolean): AckRow {
  if (timedOut) {
    return {
      node: '',
      acceptance: 'timeout',
      application: 'timeout',
      level: 'none',
      errorCode: 'TIMEOUT',
    };
  }
  if (!response) {
    return { node: '', acceptance: 'no', application: 'no', level: 'none', errorCode: 'SOURCE_UNAVAILABLE' };
  }
  if (response.errorCode) {
    return { node: '', acceptance: 'no', application: 'no', level: 'failed', errorCode: response.errorCode };
  }
  if (response.applicationResult !== undefined && response.applicationResult !== null) {
    return { node: '', acceptance: 'yes', application: 'yes', level: 'application', errorCode: '' };
  }
  if (response.accepted === true) {
    return { node: '', acceptance: 'yes', application: 'no', level: 'acceptance', errorCode: '' };
  }
  return { node: '', acceptance: 'no', application: 'no', level: 'none', errorCode: 'FIELD_MISSING' };
}

/** 收集一次追查中各节点的回执状态；超时与失败进挂起队列与未关联段。 */
export function collectAcks(
  nodes: string[],
  responses: Record<string, AckResponse | undefined>,
  nowMs: number,
  timeoutByNode: Record<string, boolean> = {}
): AckCollection {
  const rows: AckRow[] = [];
  const pending: PendingNode[] = [];
  const unlinkedSection: AckCollection['unlinkedSection'] = [];

  for (const node of nodes) {
    const row = { ...classifyAck(responses[node], timeoutByNode[node] === true), node };
    rows.push(row);
    const unresolved = row.level === 'none' || row.level === 'failed' || row.acceptance === 'timeout';
    if (!unresolved) {
      continue;
    }
    pending.push({ node, pendingSinceMs: nowMs, retries: 0, reasonCode: row.errorCode });
    unlinkedSection.push({
      node,
      reason: row.errorCode,
      retryable: row.errorCode !== 'PERMISSION_DENIED' && row.errorCode !== 'FIELD_MISSING',
    });
  }
  return { rows, pending, unlinkedSection };
}

/** 巡检重投：只增加重试次数，不把节点从 pending 移除。 */
export function recordRetry(pending: PendingNode, nowMs: number): PendingNode {
  return { ...pending, retries: pending.retries + 1, pendingSinceMs: nowMs };
}
