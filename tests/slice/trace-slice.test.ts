/**
 * 任务 1 竖切的验收测试。
 *
 * 这一组断言守的是产品最要紧的一条纪律：**脏台账必须显式报错，不许静默丢弃**。
 * 台账里截断的行、批号写坏的行、三元键缺一分的行，全部要落成带原因码的
 * `rejected` 记录；只有这样，院感专职看到的「没关联上」才不等于「被吞了」。
 *
 * 机制同构说明（源产品 → 本产品）：源产品的私有协议字节流解析器对非法字节序列
 * 拒绝并告警，不让损坏数据静默混进结果（`packages/agent/src/bytestream.ts`）。
 * 本测试是这条纪律在院内台账场景下的对照测试。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { replayAnchor } from '../../src/keys/evidence.js';
import { parseCssdLedger } from '../../src/sources/cssd-drop.js';
import { linkBatchRows, type BatchLinkResult } from '../../src/trace/link-batch.js';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..', '..');
const cssdDir = join(projectRoot, 'tests', 'fixtures', 'cssd');
/** 投递目录里的 GB18030 台账（中文 Windows 导出物，含生僻字）。 */
const gb18030Ledger = join(cssdDir, '批次台账-样例.csv');

function loadResults(): BatchLinkResult[] {
  const parse = parseCssdLedger(gb18030Ledger);
  return linkBatchRows(parse);
}

describe('CSSD 台账解析：脏形态必须显式报错', () => {
  it('按 GB18030 解码，识别出三层表头的真正列名行', () => {
    const parse = parseCssdLedger(gb18030Ledger);
    expect(parse.encoding).toBe('gb18030');
    // 第 1–4 行是标题行 / 导出日期 / 分组行，第 5 行才是列名行。
    expect(parse.headerLine).toBe(5);
    expect(parse.rows.length).toBe(10);
  });

  it('生僻字解码正确（郜 / 昝 / 冼），不被写成替换字符', () => {
    const parse = parseCssdLedger(gb18030Ledger);
    const raw = parse.rows.map((row) => row.evidence.rawLine).join('\n');
    expect(raw).toContain('郜某某');
    expect(raw).toContain('昝某某');
    expect(raw).not.toContain('�');
  });

  it('末行截断被显式拒绝为 ROW_TRUNCATED，而不是被丢弃', () => {
    const parse = parseCssdLedger(gb18030Ledger);
    const truncated = parse.issues.filter((issue) => issue.code === 'ROW_TRUNCATED');
    expect(truncated.length).toBe(1);
    expect(truncated[0]?.lineNo).toBe(16);

    const results = loadResults();
    const rejectedTruncated = results.filter((r) => r.reason.includes('ROW_TRUNCATED'));
    expect(rejectedTruncated.length).toBe(1);
    expect(rejectedTruncated[0]?.verdict).toBe('rejected');
  });

  it('批号写坏（月份 13）被显式拒绝为 INVALID_LOT_NO', () => {
    const results = loadResults();
    const invalid = results.filter((r) => r.reason.includes('INVALID_LOT_NO'));
    expect(invalid.length).toBe(1);
    expect(invalid[0]?.verdict).toBe('rejected');
    expect(invalid[0]?.basisLine).toBe(15);
  });

  it('三元键缺一分量被显式拒绝为 KEY_INCOMPLETE，并点名缺哪个分量', () => {
    const results = loadResults();
    const incomplete = results.filter((r) => r.reason.includes('KEY_INCOMPLETE'));
    expect(incomplete.length).toBe(1);
    expect(incomplete[0]?.reason).toContain('sterilizer_id');
    expect(incomplete[0]?.verdict).toBe('rejected');
  });
});

