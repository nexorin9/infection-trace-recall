/**
 * 任务 47：常驻 daemon 组装 + 优雅停机 + 运维 CLI 验证。
 * 断言：启动即组装四个常驻职责 / SIGTERM 排空在途回执后退出 / 缺少凭据时启动失败并点名 / 五个 CLI 子命令可用。
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadConfig, sampleCredentialEnv } from '../src/config.js';
import { createDaemon } from '../src/daemon.js';
import { advanceStateWithAudit } from '../src/store/audit.js';
import { createStoreDb, migrate } from '../src/store/schema.js';

const CLI = resolve(process.cwd(), 'dist/cli.js');

function cli(args: string[]): string {
  return execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: process.cwd() });
}

describe('daemon 启动与四职责组装', () => {
  it('启动后 watcher / patrol / retryQueue / callbackReceiver 均在位', async () => {
    const db = createStoreDb(':memory:');
    migrate(db);
    const daemon = createDaemon({ config: loadConfig(sampleCredentialEnv()), db, callbackPort: 0 });
    await daemon.start();

    const status = daemon.status();
    expect(status.running).toBe(true);
    expect(status.responsibilities).toEqual({
      watcher: true,
      patrol: true,
      retryQueue: true,
      callbackReceiver: true,
    });
    expect(daemon.callbackAddress()).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);

    const { drained, inFlight } = await daemon.stop('SIGTERM');
    expect(inFlight).toBe(0);
    expect(drained).toBeGreaterThanOrEqual(0);
    expect(daemon.status().running).toBe(false);
    expect(daemon.status().stoppedAt).toBeTruthy();
    db.close();
  });

  it('SIGTERM 先排空在途回执再退出', async () => {
    const db = createStoreDb(':memory:');
    migrate(db);
    let sendFinished = false;
    const daemon = createDaemon({
      config: loadConfig(sampleCredentialEnv()),
      db,
      callbackPort: 0,
      retryFlushMs: 20,
      patrolIntervalMs: 60_000,
      sendReport: async () => {
        await new Promise((r) => setTimeout(r, 120));
        sendFinished = true;
        return { ok: true, receiptNo: 'R-DRAIN-1' };
      },
    });
    await daemon.start();
    daemon.retryQueue.enqueue({
      caseNo: 'CASE-DRAIN',
      chainVersion: 'v1',
      record: { case_no: 'CASE-DRAIN', chain_version: 'v1' },
    } as Parameters<typeof daemon.retryQueue.enqueue>[0]);
    await new Promise((r) => setTimeout(r, 40));

    const result = await daemon.stop('SIGTERM');
    expect(sendFinished).toBe(true);
    expect(result.inFlight).toBe(0);
    expect(result.drained).toBeGreaterThanOrEqual(1);
    expect(daemon.status().signal).toBe('SIGTERM');
    db.close();
  });

  it('缺少凭据时启动失败并点名缺项', () => {
    const backup: Record<string, string | undefined> = {};
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('CF_')) {
        backup[key] = process.env[key];
        delete process.env[key];
      }
    }
    try {
      const db = createStoreDb(':memory:');
      migrate(db);
      expect(() => createDaemon({ db })).toThrow('CONFIG_MISSING_CREDENTIALS');
      expect(() => createDaemon({ db })).toThrow('CF_HIS_DSN');
      db.close();
    } finally {
      Object.assign(process.env, backup);
    }
  });
});

describe('运维 CLI 五个子命令', () => {
  it('status / trace / retry / export / replay 均可用', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-cli-'));
    const dbPath = join(dir, 'state.db');
    const db = createStoreDb(dbPath);
    migrate(db);
    advanceStateWithAudit(db, {
      runId: 'RUN-1',
      caseNo: 'CASE-1',
      chainVersion: 'v1',
      nextState: 'tracing',
      event: { runId: 'RUN-1', type: 'fetch_request', node: 'case', actor: 'system', code: 'OK', detail: 'trace', retryCount: 0 },
    });
    db.prepare(
      "INSERT INTO run_nodes (run_id, node, acceptance, application, reason_code, value) VALUES ('RUN-1', 'case', 'accepted', 'pending', '', '')"
    ).run();
    db.prepare(
      "INSERT INTO idempotency_keys (scope, key, state, expires_at, terminal, created_at) VALUES ('report', 'CASE-1|v1', 'pending', '', 0, '2024-03-01T00:00:00.000Z')"
    ).run();
    db.close();

    const statusOut = cli(['status', '--db', dbPath, '--json']);
    expect(JSON.parse(statusOut).runsByState).toEqual({ tracing: 1 });

    const traceOut = cli(['trace', '--drop-dir', 'tests/fixtures/cssd', '--out', join(dir, 'verdicts.csv')]);
    expect(traceOut).toContain('判定统计：');
    expect(readFileSync(join(dir, 'verdicts.csv'), 'utf8').startsWith('\uFEFF')).toBe(true);

    const retryOut = cli(['retry', '--db', dbPath, 'list']);
    expect(retryOut).toContain('CASE-1|v1');

    const exportOut = cli(['export', '--db', dbPath, '--kind', 'inventory', '--out', join(dir, 'inventory.csv')]);
    expect(exportOut).toContain('已导出 inventory');
    expect(readFileSync(join(dir, 'inventory.csv'), 'utf8').startsWith('\uFEFF')).toBe(true);

    const replayOut = cli(['replay', '--db', dbPath, '--run', 'RUN-1']);
    expect(replayOut).toContain('只读重放 run=RUN-1');
    expect(replayOut).toContain('seq=1');

    const resolveOut = cli(['retry', '--db', dbPath, '--key', 'CASE-1|v1', '--receipt', 'R-MANUAL-1']);
    expect(resolveOut).toContain('R-MANUAL-1');

    rmSync(dir, { recursive: true, force: true });
  });
});
