/**
 * 入站 IM 按钮回调：验签 + AES 解密 + 重复投递幂等 + 状态/审计事务边界。
 *
 * 入站 HTTP 只服务 IM 按钮回调，不对外开业务面；同构于参考仓库
 * `packages/hl7/src/server.ts` 的 Hl7Server 监听 + 排空纪律：入口严格校验，
 * 验签失败直接拒，不把脏请求带进业务层。
 *
 * 验签采用企微回调口径：msg_signature = sha1(sort(token, timestamp, nonce, encrypt))；
 * 解密采用 AES-256-CBC（CF_IM_ENCODING_AES_KEY 为 43 位 Base64 编码串，补 "=" 后解出 32 字节密钥，
 * 前 16 字节作 IV），明文结构 = 16 字节随机前缀 + 4 字节大端长度 + msg + receiveid。
 */

import { createCipheriv, createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';

export const IM_CALLBACK_TOKEN_ENV = 'CF_IM_CALLBACK_TOKEN';
export const IM_ENCODING_AES_KEY_ENV = 'CF_IM_ENCODING_AES_KEY';

export type CallbackEnvelope = {
  msg_signature: string;
  timestamp: string;
  nonce: string;
  encrypt: string;
};

export type CallbackPayload = {
  /** 幂等键：同键重复投递只处理一次。 */
  idempotency_key: string;
  action_id: string;
  action_value: string;
  actor?: string;
  role?: string;
};

export type CallbackResult =
  | { ok: true; payload: CallbackPayload; duplicate: boolean; auditWritten: boolean }
  | { ok: false; code: 'SIGNATURE_INVALID' | 'TIMESTAMP_EXPIRED' | 'DECRYPT_FAILED' | 'PAYLOAD_INVALID' | 'TRANSACTION_ROLLED_BACK'; reason: string };

/** 计算 msg_signature（与企微回调一致）。 */
export function computeMsgSignature(input: {
  token: string;
  timestamp: string;
  nonce: string;
  encrypt: string;
}): string {
  return createHash('sha1')
    .update([input.token, input.timestamp, input.nonce, input.encrypt].sort().join(''))
    .digest('hex');
}

export function verifyCallbackSignature(
  envelope: CallbackEnvelope,
  token: string,
  nowMs = Date.now()
): { ok: true } | { ok: false; code: 'SIGNATURE_INVALID' | 'TIMESTAMP_EXPIRED'; reason: string } {
  const expected = computeMsgSignature({
    token,
    timestamp: envelope.timestamp,
    nonce: envelope.nonce,
    encrypt: envelope.encrypt,
  });
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(envelope.msg_signature, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, code: 'SIGNATURE_INVALID', reason: '回调签名不匹配，直接拒绝' };
  }
  const ts = Number(envelope.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts * 1000) > 5 * 60 * 1000) {
    return { ok: false, code: 'TIMESTAMP_EXPIRED', reason: '回调时间戳超出 5 分钟窗口' };
  }
  return { ok: true };
}

function aesKeyFromBase64(encodingAesKey: string): Buffer {
  const key = Buffer.from(`${encodingAesKey}=`, 'base64');
  if (key.length !== 32) {
    throw new Error('INVALID_ENCODING_AES_KEY: CF_IM_ENCODING_AES_KEY 不是 43 位 Base64 密钥');
  }
  return key;
}

