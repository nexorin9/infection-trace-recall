#!/usr/bin/env node
/**
 * 运维 CLI：status / trace / retry / export / replay。
 * 是常驻 daemon 的运维与排障通道，不打开业务面；凭据只读环境变量，不落配置文件。
 */

import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { collectStoredEvents } from './store/audit.js';
import { openDatabase } from './store/db.js';
import { writeExport, type ExportKind } from './ops/exporter.js';
import { LedgerParseError, parseCssdLedger } from './sources/cssd-drop.js';
import { linkBatchRows, type BatchLinkResult, type LinkVerdict } from './trace/link-batch.js';

const USAGE = `医院感染批次追溯与召回系统 · 运维 CLI

用法：
  node dist/cli.js <子命令> [参数]

子命令：
  status    查看本机 SQLite 状态（run 状态分布、分区行数、事件数、幂等键数）
  trace     读消毒供应室批次台账，产出「台次 ↔ 批次」关联判定 CSV
  retry     列出待重投幂等键（list）或人工补报回填回执号（resolve）
  export    导出清单/事件链/台账（CSV 带 UTF-8 BOM，或 JSON）
  replay    按 run_id 只读重放事件链与关联链，不改业务状态

参数：
  --db <路径>            本机 SQLite 路径（默认取 CF_DB_PATH，或 .data/state.db）
  --drop-dir <目录>      trace 的批次台账投递目录
  --out <文件>           输出路径（CSV / JSON）
  --strict               trace 存在 rejected 行时以退出码 2 结束
  --run <run_id>         指定 run
  --kind <类型>          export 类型：inventory | events | ledger（默认 inventory）
  --month <YYYYMM>       export ledger 的灭菌月份
  --key <幂等键>         retry resolve 的幂等键
  --receipt <回执号>     retry resolve 回填的应用级回执号
  --json                 以 JSON 行输出
  -h, --help             显示本帮助

示例：
  node dist/cli.js status --db .data/state.db
  node dist/cli.js trace --drop-dir tests/fixtures/cssd --out out/verdicts.csv
  node dist/cli.js retry --db .data/state.db list
  node dist/cli.js export --db .data/state.db --kind inventory --out out/inventory.csv
  node dist/cli.js replay --db .data/state.db --run RUN-1
`;

