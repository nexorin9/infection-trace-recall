/**
 * 节点状态机与非法状态转换拒绝。
 *
 * run 七态：received → tracing → traced(部分|全部) → awaiting_confirm → confirmed → reported → acknowledged，
 * 撤回回退到 awaiting_confirm 并留审计。源产品用 ReturnAckCategory.FIRST/APPLICATION
 * 表达两级回执，本产品在此之上加一层状态机：非法跃迁直接拒绝并记审计事件。
 */

export type RunState =
  | 'received'
  | 'tracing'
  | 'traced_partial'
  | 'traced_all'
  | 'awaiting_confirm'
  | 'confirmed'
  | 'reported'
  | 'acknowledged';

export type AuditEvent = {
  at: string;
  from: RunState;
  to: RunState;
  action: string;
  reason: string;
};

export const LEGAL_TRANSITIONS: Record<RunState, readonly RunState[]> = {
  received: ['tracing'],
  tracing: ['traced_partial', 'traced_all'],
  traced_partial: ['awaiting_confirm'],
  traced_all: ['awaiting_confirm'],
  awaiting_confirm: ['confirmed', 'tracing'],
  confirmed: ['reported', 'awaiting_confirm'],
  reported: ['acknowledged', 'awaiting_confirm'],
  acknowledged: ['awaiting_confirm'],
};

export class NodeStateError extends Error {
  readonly code = 'ILLEGAL_STATE_TRANSITION';
  readonly audit: AuditEvent[];

  constructor(from: RunState, to: RunState, audit: AuditEvent[]) {
    const reason = audit[audit.length - 1]?.reason ?? 'ILLEGAL_STATE_TRANSITION';
    super(`${reason}: ${from} → ${to}`);
    this.name = 'NodeStateError';
    this.audit = audit;
  }
}

export type TransitionOptions = {
  at?: string;
  /** 进入 confirmed 必须由护士长逐条确认；未确认不推进。 */
  allConfirmed?: boolean;
  /** 撤回原因，必填才允许从 confirmed/reported/acknowledged 回退。 */
  reason?: string;
};

/** 执行状态跃迁；非法跃迁抛错并把拒绝事件留在 audit 中。 */
export function transition(
  state: RunState,
  to: RunState,
  audit: AuditEvent[] = [],
  options: TransitionOptions = {}
): AuditEvent[] {
  const allowed = LEGAL_TRANSITIONS[state].includes(to);
  const needsConfirm = to === 'confirmed' && options.allConfirmed !== true;
  const needsReason =
    (state === 'confirmed' || state === 'reported' || state === 'acknowledged') &&
    to === 'awaiting_confirm' &&
    (options.reason ?? '').trim().length === 0;
  if (!allowed || needsConfirm || needsReason) {
    const event: AuditEvent = {
      at: options.at ?? new Date().toISOString(),
      from: state,
      to,
      action: 'reject',
      reason: !allowed
        ? 'ILLEGAL_STATE_TRANSITION'
        : needsConfirm
          ? 'NOT_ALL_CONFIRMED: 未确认不推进'
          : 'WITHDRAW_REASON_REQUIRED: 撤回必须写明原因',
    };
    throw new NodeStateError(state, to, [...audit, event]);
  }
  return [
    ...audit,
    {
      at: options.at ?? new Date().toISOString(),
      from: state,
      to,
      action: to === 'awaiting_confirm' ? 'withdraw' : 'advance',
      reason: options.reason ?? '',
    },
  ];
}

/** 按节点完整性区分 traced(部分) / traced(全部)。 */
export function classifyTraced(total: number, linked: number): 'traced_partial' | 'traced_all' {
  return linked >= total && total > 0 ? 'traced_all' : 'traced_partial';
}