describe('批次号归一化：异写必须收敛到同一个三元键', () => {
  it('前导零 / 连字符 / 年份简写三种异写收敛到同一批', () => {
    const results = loadResults();
    const sameBatch = results.filter((r) => r.lotNo === 'B-20240301-001');
    // B20240301-001 / B20240301-001 / B20240301-1 三行写法不同，同一个批次。
    expect(sameBatch.length).toBe(3);
    expect(new Set(sameBatch.map((r) => r.sterilizerId)).size).toBe(1);
    expect(new Set(sameBatch.map((r) => r.sterilizeDate)).size).toBe(1);
  });

  it('年份简写 B240302-003 展开成 2024-03-02', () => {
    const results = loadResults();
    const abbreviated = results.find((r) => r.rawLotNo === 'B240302-003');
    expect(abbreviated?.lotNo).toBe('B-20240302-003');
    expect(abbreviated?.sterilizeDate).toBe('2024-03-02');
  });

  it('重复批次号只产出一条批次，第二条判为 duplicate', () => {
    const results = loadResults();
    const duplicates = results.filter((r) => r.verdict === 'duplicate');
    expect(duplicates.length).toBe(1);
    expect(duplicates[0]?.reason).toContain('DUPLICATE_KEY');
    // 同一台次 + 同一批次只有一条 linked，重复行不额外算一条批次。
    const linkedForSame = results.filter(
      (r) => r.verdict === 'linked' && r.orNo === 'OR20240308001' && r.lotNo === 'B-20240305-004'
    );
    expect(linkedForSame.length).toBe(1);
  });

  it('合并单元格续行继承批次级取值，但新批次的空列不继承', () => {
    const results = loadResults();
    // 第 12 行是 Excel 纵向合并出来的续行：批号空，继承上一批次 → linked。
    const merged = results.find((r) => r.basisLine === 12);
    expect(merged?.verdict).toBe('linked');
    expect(merged?.lotNo).toBe('B-20240305-004');
    expect(merged?.sterilizerId).toBe('SSD-B02');
    // 第 14 行是新批次 B20240306-005，灭菌器编号真的缺 → 不许继承上一批次。
    const newBatch = results.find((r) => r.basisLine === 14);
    expect(newBatch?.verdict).toBe('rejected');
    expect(newBatch?.sterilizerId).toBe('');
  });
});

describe('证据锚点：每条结论都能点回原文行', () => {
  it('锚点回放与原文行逐字相等', () => {
    const results = loadResults();
    const linked = results.filter((r) => r.verdict === 'linked' && r.evidence);
    expect(linked.length).toBeGreaterThan(0);
    for (const result of linked) {
      const replay = replayAnchor(result.evidence!);
      expect(replay.ok).toBe(true);
      expect(replay.rawLine).toBe(result.evidence!.rawLine);
      expect(replay.rawLine).toContain(result.orNo);
    }
  });
});

describe('端到端竖切：一条命令产出可核对产物', () => {
  const outPath = join(projectRoot, 'out', 'verdicts.csv');
  const cliPath = join(projectRoot, 'dist', 'cli.js');

  it('CLI 跑通并产出带 basis_line 与 source_file 的判定', () => {
    expect(existsSync(cliPath)).toBe(true);
    rmSync(outPath, { force: true });

    const stdout = execFileSync(
      'node',
      [cliPath, 'trace', '--drop-dir', cssdDir, '--out', outPath],
      { encoding: 'utf-8' }
    );
    expect(stdout).toContain('判定统计');

    const csv = readFileSync(outPath, 'utf-8');
    const lines = csv.trim().split('\n');
    expect(lines[0]).toContain('basis_line');
    expect(lines[0]).toContain('source_file');
    // 至少一条带 basis_line 与 source_file 的判定。
    const dataRows = lines.slice(1);
    expect(dataRows.length).toBeGreaterThan(0);
    for (const row of dataRows) {
      expect(row).toMatch(/,\d+,[^,]*\.csv,/u);
    }
    expect(csv).toContain('ROW_TRUNCATED');
    expect(csv).toContain('INVALID_LOT_NO');
    expect(csv).toContain('KEY_INCOMPLETE');
  });

  it('重复运行结果逐行一致（幂等）', () => {
    const first = readFileSync(outPath, 'utf-8');
    execFileSync('node', [cliPath, 'trace', '--drop-dir', cssdDir, '--out', outPath], {
      encoding: 'utf-8',
    });
    const second = readFileSync(outPath, 'utf-8');
    expect(second).toBe(first);
  });
});
