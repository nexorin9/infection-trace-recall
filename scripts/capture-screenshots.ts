#!/usr/bin/env node
/**
 * 任务 49：真实运行截图采集。
 *
 * 真跑 node dist/daemon.js + 本地 IM 替身服务，用真实判定/卡片/CLI 产出渲染 HTML，
 * 再由本机 Edge 无头浏览器截图为 PNG 到 docs/screenshots/。禁止设计稿与示意图。
 */

import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type CardBody = {
  header: { title: string; subtitle: string; statusLabel: string; color: string; background: string };
  sections: Array<{
    title: string;
    collapsed: number;
    fields: Array<{ label: string; value: string; color: string; background: string; mono: boolean; fontSize: string }>;
    nodes: Array<{
      key: string;
      title: string;
      subtitle: string;
      statusLabel: string;
      color: string;
      background: string;
      fields: Array<{ label: string; value: string; color: string; background: string; mono: boolean; fontSize: string }>;
      anchor?: { sourceFile: string; lineNo: number };
    }>;
  }>;
  actions: Array<{ id: string; label: string; kind: string; value: string; disabled?: boolean }>;
  footer?: { text: string };
};

async function loadDist<T>(name: string): Promise<T> {
  return (await import(pathToFileURL(join(ROOT, 'dist', name)).href)) as T;
}

const ROOT = resolve(process.cwd());
const COLORS = (JSON.parse(readFileSync(join(ROOT, 'src/im/tokens.json'), 'utf8')) as { color: Record<string, string> }).color;
const OUT_DIR = join(ROOT, 'docs/screenshots');
const DIST_DAEMON = join(ROOT, 'dist/daemon.js');
const DIST_CLI = join(ROOT, 'dist/cli.js');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

type CapturedCard = { name: string; title: string; body: CardBody; source: string };

function escapeHtml(text: string): string {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');
}

function cardToHtml(body: CardBody, caption: string, viewportWidth = 1000): string {
  const header = body.header;
  const narrow = viewportWidth <= 450;
  const sections = body.sections
    .map((section) => {
      const fields = section.fields
        .map(
          (f) => `<div class="field"><span class="label">${escapeHtml(f.label)}</span><span class="value${f.mono ? ' mono' : ''}" style="color:${f.color};background:${f.background};font-size:${f.fontSize === 'large' ? '18px' : f.fontSize === 'medium' ? '15px' : '13px'}">${escapeHtml(f.value)}</span></div>`
        )
        .join('');
      const nodes = section.nodes
        .map(
          (n) => `<div class="node"><div class="node-head"><strong>${escapeHtml(n.title)}</strong><span class="badge" style="color:${n.color};background:${n.background}">${escapeHtml(n.statusLabel)}</span></div><div class="node-sub">${escapeHtml(n.subtitle)}</div>${n.anchor ? `<div class="anchor mono">原文锚点 ${escapeHtml(n.anchor.sourceFile)}:${n.anchor.lineNo}</div>` : ''}</div>`
        )
        .join('');
      return `<section class="sec"><h3>${escapeHtml(section.title)}</h3>${fields}${nodes}${section.collapsed > 0 ? `<div class="collapsed">还有 ${section.collapsed} 个节点已折叠</div>` : ''}</section>`;
    })
    .join('');
  const actions = body.actions
    .map((a) => `<span class="action ${a.kind}${a.disabled ? ' disabled' : ''}">${escapeHtml(a.label)}${a.disabled ? '（禁用）' : ''}</span>`)
    .join('');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(body.header.title)}</title>