type CliArgs = {
  command: string;
  action?: string | undefined;
  db?: string | undefined;
  dropDir?: string | undefined;
  out?: string | undefined;
  run?: string | undefined;
  kind?: string | undefined;
  month?: string | undefined;
  key?: string | undefined;
  receipt?: string | undefined;
  strict: boolean;
  json: boolean;
};

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { command: '', strict: false, json: false };
  const tokens = [...argv];
  args.command = tokens.shift() ?? '';
  const valueFlags = new Set(['--db', '--drop-dir', '--out', '--run', '--kind', '--month', '--key', '--receipt']);
  while (tokens.length > 0) {
    const token = tokens.shift() as string;
    if (token === '--strict') {
      args.strict = true;
    } else if (token === '--json') {
      args.json = true;
    } else if (valueFlags.has(token)) {
      const key = token.slice(2).replace(/-([a-z])/gu, (_, ch: string) => ch.toUpperCase()) as
        | 'db'
        | 'dropDir'
        | 'out'
        | 'run'
        | 'kind'
        | 'month'
        | 'key'
        | 'receipt';
      args[key] = tokens.shift();
    } else if (token === '-h' || token === '--help') {
      args.command = 'help';
    } else if (token === 'list' || token === 'resolve') {
      args.action = token;
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  return args;
}

function csvCell(value: string): string {
  if (/[",\r\n]/u.test(value)) {
    return `"${value.replace(/"/gu, '""')}"`;
  }
  return value;
}

const OUTPUT_COLUMNS = [
  'or_no',
  'lot_no',
  'raw_lot_no',
  'sterilizer_id',
  'sterilize_date',
  'verdict',
  'basis_line',
  'source_file',
  'reason',
] as const;

function toCsvRow(result: BatchLinkResult): string {
  const cells: string[] = [
    result.orNo,
    result.lotNo,
    result.rawLotNo,
    result.sterilizerId,
    result.sterilizeDate,
    result.verdict,
    String(result.basisLine),
    result.sourceFile,
    result.reason,
  ];
  return cells.map(csvCell).join(',');
}

function listLedgerFiles(dropDir: string): string[] {
  const entries = readdirSync(dropDir).filter((name) => /\.csv$/iu.test(name));
  return entries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function runTrace(args: CliArgs): number {
  if (!args.dropDir || !args.out) {
    console.error('缺少参数：--drop-dir 与 --out 均为必填');
    console.error(USAGE);
    return 1;
  }

  const dropDir = resolve(args.dropDir);
  const outPath = resolve(args.out);
  let files: string[];
  try {
    if (!statSync(dropDir).isDirectory()) {
      throw new Error('不是目录');
    }
    files = listLedgerFiles(dropDir);
  } catch (err) {
    console.error(`投递目录不可读：${dropDir}（${(err as Error).message}）`);
    return 1;
  }

  const results: BatchLinkResult[] = [];
  console.log('医院感染批次追溯 —— 台次 ↔ 批次 关联切片');
  console.log(`投递目录：${relative(process.cwd(), dropDir) || '.'}`);

  for (const name of files) {
    const absPath = join(dropDir, name);
    const displayPath = relative(process.cwd(), absPath) || name;
    try {
      const parse = parseCssdLedger(absPath);
      const linked = linkBatchRows(parse);
      // 产物里的来源路径走相对路径：绝对路径既不可跨机器核对，也会被写进派生产物。
      for (const item of linked) {
        item.sourceFile = displayPath;
      }
      results.push(...linked);
      console.log(
        `  文件 ${displayPath}  编码 ${parse.encoding}  表头第 ${parse.headerLine} 行  记录 ${parse.rows.length} 行  判定 ${linked.length} 条`
      );
    } catch (err) {
      const code = err instanceof LedgerParseError ? err.code : 'PARSE_FAILED';
      const message = err instanceof LedgerParseError ? err.message : (err as Error).message;
      results.push({
        orNo: '',
        lotNo: '',
        rawLotNo: '',
        sterilizerId: '',
        sterilizeDate: '',
        verdict: 'rejected',
        reason: `${code}: ${message}`,
        basisLine: 0,
        sourceFile: displayPath,
      });
      console.log(`  文件 ${displayPath}  解析失败：${code}`);
    }
  }

  results.sort((a, b) => {
    if (a.sourceFile !== b.sourceFile) {
      return a.sourceFile < b.sourceFile ? -1 : 1;
    }
    return a.basisLine - b.basisLine;
  });

  const counts = new Map<LinkVerdict, number>();
  for (const result of results) {
    counts.set(result.verdict, (counts.get(result.verdict) ?? 0) + 1);
  }
  const summary = (['linked', 'duplicate', 'unlinked', 'rejected'] as LinkVerdict[])
    .map((verdict) => `${verdict}=${counts.get(verdict) ?? 0}`)
    .join(' ');

  mkdirSync(dirname(outPath), { recursive: true });
  const lines = [OUTPUT_COLUMNS.join(','), ...results.map(toCsvRow)];
  writeFileSync(outPath, `\uFEFF${lines.join('\n')}\n`, 'utf-8');

  console.log(`判定统计：${summary}`);
  console.log(`输出：${relative(process.cwd(), outPath) || outPath}（${results.length} 行）`);

  if (args.strict && (counts.get('rejected') ?? 0) > 0) {
    console.error(`存在 ${counts.get('rejected')} 条 rejected 记录（--strict 模式）`);
    return 2;
  }
  return 0;
}

function dbPathFrom(args: CliArgs): string {
  return resolve(args.db ?? process.env.CF_DB_PATH ?? '.data/state.db');
}

function runStatus(args: CliArgs): number {
  const db = openDatabase(dbPathFrom(args));
  const states = db.prepare('SELECT state, COUNT(*) AS n FROM runs GROUP BY state ORDER BY state').all() as Array<{
    state: string;
    n: number;
  }>;
  const events = (db.prepare('SELECT COUNT(*) AS n FROM run_events').get() as { n: number }).n;
  const idempotency = (db.prepare('SELECT COUNT(*) AS n FROM idempotency_keys').get() as { n: number }).n;
  const partitions = db.prepare('SELECT month, row_count FROM cssd_partitions ORDER BY month').all() as Array<{
    month: string;
    row_count: number;
  }>;
  const imports = db.prepare('SELECT status, COUNT(*) AS n FROM cssd_imports GROUP BY status').all() as Array<{
    status: string;
    n: number;
  }>;
  const payload = {
    db: dbPathFrom(args),
    runsByState: Object.fromEntries(states.map((s) => [s.state, s.n])),
    events,
    idempotencyKeys: idempotency,
    partitions,
    imports: Object.fromEntries(imports.map((i) => [i.status, i.n])),
  };
  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log('医院感染批次追溯 · 本机状态');
    console.log(`数据库：${payload.db}`);
    console.log(`run 状态：${JSON.stringify(payload.runsByState)}`);
    console.log(`事件数：${events}  幂等键数：${idempotency}`);
    console.log(`台账分区：${partitions.map((p) => `${p.month}=${p.row_count}`).join(' ') || '（无）'}`);
    console.log(`文件导入：${JSON.stringify(payload.imports)}`);
  }
  db.close();
  return 0;
}

function runRetry(args: CliArgs): number {
  const db = openDatabase(dbPathFrom(args));
  const action = args.key ? 'resolve' : 'list';
  if (action === 'list') {
    const pending = db
      .prepare('SELECT scope, key, state, terminal, created_at FROM idempotency_keys WHERE terminal = 0 ORDER BY created_at, key')
      .all() as Array<{ scope: string; key: string; state: string; terminal: number; created_at: string }>;
    if (args.json) {
      console.log(JSON.stringify(pending, null, 2));
    } else {
      console.log(`待重投 / 未完成幂等键：${pending.length} 条`);
      for (const row of pending) console.log(`  ${row.scope}:${row.key}\tstate=${row.state}\tcreated_at=${row.created_at}`);
    }
    db.close();
    return 0;
  }
  if ((args.action === 'resolve' || args.key) && (!args.key || !args.receipt)) {
    console.error('retry resolve 需要 --key 与 --receipt');
    db.close();
    return 1;
  }
  const key = args.key as string;
  const receipt = (args.receipt as string).trim();
  const row = db.prepare('SELECT scope, key FROM idempotency_keys WHERE key = ?').get(key) as
    | { scope: string; key: string }
    | undefined;
  if (!row) {
    console.error(`未找到幂等键：${key}`);
    db.close();
    return 1;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("UPDATE idempotency_keys SET state = 'reported', terminal = 1 WHERE key = ?").run(key);
    db.prepare(
      "INSERT INTO run_events (run_id, at, type, node, actor, code, detail, retry_count) VALUES (?, ?, 'application_ack', 'report', 'ops', 'MANUAL_RESOLVE', ?, 0)"
    ).run(key, new Date().toISOString(), receipt);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(`人工补报回填失败：${(err as Error).message}`);
    db.close();
    return 1;
  }
  console.log(`已回填回执号 ${receipt} 并解除 ${key} 的 pending_writeback`);
  db.close();
  return 0;
}

function runExport(args: CliArgs): number {
  if (!args.out) {
    console.error('export 需要 --out');
    return 1;
  }
  const kind = (args.kind ?? 'inventory') as ExportKind;
  if (!['inventory', 'events', 'ledger'].includes(kind)) {
    console.error(`未知导出类型：${kind}`);
    return 1;
  }
  const db = openDatabase(dbPathFrom(args));
  const outPath = resolve(args.out);
  mkdirSync(dirname(outPath), { recursive: true });
  const file = writeExport(dirname(outPath), db, kind, { runId: args.run, month: args.month });
  if (file.fileName !== relative(dirname(outPath), outPath) && relative(dirname(outPath), outPath) !== '') {
    writeFileSync(outPath, file.content, 'utf8');
  }
  console.log(`已导出 ${kind}：${relative(process.cwd(), outPath) || outPath}（${file.mimeType}）`);
  db.close();
  return 0;
}

function runReplay(args: CliArgs): number {
  if (!args.run) {
    console.error('replay 需要 --run <run_id>');
    return 1;
  }
  const db = openDatabase(dbPathFrom(args));
  const events = collectStoredEvents(db, args.run);
  const nodes = db
    .prepare('SELECT node, acceptance, application, reason_code, value FROM run_nodes WHERE run_id = ? ORDER BY node')
    .all(args.run) as Array<{
    node: string;
    acceptance: string;
    application: string;
    reason_code: string;
    value: string;
  }>;
  const run = db.prepare('SELECT run_id, case_no, chain_version, state, created_at FROM runs WHERE run_id = ?').get(args.run) as
    | Record<string, unknown>
    | undefined;
  const payload = { run: run ?? null, nodes, events };
  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`只读重放 run=${args.run}（不修改任何业务状态）`);
    console.log(`关联链节点：${nodes.length} 个，事件链：${events.length} 条`);
    for (const node of nodes) {
      console.log(`  节点 ${node.node}\t受理=${node.acceptance}\t应用=${node.application}\t原因码=${node.reason_code || '-'}`);
    }
    for (const event of events) {
      console.log(`  seq=${event.seq}\t${event.at}\t${event.type}\t${event.node}\t${event.code || '-'}`);
    }
  }
  db.close();
  return 0;
}

function main(): number {
  let args: CliArgs;
  try {
    // process.argv[0] 是 node 可执行路径、[1] 是脚本路径，子命令从 [2] 开始。
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error((err as Error).message);
    console.error(USAGE);
    return 1;
  }

  if (args.command === '' || args.command === 'help') {
    console.log(USAGE);
    return args.command === '' ? 1 : 0;
  }
  try {
    switch (args.command) {
      case 'status': return runStatus(args);
      case 'trace': return runTrace(args);
      case 'retry': return runRetry(args);
      case 'export': return runExport(args);
      case 'replay': return runReplay(args);
      default:
        console.error(`未知子命令：${args.command}`);
        console.error(USAGE);
        return 1;
    }
  } catch (err) {
    console.error(`执行失败：${(err as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === `file:///${resolve(process.argv[1]).replace(/\\/gu, '/').replace(/^\/+/u, '')}`) {
  process.exitCode = main();
}
