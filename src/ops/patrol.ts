/**
 * 定时巡检：在办召回跟进 + 超时升级 + 日报（走 IM 卡片）。
 *
 * 三类巡检事项：
 * 1) 待护士长确认超时的 run（awaiting_confirm 且超过确认时限）
 * 2) 在 pending 队列的节点（run_nodes 中 acceptance/application = pending）
 * 3) 超时未上报的 run（confirmed 且超过上报时限）
 * 日报头条为任务 26 的漏报率（WS/T 312—2023 §6.2.2），并附在办召回数、
 * 本日新增关联台次数、未关联节点 Top 原因码。
 */

import type { StoreDb } from '../store/schema.js';
import { renderCard, type CardAst, type CardBody } from '../im/card.js';
import { computeDailyMissedReportMetrics, type LisMicrobiologyChange, type ReportReceipt } from '../trace/missed-report-rate.js';

export type PatrolOptions = {
  nowMs?: number;
  confirmTimeoutMs?: number;
  reportTimeoutMs?: number;
  lisChanges?: LisMicrobiologyChange[];
  reportReceipts?: ReportReceipt[];
  /** 本日新增关联台次数（由上游调用方按台次去重口径传入）。 */
  linkedOrCountToday?: number;
};

export type PatrolItem = {
  runId: string;
  caseNo: string;
  state: string;
  node?: string;
  reasonCode?: string;
  waitingMs: number;
  escalated: boolean;
};

export type PatrolResult = {
  confirmPending: PatrolItem[];
  pendingNodes: PatrolItem[];
  unreportedOverdue: PatrolItem[];
  escalations: Array<{ runId: string; kind: 'confirm' | 'report'; message: string }>;
  topReasonCodes: Array<{ code: string; count: number }>;
  dailyDigest: CardBody;
  digestAst: CardAst;
};

const DEFAULT_CONFIRM_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_REPORT_TIMEOUT_MS = 60 * 60 * 1000;

function topReasonCodes(db: StoreDb, limit = 5): Array<{ code: string; count: number }> {
  const rows = db
    .prepare(
      `SELECT reason_code AS code, COUNT(*) AS count
       FROM run_nodes
       WHERE reason_code <> ''
       GROUP BY reason_code
       ORDER BY count DESC, reason_code ASC
       LIMIT ?`
    )
    .all(limit) as Array<{ code: string; count: number }>;
  return rows.map((r) => ({ code: String(r.code), count: Number(r.count) }));
}

/** 执行一次巡检并生成日报卡片 AST / CardBody。 */
export function runPatrol(db: StoreDb, options: PatrolOptions = {}): PatrolResult {
  const nowMs = options.nowMs ?? Date.now();
  const confirmTimeoutMs = options.confirmTimeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  const reportTimeoutMs = options.reportTimeoutMs ?? DEFAULT_REPORT_TIMEOUT_MS;
  const isoNow = new Date(nowMs).toISOString();

  const runs = db.prepare('SELECT run_id, case_no, state, created_at FROM runs').all() as Array<{
    run_id: string;
    case_no: string;
    state: string;
    created_at: string;
  }>;

  const confirmPending: PatrolItem[] = [];
  const unreportedOverdue: PatrolItem[] = [];
  for (const run of runs) {
    const waitingMs = Math.max(0, nowMs - Date.parse(run.created_at));
    if (run.state === 'awaiting_confirm') {
      confirmPending.push({
        runId: run.run_id,
        caseNo: run.case_no,
        state: run.state,
        waitingMs,
        escalated: waitingMs >= confirmTimeoutMs,
      });
    } else if (run.state === 'confirmed') {
      unreportedOverdue.push({
        runId: run.run_id,
        caseNo: run.case_no,
        state: run.state,
        waitingMs,
        escalated: waitingMs >= reportTimeoutMs,
      });
    }
  }

  const pendingRows = db
    .prepare(
      `SELECT n.run_id, r.case_no, r.state, n.node, n.acceptance, n.application, n.reason_code, r.created_at
       FROM run_nodes n JOIN runs r ON r.run_id = n.run_id
       WHERE n.acceptance = 'pending' OR n.application = 'pending'`
    )
    .all() as Array<{
    run_id: string;
    case_no: string;
    state: string;
    node: string;
    acceptance: string;
    application: string;
    reason_code: string;
    created_at: string;
  }>;
  const pendingNodes: PatrolItem[] = pendingRows.map((row) => ({
    runId: row.run_id,
    caseNo: row.case_no,
    state: row.state,
    node: row.node,
    reasonCode: row.reason_code,
    waitingMs: Math.max(0, nowMs - Date.parse(row.created_at)),
    escalated: nowMs - Date.parse(row.created_at) >= reportTimeoutMs,
  }));

  const escalations: PatrolResult['escalations'] = [];
  for (const item of confirmPending.filter((i) => i.escalated)) {
    escalations.push({
      runId: item.runId,
      kind: 'confirm',
      message: `待护士长确认超时：${item.runId}（${item.caseNo}）已等待 ${Math.round(item.waitingMs / 60_000)} 分钟，需人工确认`,
    });
  }
  for (const item of unreportedOverdue.filter((i) => i.escalated)) {
    escalations.push({
      runId: item.runId,
      kind: 'report',
      message: `已确认但超时未上报：${item.runId}（${item.caseNo}）已等待 ${Math.round(item.waitingMs / 60_000)} 分钟，需核对回执`,
    });
  }

  const rate = computeDailyMissedReportMetrics({
    lisChanges: options.lisChanges ?? [],
    reportReceipts: options.reportReceipts ?? [],
  });
  const top = topReasonCodes(db);
  const activeRecallCount = confirmPending.length + pendingNodes.length + unreportedOverdue.length;
  const digestAst: CardAst = {
    version: 'card-ast-v1',
    header: {
      title: '院感批次追溯日报',
      subtitle: `WS/T 312—2023 §6.2.2 · ${isoNow.slice(0, 10)}`,
    },
    sections: [
      {
        kind: 'summary',
        title: '头条指标',
        fields: [
          { label: '漏报率', value: rate.percent },
          { label: '在办召回数', value: String(activeRecallCount) },
          { label: '本日新增关联台次数', value: String(options.linkedOrCountToday ?? 0) },
          { label: '计算口径', value: rate.reason || '（实际发生集 − 已报告集）/ 实际发生集' },
        ],
      },
      {
        kind: 'note',
        title: '未关联节点 Top 原因码',
        fields: top.length > 0
          ? top.map((t) => ({ label: t.code, value: `${t.count} 次` }))
          : [{ label: '无', value: '0 次' }],
      },
      {
        kind: 'note',
        title: '巡检处置',
        fields: [
          { label: '待确认跟进', value: `${confirmPending.length} 条` },
          { label: 'pending 节点', value: `${pendingNodes.length} 条` },
          { label: '超时未上报', value: `${unreportedOverdue.length} 条` },
          { label: '超时升级', value: `${escalations.length} 条` },
        ],
      },
    ],
    actions: [],
  };
  return {
    confirmPending,
    pendingNodes,
    unreportedOverdue,
    escalations,
    topReasonCodes: top,
    dailyDigest: renderCard(digestAst),
    digestAst,
  };
}