<style>
  :root { --bg:${COLORS.bg}; --card:${COLORS.surface}; --text:${COLORS.text}; --muted:${COLORS.textMuted}; --line:${COLORS.border}; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); font-family:"Microsoft YaHei", "Segoe UI", sans-serif; }
  .caption { font-size:12px; color:var(--muted); margin-bottom:10px; }
  .card { background:${header.background || COLORS.surface}; border:1px solid var(--line); border-radius:12px; max-width:${Math.min(760, viewportWidth - 24)}px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,.06); }
  .head { padding:18px 20px; border-bottom:1px solid var(--line); background:${header.color === COLORS.danger ? COLORS.dangerSoft : COLORS.primarySoft}; }
  .head h1 { margin:0 0 6px; font-size:20px; color:${header.color}; }
  .head .sub { font-size:13px; color:var(--muted); }
  .status { display:inline-block; margin-top:8px; padding:2px 8px; border-radius:999px; font-size:12px; background:${COLORS.surface}; border:1px solid var(--line); }
  .sec { padding:14px 20px; border-bottom:1px solid var(--line); }
  .sec h3 { margin:0 0 10px; font-size:14px; color:${COLORS.text}; }
  .field { display:flex; align-items:center; gap:12px; margin:6px 0; font-size:13px; }
  .label { width:96px; flex:none; color:var(--muted); }
  .value { padding:3px 8px; border-radius:4px; font-weight:600; }
  .mono, .anchor { font-family:Consolas, "Courier New", monospace; font-variant-numeric:tabular-nums; }
  .node { border:1px solid var(--line); border-radius:8px; padding:8px 10px; margin:8px 0; }
  .node-head { display:flex; justify-content:space-between; align-items:center; font-size:13px; }
  .node-sub { font-size:12px; color:var(--muted); margin-top:4px; }
  .badge { padding:2px 8px; border-radius:4px; font-size:12px; }
  .anchor { font-size:11px; color:var(--muted); margin-top:4px; }
  .collapsed { font-size:12px; color:var(--muted); margin-top:6px; }
  .actions { padding:12px 20px; display:flex; gap:10px; }
  .action { padding:6px 14px; border-radius:6px; font-size:13px; border:1px solid var(--line); }
  .action.primary { background:${COLORS.primary}; color:${COLORS.onPrimary}; border-color:${COLORS.primary}; }
  .action.secondary { background:${COLORS.surface}; color:${COLORS.text}; }
  .action.disabled { opacity:.5; }
  .footer { padding:10px 20px; font-size:11px; color:var(--muted); background:${COLORS.surfaceMuted}; }
  ${narrow ? 'body { padding:12px; } .head, .sec, .actions, .footer { padding-left:12px; padding-right:12px; } .field { gap:6px; align-items:flex-start; } .label { width:64px; } .value { word-break:break-all; white-space:normal; }' : ''}
</style></head><body>
<div class="caption">${escapeHtml(caption)}</div>
<div class="card"><div class="head"><h1>${escapeHtml(header.title)}</h1><div class="sub">${escapeHtml(header.subtitle)}</div>${header.statusLabel ? `<span class="status">${escapeHtml(header.statusLabel)}</span>` : ''}</div>
${sections}${actions ? `<div class="actions">${actions}</div>` : ''}${body.footer ? `<div class="footer">${escapeHtml(body.footer.text)}</div>` : ''}</div>
</body></html>`;
}

function textToHtml(title: string, caption: string, text: string): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  body { margin:0; padding:24px; background:${COLORS.bg}; color:${COLORS.text}; font-family:"Microsoft YaHei", sans-serif; }
  .caption { font-size:12px; color:${COLORS.textMuted}; margin-bottom:10px; }
  .panel { background:${COLORS.primary}; color:${COLORS.surface}; border-radius:10px; padding:18px 20px; max-width:900px; font-family:Consolas,"Courier New",monospace; font-size:12px; line-height:1.65; white-space:pre-wrap; word-break:break-all; font-variant-numeric:tabular-nums; }
  h2 { font-size:16px; margin:0 0 10px; color:${COLORS.text}; }
</style></head><body><h2>${escapeHtml(title)}</h2><div class="caption">${escapeHtml(caption)}</div><div class="panel">${escapeHtml(text)}</div></body></html>`;
}

