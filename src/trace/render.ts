/**
 * 关联链 → Card AST（业务侧渲染，每条结论带原文锚点）。
 *
 * 核心差异化②的交付面：「每条都能点回原始记录」在这里兑现。
 * `src/im/render.ts` 只摆骨架、不猜锚点；本模块从判定结果与证据锚点出发，
 * 给每个节点、每条候选都挂上 `CardAnchor{sourceFile, lineNo}`，
 * 护士长点一下即可由 `keys/evidence.ts` 回放台账原文那一行。
 *
 * 渲染顺序遵循「一条溯源路径」：病例 → 台次 → 批次 → 同批台次。
 * 结论区是唯一主角；三段固定区分：关联结论 / 未关联上的节点 / 待人工确认的候选，
 * 三段都不得为空壳——没有内容时也必须显式写清状态与下一步动作。
 *
 * 令牌纪律：本模块只产出语义 AST，不含任何色值 / 字号 / 间距字面量；
 * 令牌由 `src/im/card.ts` 的 `renderCard` 统一解析。
 */

import { type CardAnchor, type CardAction, type CardAst, type CardField, type CardNode, type CardSection, renderCard, type CardBody } from '../im/card.js';
import type { StatusKey } from '../im/theme.js';
import type { AmbiguityCandidate } from './ambiguity.js';
import { summarizePartial, type UnlinkedEntry } from './partial.js';
import { TRACE_NODES, type RunNodeResult, type TraceNode, type TraceRun } from './run.js';

export type ChainRenderInput = {
  run: TraceRun;
  /** 每个已关联节点的原文锚点（来自 keys/evidence.ts 的回放锚点）。 */
  anchors: Partial<Record<TraceNode, CardAnchor>>;
  /** R7 基数歧义候选，每条自带原文锚点。 */
  candidates?: AmbiguityCandidate[];
  /** 一句话结论；缺省按 tracedKind 与候选数生成。 */
  conclusion?: string;
  /** 关键数字（唯一主角）；缺省按已关联节点数与候选数生成。 */
  headline?: CardField[];
  /** 未关联段；缺省由 summarizePartial(run) 推导。 */
  unlinked?: UnlinkedEntry[];
  actions?: CardAction[];
  footer?: string;
};

/** 从节点值中解析 `sourceFile:lineNo` 形式的锚点引用。 */
export function parseAnchorRef(value: string): CardAnchor | undefined {
  const match = /^(.+?):(\d+)$/u.exec(value.trim());
  if (!match) {
    return undefined;
  }
  return { sourceFile: match[1] as string, lineNo: Number(match[2]) };
}

function assertAnchor(anchor: CardAnchor | undefined, label: string): CardAnchor {
  if (!anchor || anchor.sourceFile.trim().length === 0 || !Number.isInteger(anchor.lineNo) || anchor.lineNo <= 0) {
    throw new Error(`ANCHOR_MISSING: ${label} 缺少可回放的原文锚点`);
  }
  return { sourceFile: anchor.sourceFile, lineNo: anchor.lineNo };
}

function nodeResult(run: TraceRun, node: TraceNode): RunNodeResult | undefined {
  return run.nodes.find((entry) => entry.node === node);
}

function nodeStatus(entry: RunNodeResult | undefined): StatusKey {
  if (!entry) {
    return 'pending';
  }
  if (entry.application === 'yes') {
    return 'linked';
  }
  if (entry.acceptance === 'no') {
    return 'failed';
  }
  if (entry.acceptance === 'skipped') {
    return 'unlinked';
  }
  return 'pending';
}

/** 为节点解析锚点：显式锚点 > 节点值里的引用 > 上游最近一个已关联节点的真实原文行。 */
function resolveNodeAnchor(
  run: TraceRun,
  node: TraceNode,
  anchors: Partial<Record<TraceNode, CardAnchor>>,
  allowUpstreamFallback: boolean
): CardAnchor {
  const explicit = anchors[node];
  if (explicit) {
    return assertAnchor(explicit, `节点 ${node}`);
  }
  const result = nodeResult(run, node);
  const parsed = result ? parseAnchorRef(result.value) : undefined;
  if (parsed) {
    return assertAnchor(parsed, `节点 ${node}`);
  }
  if (allowUpstreamFallback) {
    const idx = TRACE_NODES.indexOf(node);
    for (let i = idx - 1; i >= 0; i--) {
      const previous = TRACE_NODES[i] as TraceNode;
      const prevAnchor = anchors[previous] ?? parseAnchorRef(nodeResult(run, previous)?.value ?? '');
      if (prevAnchor) {
        return assertAnchor(prevAnchor, `节点 ${node} 的上游证据`);
      }
    }
  }
  throw new Error(`ANCHOR_MISSING: 节点 ${node} 缺少可回放的原文锚点`);
}

function defaultActions(runId: string): CardAction[] {
  return [
    { id: 'confirm', label: '逐条确认', kind: 'primary', value: runId },
    { id: 'retry', label: '重投', kind: 'secondary', value: runId },
    { id: 'daily', label: '看日报', kind: 'secondary', value: runId },
  ];
}

