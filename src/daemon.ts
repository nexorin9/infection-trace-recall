/**
 * 常驻 daemon 组装：watcher + 巡检 + 重投队列 + IM 回调接收器。
 *
 * 不对外开业务 HTTP 面：唯一入站 HTTP 是 IM 按钮回调接收器（验签 → 解密 → 幂等 → 状态/审计事务）。
 * SIGTERM 优雅停机：先停止新任务、关闭回调接收器，再排空在途回执（含重投队列），超时才强制退出。
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';

import { loadConfig, type AppConfig } from './config.js';
import { CallbackProcessor, type CallbackEnvelope } from './im/callback.js';
import { CssdDropWatcher } from './ops/watcher.js';
import { runPatrol, type PatrolResult } from './ops/patrol.js';
import { RetryQueue, type RetrySendPort } from './report/retry-queue.js';
import { OutboundReportClient } from './report/outbound.js';
import { runStateAudit } from './store/audit.js';
import { openDatabase } from './store/db.js';
import type { StoreDb } from './store/schema.js';

export type DaemonResponsibilities = {
  watcher: boolean;
  patrol: boolean;
  retryQueue: boolean;
  callbackReceiver: boolean;
};

export type DaemonStatus = {
  running: boolean;
  responsibilities: DaemonResponsibilities;
  startedAt: string;
  stoppedAt: string | null;
  drained: number;
  signal: string | null;
};

export type DaemonOptions = {
  config?: AppConfig;
  db?: StoreDb;
  dropDir?: string;
  watcherPollMs?: number;
  patrolIntervalMs?: number;
  retryFlushMs?: number;
  /** 回调接收器端口；默认 0 由系统分配临时端口，避免测试端口冲突。 */
  callbackPort?: number;
  onDigest?: (result: PatrolResult) => void | Promise<void>;
  onEscalation?: (input: { idempotencyKey: string; caseNo: string; text: string }) => void | Promise<void>;
  sendReport?: RetrySendPort;
  drainTimeoutMs?: number;
};

export type DaemonHandle = {
  start(): Promise<void>;
  stop(signal?: string): Promise<{ drained: number; inFlight: number }>;
  status(): DaemonStatus;
  callbackAddress(): string | null;
  readonly watcher: CssdDropWatcher;
  readonly retryQueue: RetryQueue;
  readonly callbackProcessor: CallbackProcessor;
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk as Buffer)));
    req.on('error', reject);
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

