/**
 * 四节点追查编排：病例 → 台次 → 批次 → 同批台次，每节点两列回执状态。
 *
 * 源产品主路径是一条 transmit 沿链逐节点送达并等应用级回执
 * （`packages/core/src/agent.ts` 的 AgentTransmitRequest + `packages/hl7/src/connection.ts`
 * 的 sendAndWait）。本产品把远端端点换成四个院内节点；前节点失败时后续标 skipped
 * 并带原因码，不静默停摆；同 case_no 且关联链版本未变时重复触发复用已有 run。
 */

import { classifyTraced, type RunState } from './node-state.js';

export const TRACE_NODES = ['病例', '台次', '批次', '同批台次'] as const;
export type TraceNode = (typeof TRACE_NODES)[number];

export type NodeFetchOutcome = {
  ok: boolean;
  value?: string;
  code?: string;
  /** 应用级回执：已产出判定结果。 */
  application?: boolean;
};

export type NodeFetcher = () => NodeFetchOutcome;

export type RunNodeResult = {
  node: TraceNode;
  acceptance: 'yes' | 'no' | 'skipped';
  application: 'yes' | 'no' | 'skipped';
  reasonCode: string;
  value: string;
};

export type TraceRun = {
  runId: string;
  caseNo: string;
  chainVersion: string;
  state: RunState;
  nodes: RunNodeResult[];
  fetchCount: number;
};

export type RunOptions = {
  runId: string;
  caseNo: string;
  chainVersion: string;
  fetchers: Record<TraceNode, NodeFetcher>;
  /** 同 case_no 的已有 run（幂等复用）。 */
  existing?: TraceRun;
};

export function orchestrateTrace(options: RunOptions): TraceRun {
  if (
    options.existing &&
    options.existing.chainVersion === options.chainVersion &&
    options.existing.caseNo === options.caseNo &&
    options.existing.state !== 'received'
  ) {
    return options.existing;
  }

  const nodes: RunNodeResult[] = [];
  let fetchCount = 0;
  let failed = false;
  let linked = 0;
  for (const node of TRACE_NODES) {
    if (failed) {
      nodes.push({
        node,
        acceptance: 'skipped',
        application: 'skipped',
        reasonCode: 'UPSTREAM_FAILED',
        value: '',
      });
      continue;
    }
    fetchCount++;
    let outcome: NodeFetchOutcome;
    try {
      outcome = options.fetchers[node]();
    } catch (err) {
      outcome = { ok: false, code: (err as Error).message ?? 'NODE_FETCH_ERROR' };
    }
    if (!outcome.ok) {
      failed = true;
      nodes.push({
        node,
        acceptance: 'no',
        application: 'no',
        reasonCode: outcome.code ?? 'NODE_FETCH_ERROR',
        value: '',
      });
      continue;
    }
    const application = outcome.application === true;
    if (application) {
      linked++;
    }
    nodes.push({
      node,
      acceptance: 'yes',
      application: application ? 'yes' : 'no',
      reasonCode: '',
      value: outcome.value ?? '',
    });
  }
  const state: RunState = failed ? 'tracing' : classifyTraced(TRACE_NODES.length, linked);
  return { runId: options.runId, caseNo: options.caseNo, chainVersion: options.chainVersion, state, nodes, fetchCount };
}
