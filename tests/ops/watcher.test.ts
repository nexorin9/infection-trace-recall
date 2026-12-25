/**
 * 任务 45：CSSD 投递目录 watcher + 月度增量入库验证。
 * 四类用例：新增文件入库 / 重复投递不重复入库 / 10 万行导入耗时与内存峰值 / 脏文件整体拒绝。
 */

import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';

import { CssdDropWatcher, computeFileFingerprint } from '../../src/ops/watcher.js';
import { createStoreDb, migrate, type StoreDb } from '../../src/store/schema.js';

function freshDb(): StoreDb {
  const db = createStoreDb(':memory:');
  migrate(db);
  return db;
}

function tempDir(prefix = 'cf-watcher-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function partitionCount(db: StoreDb, month: string): number {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(`cssd_ledger_${month}`) as { name: string } | undefined;
  if (!table) return 0;
  return (db.prepare(`SELECT COUNT(*) AS n FROM cssd_ledger_${month}`).get() as { n: number }).n;
}

describe('ops/watcher 新增文件入库与重复投递', () => {
  it('新增文件按灭菌月份分区入库，同指纹重复投递不产生第二条', async () => {
    const dir = tempDir();
    const db = freshDb();
    const watcher = new CssdDropWatcher(db);
    const file = join(dir, 'ledger-small.csv');
    writeFileSync(
      file,
      [
        '批号,灭菌器编号,灭菌日期,灭菌员,器械包名称,手术台次,领用时间',
        'B20240301-001,SSD-A01,2024-03-01,OP1,基础包,OR-1-20240301-0800,2024-03-01T08:00:00',
        'B20240402-002,SSD-A02,2024-04-02,OP1,骨科包,OR-2-20240402-0930,2024-04-02T09:30:00',
      ].join('\n') + '\n',
      'utf8'
    );

    const first = await watcher.pollOnce(dir);
    expect(first).toHaveLength(1);
    expect(first[0]?.status).toBe('imported');
    expect(first[0]?.rowCount).toBe(2);
    expect(partitionCount(db, '202403')).toBe(1);
    expect(partitionCount(db, '202404')).toBe(1);

    const second = await watcher.pollOnce(dir);
    expect(second[0]?.status).toBe('duplicate');
    expect(second[0]?.rowCount).toBe(0);
    expect(partitionCount(db, '202403')).toBe(1);
    expect(partitionCount(db, '202404')).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM cssd_imports').get() as { n: number }).n).toBe(1);

    // 指纹四元组稳定可复核
    const fp = await computeFileFingerprint(file);
    expect(fp.fileName).toBe('ledger-small.csv');
    expect(fp.sha256).toHaveLength(64);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('GB18030 编码的台账可流式解码入库', async () => {
    const dir = tempDir();
    const db = freshDb();
    const file = join(dir, 'gb18030.csv');
    const content = '批号,灭菌器编号,灭菌日期,器械包名称,手术台次\nB20240501-001,SSD-A01,2024-05-01,骨科包,OR-1\n';
    writeFileSync(file, iconv.encode(content, 'gb18030'));
    const result = await new CssdDropWatcher(db).importFile(file);
    expect(result.status).toBe('imported');
    expect(result.rowCount).toBe(1);
    expect(partitionCount(db, '202405')).toBe(1);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('ops/watcher 10 万行级流式导入', () => {
  it('10 万行导入成功，内存峰值不随行数线性增长，并记录行/秒与峰值', async () => {
    const sampleSizes = [10_000, 100_000];
    const metrics: Array<{ rows: number; rowsPerSec: number; heapDeltaMb: number; peakDeltaMb: number }> = [];

    for (const rows of sampleSizes) {
      const dir = tempDir();
      const db = freshDb();
      const file = join(dir, 'ledger-100k.csv');
      writeFileSync(file, '批号,灭菌器编号,灭菌日期,灭菌员,器械包名称,手术台次,领用时间\n', 'utf8');
      // 测试夹具按 1000 行分块生成，避免夹具自身堆积内存影响峰值观测。
      for (let start = 1; start <= rows; start += 1000) {
        const chunk: string[] = [];
        for (let i = start; i < Math.min(start + 1000, rows + 1); i += 1) {
          const month = String(1 + (i % 12)).padStart(2, '0');
          const day = String(1 + (i % 28)).padStart(2, '0');
          chunk.push(
            `B2024${month}${day}-${String((i % 999) + 1).padStart(3, '0')},SSD-${String(1 + (i % 6)).padStart(2, '0')},2024-${month}-${day},OP1,基础包,OR-1-2024${month}${day}-0800,2024-${month}-${day}T08:00:00`
          );
        }
        appendFileSync(file, `${chunk.join('\n')}\n`, 'utf8');
      }
      const watcher = new CssdDropWatcher(db);

      const baselineHeap = process.memoryUsage().heapUsed;
      let peakHeap = baselineHeap;
      const sampler = setInterval(() => {
        peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
      }, 10);
      const result = await watcher.importFile(file);
      clearInterval(sampler);
      peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);

      expect(result.status).toBe('imported');
      expect(result.rowCount).toBe(rows);
      const total = (db.prepare('SELECT SUM(row_count) AS n FROM cssd_partitions').get() as { n: number }).n;
      expect(total).toBe(rows);
      const MB = 1024 * 1024;
      metrics.push({
        rows,
        rowsPerSec: result.rowsPerSec,
        heapDeltaMb: Number(((process.memoryUsage().heapUsed - baselineHeap) / MB).toFixed(2)),
        peakDeltaMb: Number(((peakHeap - baselineHeap) / MB).toFixed(2)),
      });
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }

    const [small, large] = metrics as [
      { rows: number; rowsPerSec: number; heapDeltaMb: number; peakDeltaMb: number },
      { rows: number; rowsPerSec: number; heapDeltaMb: number; peakDeltaMb: number },
    ];
    // 线性增长会是 ~10 倍；流式导入峰值应远低于线性比例。
    expect(large.peakDeltaMb).toBeLessThan(small.peakDeltaMb * 3 + 30);
    expect(large.peakDeltaMb).toBeLessThan(80);
    expect(large.rowsPerSec).toBeGreaterThan(1000);
    console.log(`WATCHER_CAPACITY ${JSON.stringify(metrics)}`);
  }, 60_000);
});

describe('ops/watcher 脏数据整体拒绝', () => {
  it('截断行与缺列文件整体拒绝入库并记失败行', async () => {
    const dir = tempDir();
    const db = freshDb();
    const watcher = new CssdDropWatcher(db);

    const truncated = join(dir, 'truncated.csv');
    writeFileSync(
      truncated,
      '批号,灭菌器编号,灭菌日期,手术台次\nB20240301-001,SSD-A01,2024-03-01,OR-1\nB20240301-002,SSD-A01,2024-03-01\n',
      'utf8'
    );
    const r1 = await watcher.importFile(truncated);
    expect(r1.status).toBe('rejected');
    expect(r1.reason).toBe('DIRTY_LEDGER_REJECTED');
    expect(r1.failedRows.some((f) => f.code === 'ROW_TRUNCATED')).toBe(true);
    expect(partitionCount(db, '202403')).toBe(0);

    const missingCol = join(dir, 'missing-col.csv');
    writeFileSync(missingCol, '批号,灭菌器编号,灭菌日期\nB20240301-001,SSD-A01,2024-03-01\n', 'utf8');
    const r2 = await watcher.importFile(missingCol);
    expect(r2.status).toBe('rejected');
    expect(r2.failedRows.some((f) => f.code === 'COLUMN_MISSING')).toBe(true);
    expect((db.prepare('SELECT COUNT(*) AS n FROM cssd_imports WHERE status = \'rejected\'').get() as { n: number }).n).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS n FROM cssd_ledger_template').get() as { n: number }).n).toBe(0);

    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
