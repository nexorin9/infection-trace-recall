/**
 * 幂等重投队列 + pending_writeback 升级（重投 ≤ 3 次）。
 *
 * 改写源产品 `packages/agent/src/agent-main.ts` 的退避重试循环与
 * `packages/agent/src/channel-stats-tracker.ts` 的超时可见纪律：
 * 超时上报不静默丢弃，而是进幂等重投队列；超次置 pending_writeback 并在群里升级。
 * 重投必须带同一幂等键，保证对端不产生第二条记录；升级消息只发一条。
 */

import { reportIdempotencyKey, type SendReportInput, type SendReportResult } from './outbound.js';

export const MAX_RETRY_ATTEMPTS = 3;
export const ESCALATION_TEXT = '已重投 3 次仍未拿到回执号，需人工到区域平台确认';

export type RetryEntryState = 'pending' | 'pending_writeback' | 'reported';

export type RetryEntry = {
  idempotencyKey: string;
  caseNo: string;
  chainVersion: string;
  attempts: number;
  nextAt: number;
  state: RetryEntryState;
  lastError: string;
  receiptNo: string;
  escalationSent: boolean;
  /** 原始上报事实，重投时复用同一请求体与幂等键。 */
  record: Record<string, unknown>;
};

export type RetryQueueOptions = {
  backoffMs?: number;
  maxAttempts?: number;
  now?: () => number;
};

export type RetrySendPort = (input: SendReportInput) => Promise<SendReportResult>;
export type EscalationPort = (input: { idempotencyKey: string; caseNo: string; text: string }) => Promise<void> | void;

export class RetryQueue {
  private readonly entries = new Map<string, RetryEntry>();
  private readonly escalations: Array<{ idempotencyKey: string; caseNo: string; text: string }> = [];
  private readonly backoffMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => number;

  constructor(options: RetryQueueOptions = {}) {
    this.backoffMs = options.backoffMs ?? 1000;
    this.maxAttempts = options.maxAttempts ?? MAX_RETRY_ATTEMPTS;
    this.now = options.now ?? (() => Date.now());
  }

  enqueue(input: SendReportInput, error = ''): RetryEntry {
    const key = reportIdempotencyKey(input.caseNo, input.chainVersion);
    const existing = this.entries.get(key);
    if (existing && existing.state !== 'reported') {
      existing.lastError = error;
      return existing;
    }
    const entry: RetryEntry = {
      idempotencyKey: key,
      caseNo: input.caseNo,
      chainVersion: input.chainVersion,
      attempts: 0,
      nextAt: this.now(),
      state: 'pending',
      lastError: error,
      receiptNo: '',
      escalationSent: false,
      record: input.record,
    };
    this.entries.set(key, entry);
    return entry;
  }

  getEntries(): readonly RetryEntry[] {
    return [...this.entries.values()];
  }

  getEntry(idempotencyKey: string): RetryEntry | undefined {
    return this.entries.get(idempotencyKey);
  }

  getEscalations(): readonly { idempotencyKey: string; caseNo: string; text: string }[] {
    return [...this.escalations];
  }

  /** 冲刷到期条目：最多重投 3 次；超次置 pending_writeback 且只升级一次。 */
  async flush(send: RetrySendPort, escalate: EscalationPort): Promise<RetryEntry[]> {
    const nowMs = this.now();
    const touched: RetryEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.state !== 'pending' || entry.nextAt > nowMs) {
        continue;
      }
      entry.attempts++;
      const result = await send({
        caseNo: entry.caseNo,
        chainVersion: entry.chainVersion,
        record: entry.record,
      });
      if (result.ok && result.receiptNo.length > 0) {
        entry.state = 'reported';
        entry.receiptNo = result.receiptNo;
        entry.lastError = '';
        touched.push(entry);
        continue;
      }
      entry.lastError = result.ok ? 'ACCEPTANCE_ONLY: 仅拿到受理级回执，无回执号' : result.reason;
      if (entry.attempts >= this.maxAttempts) {
        entry.state = 'pending_writeback';
        if (!entry.escalationSent) {
          const message = {
            idempotencyKey: entry.idempotencyKey,
            caseNo: entry.caseNo,
            text: ESCALATION_TEXT,
          };
          await escalate(message);
          this.escalations.push(message);
          entry.escalationSent = true;
        }
      } else {
        entry.nextAt = nowMs + this.backoffMs * 2 ** (entry.attempts - 1);
      }
      touched.push(entry);
    }
    return touched;
  }

  /** 人工补报成功后回填回执号并解除 pending_writeback。 */
  manualResolve(idempotencyKey: string, receiptNo: string): boolean {
    const entry = this.entries.get(idempotencyKey);
    if (!entry || entry.state === 'reported' || receiptNo.trim().length === 0) {
      return false;
    }
    entry.state = 'reported';
    entry.receiptNo = receiptNo.trim();
    entry.lastError = '';
    return true;
  }
}
