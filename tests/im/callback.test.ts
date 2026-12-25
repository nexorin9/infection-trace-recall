/**
 * 任务 29：入站回调验签 + AES 解密 + 重复投递幂等 + 状态与审计同成同败。
 */

import { describe, expect, it } from 'vitest';

import {
  CallbackProcessor,
  computeMsgSignature,
  encryptCallbackPayload,
  type CallbackEnvelope,
  type StateAuditTransaction,
} from '../../src/im/callback.js';

const TOKEN = '<CALLBACK-TOKEN>';
const AES_KEY = '0123456789abcdef0123456789abcdef0123456789A'; // 43 位 Base64

function makeTx(options: { failAudit?: boolean; failApply?: boolean } = {}) {
  let state = 'awaiting_confirm';
  const audit: string[] = [];
  const tx: StateAuditTransaction & { truncateAudit: (count: number) => void; state(): string; audit(): string[] } = {
    getState: () => state,
    setState: (s) => {
      state = s as string;
    },
    getAuditCount: () => audit.length,
    appendAudit: (event) => {
      if (options.failAudit) {
        throw new Error('AUDIT_WRITE_FAILED');
      }
      audit.push(event.idempotencyKey);
    },
    apply: () => {
      if (options.failApply) {
        throw new Error('STATE_TRANSITION_FAILED');
      }
      state = 'confirmed';
    },
    truncateAudit: (count) => {
      audit.length = count;
    },
    state: () => state,
    audit: () => audit,
  };
  return tx;
}

function envelope(payload: object, nowSec: number): CallbackEnvelope {
  const encrypt = encryptCallbackPayload(JSON.stringify(payload), AES_KEY);
  const timestamp = String(nowSec);
  const nonce = '<NONCE>';
  return {
    msg_signature: computeMsgSignature({ token: TOKEN, timestamp, nonce, encrypt }),
    timestamp,
    nonce,
    encrypt,
  };
}

describe('IM 入站回调', () => {
  it('验签失败直接拒，不进入解密与状态推进', () => {
    const now = Date.now();
    const tx = makeTx();
    const env = envelope({ idempotency_key: '<K1>', action_id: 'confirm', action_value: '<CASE-1>' }, Math.floor(now / 1000));
    const processor = new CallbackProcessor({ token: TOKEN, encodingAesKey: AES_KEY });
    const result = processor.handle({ ...env, msg_signature: 'bad-signature' }, tx, now);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('SIGNATURE_INVALID');
    }
    expect(tx.state()).toBe('awaiting_confirm');
    expect(tx.audit()).toEqual([]);
  });

  it('验签通过且 AES 解密成功，状态推进与审计各写一次', () => {
    const now = Date.now();
    const tx = makeTx();
    const processor = new CallbackProcessor({ token: TOKEN, encodingAesKey: AES_KEY });
    const env = envelope({ idempotency_key: '<K2>', action_id: 'confirm', action_value: '<CASE-2>' }, Math.floor(now / 1000));
    const result = processor.handle(env, tx, now);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.action_id).toBe('confirm');
      expect(result.auditWritten).toBe(true);
      expect(result.duplicate).toBe(false);
    }
    expect(tx.state()).toBe('confirmed');
    expect(tx.audit()).toEqual(['<K2>']);
  });

  it('重复投递按幂等键去重，只算一次确认', () => {
    const now = Date.now();
    const tx = makeTx();
    const processor = new CallbackProcessor({ token: TOKEN, encodingAesKey: AES_KEY });
    const env = envelope({ idempotency_key: '<K3>', action_id: 'confirm', action_value: '<CASE-3>' }, Math.floor(now / 1000));
    const first = processor.handle(env, tx, now);
    const second = processor.handle(env, tx, now);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.duplicate).toBe(true);
    }
    expect(tx.audit()).toEqual(['<K3>']);
  });

  it('审计写入失败时状态与审计整体回滚，不出现状态变了但没审计', () => {
    const now = Date.now();
    const tx = makeTx({ failAudit: true });
    const processor = new CallbackProcessor({ token: TOKEN, encodingAesKey: AES_KEY });
    const env = envelope({ idempotency_key: '<K4>', action_id: 'confirm', action_value: '<CASE-4>' }, Math.floor(now / 1000));
    const result = processor.handle(env, tx, now);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('TRANSACTION_ROLLED_BACK');
      expect(result.reason).toContain('AUDIT_WRITE_FAILED');
    }
    expect(tx.state()).toBe('awaiting_confirm');
    expect(tx.audit()).toEqual([]);
  });

  it('时间戳超窗与错误 AES 密钥分别拒绝', () => {
    const now = Date.now();
    const processor = new CallbackProcessor({ token: TOKEN, encodingAesKey: AES_KEY });
    const env = envelope({ idempotency_key: '<K5>', action_id: 'confirm', action_value: '<CASE-5>' }, Math.floor(now / 1000) - 600);
    const expired = processor.handle(env, makeTx(), now);
    expect(expired.ok).toBe(false);
    if (!expired.ok) {
      expect(expired.code).toBe('TIMESTAMP_EXPIRED');
    }
    const wrongKey = new CallbackProcessor({ token: TOKEN, encodingAesKey: 'Z'.repeat(43) });
    const badDecrypt = wrongKey.handle(
      envelope({ idempotency_key: '<K6>', action_id: 'confirm', action_value: '<CASE-6>' }, Math.floor(now / 1000)),
      makeTx(),
      now
    );
    expect(badDecrypt.ok).toBe(false);
  });
});