/** AES-256-CBC 加密（供本地替身与测试构造回调）。 */
export function encryptCallbackPayload(payload: string, encodingAesKey: string, receiveId = ''): string {
  const key = aesKeyFromBase64(encodingAesKey);
  const iv = key.subarray(0, 16);
  const random = Buffer.alloc(16, 0x41);
  const body = Buffer.from(payload, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  const tail = Buffer.from(receiveId, 'utf8');
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([cipher.update(Buffer.concat([random, len, body, tail])), cipher.final()]).toString('base64');
}

/** AES-256-CBC 解密并去掉 16 字节前缀 + 4 字节长度 + receiveid。 */
export function decryptCallbackPayload(
  encrypt: string,
  encodingAesKey: string,
  expectReceiveId?: string
): string {
  const key = aesKeyFromBase64(encodingAesKey);
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
  const plain = Buffer.concat([decipher.update(Buffer.from(encrypt, 'base64')), decipher.final()]);
  if (plain.length < 20) {
    throw new Error('DECRYPT_FAILED: 明文长度不足');
  }
  const msgLen = plain.readUInt32BE(16);
  if (msgLen > plain.length - 20) {
    throw new Error('DECRYPT_FAILED: 明文长度字段越界');
  }
  const receiveId = plain.subarray(20 + msgLen).toString('utf8');
  if (expectReceiveId !== undefined && receiveId !== expectReceiveId) {
    throw new Error('DECRYPT_FAILED: receiveid 不匹配');
  }
  return plain.subarray(20, 20 + msgLen).toString('utf8');
}

export type StateAuditTransaction = {
  /** 读取当前状态快照。 */
  getState(): unknown;
  /** 写入状态。 */
  setState(state: unknown): void;
  /** 读取当前审计条数（用于回滚截断）。 */
  getAuditCount(): number;
  /** 追加审计事件；失败必须抛错。 */
  appendAudit(event: { at: string; idempotencyKey: string; action: string; result: string }): void;
  /** 按业务动作推进状态；失败必须抛错。 */
  apply(payload: CallbackPayload): unknown;
};

/** 同一个回调处理器：验签 → 解密 → 幂等 → 状态/审计事务。 */
export class CallbackProcessor {
  private readonly seen = new Map<string, CallbackResult>();
  private readonly token: string;
  private readonly encodingAesKey: string;

  constructor(options: { token: string; encodingAesKey: string }) {
    this.token = options.token;
    this.encodingAesKey = options.encodingAesKey;
  }

  handle(envelope: CallbackEnvelope, tx: StateAuditTransaction, nowMs = Date.now()): CallbackResult {
    const sig = verifyCallbackSignature(envelope, this.token, nowMs);
    if (!sig.ok) {
      return { ok: false, code: sig.code, reason: sig.reason };
    }
    let payload: CallbackPayload;
    try {
      const text = decryptCallbackPayload(envelope.encrypt, this.encodingAesKey);
      payload = JSON.parse(text) as CallbackPayload;
      if (typeof payload.idempotency_key !== 'string' || payload.idempotency_key.length === 0) {
        throw new Error('缺少 idempotency_key');
      }
    } catch (err) {
      return { ok: false, code: 'DECRYPT_FAILED', reason: (err as Error).message };
    }

    const cached = this.seen.get(payload.idempotency_key);
    if (cached) {
      return { ...cached, duplicate: true } as CallbackResult;
    }

    const beforeState = tx.getState();
    const beforeAudit = tx.getAuditCount();
    try {
      tx.apply(payload);
      tx.appendAudit({
        at: new Date().toISOString(),
        idempotencyKey: payload.idempotency_key,
        action: payload.action_id,
        result: 'ok',
      });
    } catch (err) {
      tx.setState(beforeState);
      // 回滚：尝试通过可选 truncateAudit 截掉半途写入的审计；无该能力时以 setState 回滚为准。
      const truncatable = tx as StateAuditTransaction & { truncateAudit?: (count: number) => void };
      if (typeof truncatable.truncateAudit === 'function') {
        truncatable.truncateAudit(beforeAudit);
      }
      const result: CallbackResult = {
        ok: false,
        code: 'TRANSACTION_ROLLED_BACK',
        reason: `状态推进与审计写入未同时成功，已整体回滚：${(err as Error).message}`,
      };
      return result;
    }

    const result: CallbackResult = { ok: true, payload, duplicate: false, auditWritten: true };
    this.seen.set(payload.idempotency_key, result);
    return result;
  }
}
