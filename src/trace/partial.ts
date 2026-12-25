/**
 * 部分完成态：取不到的节点显式列出并带原因码，不得消失。
 *
 * 源产品 `packages/agent/src/channel-stats-tracker.ts` 用 maxPendingAge + gcIntervalMs
 * 清理挂起消息；本产品保留「挂起可见」的精神，但先落「未关联上的节点」再谈清理——
 * 节点消失等于结论失真。
 */

import { classifyTraced } from './node-state.js';
import type { RunNodeResult, TraceNode, TraceRun } from './run.js';

export const NODE_SOURCE: Record<TraceNode, string> = {
  病例: 'HIS 只读视图',
  台次: 'HIS 只读视图',
  批次: 'CSSD 批次台账',
  同批台次: 'CSSD 批次台账',
};

export type UnlinkedEntry = {
  node: TraceNode;
  reasonCode: string;
  missingSource: string;
  retryable: boolean;
};

export type PartialSummary = {
  tracedKind: 'traced_partial' | 'traced_all';
  unlinked: UnlinkedEntry[];
  /** 部分完成也可进入 awaiting_confirm（人工确认仍可推进）。 */
  canAdvanceToConfirm: boolean;
};

function retryable(code: string): boolean {
  return code !== 'PERMISSION_DENIED' && code !== 'FIELD_MISSING';
}

/** 从未关联节点结果生成部分完成态摘要；全缺 / 缺一 / 缺二都逐条列出。 */
export function summarizePartial(run: TraceRun): PartialSummary {
  const failed: RunNodeResult[] = run.nodes.filter(
    (node) => node.acceptance === 'no' || node.acceptance === 'skipped'
  );
  const unlinked: UnlinkedEntry[] = failed.map((node) => ({
    node: node.node,
    reasonCode: node.reasonCode || 'UNKNOWN',
    missingSource: NODE_SOURCE[node.node],
    retryable: retryable(node.reasonCode),
  }));
  const linkedCount = run.nodes.filter((node) => node.application === 'yes').length;
  return {
    tracedKind: classifyTraced(run.nodes.length, linkedCount),
    unlinked,
    canAdvanceToConfirm: true,
  };
}