export function createDaemon(options: DaemonOptions = {}): DaemonHandle {
  const config = options.config ?? loadConfig();
  const db = options.db ?? openDatabase(config.CF_DB_PATH);
  const ownsDb = options.db === undefined;
  const watcher = new CssdDropWatcher(db);
  const retryQueue = new RetryQueue({ maxAttempts: config.CF_RETRY_MAX_ATTEMPTS });
  const callbackProcessor = new CallbackProcessor({
    token: config.CF_IM_CALLBACK_TOKEN,
    encodingAesKey: config.CF_IM_ENCODING_AES_KEY,
  });
  const outboundClient = new OutboundReportClient({
    baseUrl: config.CF_INFECTION_BASE_URL,
    apiToken: config.CF_INFECTION_API_TOKEN,
  });
  const sendReport = options.sendReport ?? outboundClient.send.bind(outboundClient);

  const timers: Array<ReturnType<typeof setInterval>> = [];
  let callbackState = '';
  const inFlight = new Set<Promise<unknown>>();
  let running = false;
  let server: Server | undefined;
  let startedAt = '';
  let stoppedAt: string | null = null;
  let drained = 0;
  let signal: string | null = null;

  const track = <T>(promise: Promise<T>): Promise<T> => {
    inFlight.add(promise);
    void promise.finally(() => {
      inFlight.delete(promise);
      drained += 1;
    });
    return promise;
  };

  const handleCallback = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== 'POST' || req.url !== '/im/callback') {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, code: 'NOT_FOUND' }));
        return;
      }
      const envelope = JSON.parse(await readBody(req)) as CallbackEnvelope;
      const result = callbackProcessor.handle(envelope, {
        getState: () => callbackState,
        setState: (state) => {
          callbackState = String(state);
        },
        getAuditCount: () => (db.prepare('SELECT COUNT(*) AS n FROM run_events').get() as { n: number }).n,
        appendAudit: (event) => {
          runStateAudit(db, (tx) => {
            tx.appendEvent({
              runId: 'CALLBACK',
              at: event.at,
              type: 'human_confirm',
              node: 'callback',
              actor: event.action,
              code: event.result,
              detail: event.idempotencyKey,
              retryCount: 0,
            });
          });
        },
        apply: () => {
          // 回调的业务状态推进由上层事务负责，此处保持事务边界校验与审计一致。
        },
      });
      res.writeHead(result.ok ? 200 : 400, { 'content-type': 'application/json; charset=utf-8' });
      // 不回显明文回调载荷，避免 PHI / 凭据泄露。
      res.end(JSON.stringify({ ok: result.ok, code: result.ok ? 'OK' : result.code, reason: result.ok ? '' : result.reason }));
    } catch (err) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, code: 'PAYLOAD_INVALID', reason: (err as Error).message }));
    }
  };

  return {
    watcher,
    retryQueue,
    callbackProcessor,
    async start() {
      if (running) return;
      running = true;
      startedAt = new Date().toISOString();
      stoppedAt = null;

      // 1) CSSD 投递目录 watcher
      watcher.start(options.dropDir ?? config.CF_CSSD_DROP_DIR, options.watcherPollMs ?? config.CF_WATCHER_POLL_MS);
      // 2) 定时巡检 + 日报
      timers.push(
        setInterval(() => {
          void track(
            Promise.resolve()
              .then(() => runPatrol(db, { confirmTimeoutMs: config.CF_PATROL_CONFIRM_TIMEOUT_MS, reportTimeoutMs: config.CF_PATROL_REPORT_TIMEOUT_MS }))
              .then((result) => options.onDigest?.(result))
              .catch(() => undefined)
          );
        }, options.patrolIntervalMs ?? config.CF_PATROL_INTERVAL_MS)
      );
      // 3) 重投队列冲刷
      timers.push(
        setInterval(() => {
          void track(
            retryQueue.flush(sendReport, (escalation) => options.onEscalation?.(escalation)).catch(() => undefined)
          );
        }, options.retryFlushMs ?? 5000)
      );
      timers.forEach((timer) => timer.unref?.());

      // 4) IM 回调接收器（唯一入站 HTTP 面）
      await new Promise<void>((resolve, reject) => {
        server = createServer((req, res) => {
          void track(handleCallback(req, res));
        });
        server.once('error', reject);
        server.listen(options.callbackPort ?? 0, '127.0.0.1', () => resolve());
      });
    },
    async stop(stopSignal = 'SIGTERM') {
      signal = stopSignal;
      running = false;
      stoppedAt = new Date().toISOString();
      for (const timer of timers) clearInterval(timer);
      timers.length = 0;
      watcher.stop();
      if (server) {
        const closing = server;
        server = undefined;
        await new Promise<void>((resolve) => closing.close(() => resolve()));
      }
      // 排空在途回执：等所有进行中的回调处理与重投完成，最多等 drainTimeoutMs。
      const started = Date.now();
      const timeout = options.drainTimeoutMs ?? config.CF_DRAIN_TIMEOUT_MS;
      while (inFlight.size > 0 && Date.now() - started < timeout) {
        await Promise.race([Promise.allSettled([...inFlight]), delay(20)]);
      }
      if (ownsDb) db.close();
      return { drained, inFlight: inFlight.size };
    },
    status(): DaemonStatus {
      return {
        running,
        responsibilities: {
          watcher: true,
          patrol: timers.length >= 1,
          retryQueue: timers.length >= 2,
          callbackReceiver: server !== undefined,
        },
        startedAt,
        stoppedAt,
        drained,
        signal,
      };
    },
    callbackAddress(): string | null {
      if (!server) return null;
      const addr = server.address() as AddressInfo;
      return `http://127.0.0.1:${addr.port}`;
    },
  };
}

/** 进程入口装配：SIGTERM / SIGINT 先排空在途回执再退出。 */
export async function startDaemon(options: DaemonOptions = {}): Promise<DaemonHandle> {
  const daemon = createDaemon(options);
  await daemon.start();
  const onSignal = (sig: string): void => {
    void daemon.stop(sig).then(({ drained: n, inFlight: left }) => {
      console.log(JSON.stringify({ event: 'daemon_stopped', signal: sig, drained: n, inFlight: left }));
      process.exitCode = left === 0 ? 0 : 1;
    });
  };
  process.once('SIGTERM', () => onSignal('SIGTERM'));
  process.once('SIGINT', () => onSignal('SIGINT'));
  return daemon;
}

if (process.argv[1] && import.meta.url === `file:///${resolve(process.argv[1]).replace(/\\/gu, '/').replace(/^\/+/u, '')}`) {
  startDaemon().catch((err) => {
    console.error(`DAEMON_START_FAILED: ${(err as Error).message}`);
    process.exitCode = 1;
  });
}