function defaultConclusion(input: ChainRenderInput): string {
  const partial = summarizePartial(input.run);
  const candidates = input.candidates ?? [];
  if (candidates.length > 0) {
    return `基数歧义，已拒判：${candidates.length} 条候选待人工确认`;
  }
  if (partial.tracedKind === 'traced_all') {
    return '四节点全部关联，可逐条确认';
  }
  return `部分完成：${partial.unlinked.length} 个节点未关联，已列出原因码`;
}

function defaultHeadline(input: ChainRenderInput): CardField[] {
  const linked = input.run.nodes.filter((node) => node.application === 'yes').length;
  const unlinked = summarizePartial(input.run).unlinked.length;
  const candidates = (input.candidates ?? []).length;
  return [
    { label: '已关联节点', value: String(linked), emphasis: true, mono: true },
    { label: '未关联节点', value: String(unlinked), mono: true },
    { label: '待确认候选', value: String(candidates), mono: true },
  ];
}

/**
 * 关联链 → 平台无关 Card AST。
 * 三段固定：结论（关联结论） / 溯源链 / 未关联上的节点 / 待人工确认的候选；
 * 每个节点与候选的 anchor 必定非空，缺锚点直接抛 ANCHOR_MISSING，不生成「点不开」的卡片。
 */
export function renderChainToCardAst(input: ChainRenderInput): CardAst {
  const unlinked = input.unlinked ?? summarizePartial(input.run).unlinked;
  const candidates = input.candidates ?? [];
  const partial = summarizePartial(input.run);

  const chainNodes: CardNode[] = TRACE_NODES.map((node) => {
    const entry = nodeResult(input.run, node);
    const status = nodeStatus(entry);
    const anchor = resolveNodeAnchor(input.run, node, input.anchors, status === 'linked');
    const fields: CardField[] = [];
    if (entry?.value) {
      fields.push({ label: '值', value: entry.value, mono: true });
    }
    if (entry?.reasonCode) {
      fields.push({ label: '原因码', value: entry.reasonCode, mono: true });
    }
    fields.push({ label: '原文锚点', value: `${anchor.sourceFile}:${anchor.lineNo}`, mono: true });
    return {
      key: `chain-${node}`,
      title: node,
      subtitle: status === 'linked' ? '已关联' : '未关联',
      status,
      fields,
      anchor,
    };
  });

  const unlinkedNodes: CardNode[] = unlinked.map((entry) => {
    const anchor = resolveNodeAnchor(input.run, entry.node, input.anchors, true);
    return {
      key: `unlinked-${entry.node}`,
      title: entry.node,
      subtitle: `缺失源：${entry.missingSource}`,
      status: entry.reasonCode === 'UPSTREAM_FAILED' ? 'unlinked' : 'failed',
      fields: [
        { label: '原因码', value: entry.reasonCode, mono: true },
        { label: '可重试', value: entry.retryable ? '是' : '否' },
        { label: '原文锚点', value: `${anchor.sourceFile}:${anchor.lineNo}`, mono: true },
      ],
      anchor,
    };
  });

  const candidateNodes: CardNode[] = candidates.map((candidate, index) => {
    const anchor = assertAnchor(
      { sourceFile: candidate.sourceFile, lineNo: candidate.lineNo },
      `候选 #${index + 1}`
    );
    return {
      key: `candidate-${index + 1}`,
      title: `候选 ${index + 1}`,
      subtitle: candidate.orNo,
      status: 'pending',
      fields: [
        { label: '三元键', value: candidate.keyText, mono: true },
        { label: '台次号', value: candidate.orNo, mono: true },
        { label: '原文锚点', value: `${anchor.sourceFile}:${anchor.lineNo}`, mono: true },
      ],
      anchor,
    };
  });

  const sections: CardSection[] = [
    {
      kind: 'summary',
      title: '关联结论',
      fields: input.headline ?? defaultHeadline(input),
    },
    {
      kind: 'chain',
      title: '溯源链（病例 → 台次 → 批次 → 同批台次）',
      nodes: chainNodes,
    },
    {
      kind: 'unlinked',
      title: '未关联上的节点',
      ...(unlinkedNodes.length > 0
        ? { nodes: unlinkedNodes }
        : { fields: [{ label: '状态', value: '无未关联节点：四节点均已关联' }] }),
    },
    {
      kind: 'candidates',
      title: '待人工确认的候选',
      ...(candidateNodes.length > 0
        ? { nodes: candidateNodes }
        : { fields: [{ label: '状态', value: '无待人工确认候选：R7 基数检查通过' }] }),
    },
  ];

  const status: StatusKey =
    candidateNodes.length > 0
      ? 'pending'
      : partial.tracedKind === 'traced_all'
        ? 'linked'
        : 'tracing';

  return {
    version: 'trace-card/1',
    header: {
      title: `追查 ${input.run.caseNo}`,
      subtitle: input.conclusion ?? defaultConclusion(input),
      tone: 'primary',
      status,
    },
    sections,
    actions: input.actions ?? defaultActions(input.run.runId),
    ...(input.footer === undefined
      ? { footer: { text: `关联链版本 ${input.run.chainVersion} · 口径 window-v1` } }
      : { footer: { text: input.footer } }),
  };
}

/** 一条命令：关联链 → 平台无关 CardBody（两平台 adapter 的共同输入）。 */
export function renderChainToCardBody(input: ChainRenderInput): CardBody {
  return renderCard(renderChainToCardAst(input));
}