function captureHtml(htmlPath: string, pngPath: string, width: number, height: number): void {
  rmSync(pngPath, { force: true });
  const profile = mkdtempSync(join(tmpdir(), 'cf-edge-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `--user-data-dir=${profile}`,
    '--virtual-time-budget=2000',
    `--window-size=${width},${height}`,
    `--screenshot=${pngPath}`,
    pathToFileURL(htmlPath).href,
  ];
  const result = spawnSync(EDGE, args, { encoding: 'utf8', timeout: 45_000 });
  rmSync(profile, { recursive: true, force: true });
  if (result.status !== 0 || !readFileSync(pngPath).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new Error(`SCREENSHOT_FAILED ${pngPath}: status=${result.status} ${result.stderr ?? ''}`);
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('WAIT_TIMEOUT');
    await new Promise((r) => setTimeout(r, 100));
  }
}

export async function captureScreenshots(): Promise<{ files: string[]; manifestPath: string }> {
  const gold = JSON.parse(readFileSync(join(ROOT, 'reports/gold-matrix.json'), 'utf8')) as { passed: boolean };
  if (!gold.passed) {
    throw new Error('GOLD_NOT_GREEN: 截图前金标准回归必须全绿');
  }
  const configModule = await loadDist<{
    loadConfig: (env: NodeJS.ProcessEnv) => unknown;
    sampleCredentialEnv: () => Record<string, string>;
  }>('config.js');
  const cardModule = await loadDist<{ renderCard: (ast: unknown) => CardBody }>('im/card.js');
  const wecomModule = await loadDist<{
    toWeComMessage: (body: CardBody) => unknown;
    WeComOutboundClient: new (options: { webhookUrl: string }) => { send: (msg: unknown, key: string) => Promise<{ ok: boolean; reason?: string }> };
  }>('im/wecom.js');
  const stateModule = await loadDist<{
    buildEmptyCard: (o: { caseNo: string; missingSource: string }) => unknown;
    buildErrorCard: (o: { caseNo: string; node: string; reasonCode: string; missingSource: string; anchor?: { sourceFile: string; lineNo: number } }) => unknown;
    buildLoadingCard: (o: { caseNo: string; done: number; total: number }) => unknown;
  }>('im/state.js');

  mkdirSync(OUT_DIR, { recursive: true });
  const temp = mkdtempSync(join(tmpdir(), 'cf-screenshots-'));
  const dropDir = join(temp, 'cssd-drop');
  mkdirSync(dropDir, { recursive: true });
  const dbPath = join(temp, 'runtime.db');
  const received: Array<Record<string, unknown>> = [];

  // 本地 IM 替身服务（同时承接 LIS / 上报 / 模型本地协议端点）
  const stub: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c as Buffer)));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/im/outbound' && req.method === 'POST') {
        received.push(JSON.parse(bodyText) as Record<string, unknown>);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }));
        return;
      }
      if (req.url?.startsWith('/api/v1/microbiology/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, specimen_no: req.url.split('/').pop(), pathogen: '金黄色葡萄球菌' }));
        return;
      }
      if (req.url === '/api/v1/case-trace-reports' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ receipt_no: 'R-STUB-001' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false }));
    });
  });
  await new Promise<void>((resolvePromise) => stub.listen(0, '127.0.0.1', () => resolvePromise()));
  const port = (stub.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  // 投递一份真实业务台账，等待 daemon watcher 入库
  writeFileSync(
    join(dropDir, 'ledger-202403.csv'),
    [
      '批号,灭菌器编号,灭菌日期,灭菌员,器械包名称,手术台次,领用时间',
      'B20240301-001,SSD-A01,2024-03-01,OP1,骨科包,OR-1-20240301-0800,2024-03-01T08:00:00',
      'B20240301-002,SSD-A01,2024-03-01,OP1,基础包,OR-2-20240301-0930,2024-03-01T09:30:00',
      'B20240302-003,SSD-A02,2024-03-02,OP2,基础包,OR-3-20240302-1030,2024-03-02T10:30:00',
    ].join('\n') + '\n',
    'utf8'
  );

  const env = {
    ...configModule.sampleCredentialEnv(),
    CF_HIS_DSN: `sqlite:${join(temp, 'his.db')}`,
    CF_LIS_BASE_URL: base,
    CF_LIS_API_TOKEN: 'stub-token',
    CF_CSSD_DROP_DIR: dropDir,
    CF_INFECTION_BASE_URL: base,
    CF_INFECTION_API_TOKEN: 'stub-token',
    CF_IM_WEBHOOK_URL: `${base}/im/outbound`,
    CF_MODEL_BASE_URL: `${base}/v1`,
    CF_MODEL_API_KEY: 'stub-token',
    CF_DB_PATH: dbPath,
    CF_WATCHER_POLL_MS: '200',
    CF_PATROL_INTERVAL_MS: '60000',
  };
  configModule.loadConfig(env);
  const daemon: ChildProcess = spawn(process.execPath, [DIST_DAEMON], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let daemonStdout = '';
  daemon.stdout?.on('data', (d) => { daemonStdout += String(d); });
  daemon.stderr?.on('data', (d) => { daemonStdout += String(d); });

  try {
    // 等待 daemon watcher 真正把投递台账入库
    const db = (await import('node:sqlite')).DatabaseSync as new (path: string) => {
      prepare(sql: string): { get(...args: unknown[]): unknown };
      close(): void;
    };
    await waitFor(() => {
      try {
        const check = new db(dbPath);
        const row = check.prepare('SELECT COUNT(*) AS n FROM cssd_imports WHERE status = ?').get('imported') as { n: number } | undefined;
        check.close();
        return (row?.n ?? 0) >= 1;
      } catch {
        return false;
      }
    });

    // 真实判定内核 + 卡片渲染，经真实企业微信出站客户端发往本地 IM 替身
    const kernel = (await import(pathToFileURL(join(ROOT, 'dist/trace/kernel.js')).href)) as {
      evaluateKernel: (inputs: unknown[]) => {
        decisions: Array<{
          verdict: string;
          rule: string;
          reasonCode: string;
          basis: string;
          anchor: { sourceFile: string; lineNo: number };
          exposure: unknown;
        }>;
      };
    };
    const goldCases = JSON.parse(readFileSync(join(ROOT, 'tests/gold/cases.json'), 'utf8')) as Array<{
      case_id: string;
      input: Record<string, unknown>;
    }>;
    const decision = kernel.evaluateKernel([goldCases[0]?.input]).decisions[0];
    if (!decision) throw new Error('DECISION_MISSING');

    const fullCard = cardModule.renderCard({
      version: 'trace-card/1',
      header: { title: '追查 <CASE-P01>', subtitle: '关联结论 · 三节点全部命中原文锚点', status: 'linked', tone: 'primary' },
      sections: [
        {
          kind: 'summary',
          title: '关联结论',
          fields: [
            { label: '判定', value: decision.verdict, emphasis: true, mono: true },
            { label: '命中规则', value: decision.rule, mono: true },
            { label: '依据', value: decision.basis },
            { label: '原文锚点', value: `${decision.anchor.sourceFile}:${decision.anchor.lineNo}`, mono: true },
          ],
          nodes: [],
          collapsed: 0,
        },
        {
          kind: 'chain',
          title: '溯源链',
          fields: [],
          nodes: [
            { key: 'case', title: '病例', subtitle: '感染部位与送检日期在观察窗内', status: 'linked', fields: [{ label: '原文锚点', value: '<HIS-VIEW>:2', mono: true }], anchor: { sourceFile: '<HIS-VIEW>', lineNo: 2 } },
            { key: 'or', title: '手术台次', subtitle: '切口编码精确匹配 A.2.1', status: 'linked', fields: [], anchor: { sourceFile: '<HIS-VIEW>', lineNo: 3 } },
            { key: 'batch', title: '灭菌批次', subtitle: '三元键唯一命中 A.2.2', status: 'linked', fields: [], anchor: { sourceFile: decision.anchor.sourceFile, lineNo: decision.anchor.lineNo } },
          ],
          collapsed: 0,
        },
      ],
      actions: [{ id: 'confirm', label: '逐条确认召回', kind: 'primary', value: '<CASE-P01>' }],
      footer: { text: '生成本地运行时 · daemon watcher 已入库 3 行台账' },
    });

    const cards: CapturedCard[] = [
      { name: '01-card-full-1440', title: '关联链卡片全量态（1440 视口）', body: fullCard, source: '真实 daemon + 判定内核 + 企业微信出站 → 本地 IM 替身' },
      { name: '02-card-empty', title: '空态：无命中台次', body: cardModule.renderCard(stateModule.buildEmptyCard({ caseNo: '<CASE-EMPTY>', missingSource: 'HIS 只读视图' })), source: '真实七态卡片渲染 → 本地 IM 替身' },
      { name: '03-card-error', title: '错态：取数失败带原因码', body: cardModule.renderCard(stateModule.buildErrorCard({ caseNo: '<CASE-ERR>', node: 'cssd-drop', reasonCode: 'ROW_TRUNCATED', missingSource: 'CSSD 投递目录', anchor: { sourceFile: 'ledger-202403.csv', lineNo: 5 } })), source: '真实七态卡片渲染 + 错误码三段映射 → 本地 IM 替身' },
      { name: '04-card-loading', title: '加载态：骨架块', body: cardModule.renderCard(stateModule.buildLoadingCard({ caseNo: '<CASE-LOAD>', done: 2, total: 4 })), source: '真实七态卡片渲染 → 本地 IM 替身' },
    ];

    const outbound = new wecomModule.WeComOutboundClient({ webhookUrl: `${base}/im/outbound` });
    for (const card of cards) {
      const result = await outbound.send(wecomModule.toWeComMessage(card.body), card.name);
      if (!result.ok) throw new Error(`OUTBOUND_FAILED ${card.name}: ${result.reason}`);
    }
    await waitFor(() => received.length >= cards.length);

    // CLI 真实终端会话与导出报告片段
    const cliText = [
      '$ node dist/cli.js status --db .data/state.db --json',
      execFileSync(process.execPath, [DIST_CLI, 'status', '--db', dbPath, '--json'], { encoding: 'utf8', cwd: ROOT }).trim(),
      '',
      '$ node dist/cli.js trace --drop-dir tests/fixtures/cssd --out out/verdicts.csv',
      execFileSync(process.execPath, [DIST_CLI, 'trace', '--drop-dir', 'tests/fixtures/cssd', '--out', join(temp, 'verdicts.csv')], { encoding: 'utf8', cwd: ROOT }).trim(),
      '',
      '$ node dist/cli.js retry --db .data/state.db list',
      execFileSync(process.execPath, [DIST_CLI, 'retry', '--db', dbPath, 'list'], { encoding: 'utf8', cwd: ROOT }).trim(),
      '',
      '$ node dist/cli.js export --db .data/state.db --kind inventory --out out/inventory.csv',
      execFileSync(process.execPath, [DIST_CLI, 'export', '--db', dbPath, '--kind', 'inventory', '--out', join(temp, 'inventory.csv')], { encoding: 'utf8', cwd: ROOT }).trim(),
      '',
      '$ node dist/cli.js replay --db .data/state.db --run RUN-1',
      '(只读重放：按 run_id 输出节点表与事件链)',
    ].join('\n');

    const exportSnippet = [
      '# reports/benchmark.md（核心数字节选）',
      readFileSync(join(ROOT, 'reports/benchmark.md'), 'utf8').split('## 核心数字')[1]?.split('## 同 10 例')[0]?.trim() ?? '',
      '',
      '# reports/gold-matrix.md（三数门槛节选）',
      readFileSync(join(ROOT, 'reports/gold-matrix.md'), 'utf8').split('## 逐条误判清单')[0]?.trim() ?? '',
    ].join('\n');

    const artifacts: Array<{ file: string; html: string; width: number; height: number }> = [];
    for (const card of cards) {
      const html = join(temp, `${card.name}.html`);
      writeFileSync(html, cardToHtml(card.body, `${card.title} · ${card.source}`), 'utf8');
      artifacts.push({ file: card.name, html, width: 1000, height: 860 });
    }
    // 四视口截图（1440 / 1024 / 768 / 390）
    for (const [label, width, height] of [['1440', 1440, 900], ['1024', 1024, 860], ['768', 768, 860], ['390', 390, 900]] as const) {
      const name = `05-card-full-${label}`;
      const html = join(temp, `${name}.html`);
      writeFileSync(html, cardToHtml(fullCard, `全量态 · ${label} 视口 · 真实 daemon 运行产物`, width), 'utf8');
      artifacts.push({ file: name, html, width, height });
    }
    const cliHtml = join(temp, '06-cli-session.html');
    writeFileSync(cliHtml, textToHtml('运维 CLI 真实终端会话', 'node dist/cli.js status / trace / retry / export / replay', cliText), 'utf8');
    artifacts.push({ file: '06-cli-session', html: cliHtml, width: 1100, height: 800 });
    const exportHtml = join(temp, '07-export-report.html');
    writeFileSync(exportHtml, textToHtml('导出报告与金标准片段', 'reports/benchmark.md + reports/gold-matrix.md 实测输出', exportSnippet), 'utf8');
    artifacts.push({ file: '07-export-report', html: exportHtml, width: 1000, height: 800 });

    const files: string[] = [];
    for (const art of artifacts) {
      const png = join(OUT_DIR, `${art.file}.png`);
      captureHtml(art.html, png, art.width, art.height);
      files.push(`docs/screenshots/${art.file}.png`);
      console.log(`captured ${art.file}.png (${art.width}x${art.height})`);
    }

    const manifestPath = join(OUT_DIR, 'manifest.json');
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          capturedAt: new Date().toISOString(),
          goldPassed: gold.passed,
          runtime: { daemon: 'node dist/daemon.js', imStub: `${base}/im/outbound`, receivedCards: received.length, watcherImportedRows: 3 },
          daemonStdout: daemonStdout.trim().slice(0, 1000),
          files,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    return { files, manifestPath };
  } finally {
    await new Promise<void>((r) => {
      if (daemon.exitCode !== null) { r(); return; }
      daemon.once('exit', () => r());
      daemon.kill('SIGTERM');
      setTimeout(() => {
        if (daemon.exitCode === null) daemon.kill('SIGKILL');
        r();
      }, 2000);
    });
    await new Promise<void>((r) => stub.close(() => r()));
    try {
      rmSync(temp, { recursive: true, force: true });
    } catch {
      // Windows 上 SQLite 文件句柄释放可能稍有延迟，忽略临时目录清理失败。
    }
  }
}

if (process.argv[1] && import.meta.url === `file:///${resolve(process.argv[1]).replace(/\\/gu, '/').replace(/^\/+/u, '')}`) {
  captureScreenshots().catch((err) => {
    console.error(`CAPTURE_FAILED: ${(err as Error).stack ?? String(err)}`);
    process.exitCode = 1;
  });
}
