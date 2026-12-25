# 医院感染批次追溯与召回系统

> 院感专职在群里发一个病例号，30 秒内收到一张可核对的卡片：追到几次手术台次、同一灭菌批还牵连哪些台次、哪几条台账读不动并带着原因码——每条结论都能点回消毒供应室台账的原文那一行。

本系统面向医院感染监测里最耗时的一段工作：一例确诊感染要查「当时用了哪批器械、这批还发到了哪些台次」。
按院内真实步骤估算，这件事靠翻纸质台账加三通电话约需 2 小时；本系统把消毒供应室批次台账、手术台次与微生物送检自动对起来，
以判定内核产出候选链与证据锚点，30 秒内出卡片，并把「查不动的行」显式列出来，而不是当成「没有关联」。

系统形态为 **IM 机器人 + 常驻 daemon + 运维 CLI**：不提供独立业务网页，唯一入站 HTTP 是仅监听回环地址的 IM 按钮回调接收器；
取数与出站全部走真实协议边界，凭据只读环境变量。

---

## 适用场景 / 目标岗位

| 岗位 | 什么时候用 | 得到什么 |
|------|------------|----------|
| 院感管理科专职人员 | 临床科室上报一例确诊医院感染，需要查清感染源与暴露范围 | 一张溯源卡片：关联台次数、同批另涉台次数、未能关联的节点及原因码 |
| 消毒供应室护士长 | 收到召回核查卡，需要逐条确认器械包去向 | 逐条可点回原文的领用事实，点击「确认」即完成一次确认动作 |
| 手术室护士 | 收到本台次召回核查通知，需要回报器械包使用情况 | 群内逐台回执，回执进入追查记录 |
| 院感督导 / 等级评审对接岗 | 月度或飞行检查前，需要拿出追溯与召回的完整证据 | 可导出的追查清单与事件链，含每条结论的原文锚点 |
| 信息科运维 | 排查「为什么这次没追出来」 | 结构化日志与 17 个统一错误码：卡在哪个来源、哪一列、哪一行 |

---

## 能力要点

- **一批器械牵连几次台次，一眼看清**：按「批号 + 灭菌器 + 灭菌日期」三元键归并，
  同一批发到过几次手术都列在同一张卡上，护士长不用再一通通打电话核对。
- **台账写法千差万别，也能对上**：同一批器械在台账上可能写成 `B20240301-001`、`B20240301-1`、
  `B-2024-03-02-002`、`B240302-003`，经具名归一化策略收敛到同一个键，不会把语义不同的批次并成一个。
- **读不动的行绝不吞掉**：末行截断、批号写坏、灭菌器编号缺一格，都落成带原因码的失败行，
  出现在「未关联上的节点」那一段——「没查出来」和「被丢了」是两回事。
- **每条结论都能点回原文**：卡片上的每个节点与待人工确认候选都带 `sourceFile:lineNo` 原文锚点，
  点一下即可回放原始记录那一行，消毒供应室的人才敢点确认。
- **重复批次只算一批**：同批同台多次领用只计一次暴露面，但保留全部证据行。
- **基数歧义不硬判**：单台次多批、单批多台次等歧义只列候选转人工，不自动推进状态。
- **结果可导出可回查**：判定落成 CSV（UTF-8 BOM，Excel 直接打开），事件链按单调递增 `seq` 与 `before` 游标翻页回查。
- **状态跨进程存活**：追查 run、节点回执、幂等键、审计事件与模型调用落本机 SQLite，按月分区承载 10 万行级月度台账增量导入。

---

## 快速开始

### 依赖

- Node.js ≥ 22（内置 `node:sqlite` 与 `fetch`）
- npm ≥ 10
- 无外部数据库依赖：状态落本机 SQLite（路径由 `CF_DB_PATH` 指定，默认 `.data/state.db`）

### 安装

```bash
# 进入项目目录
cd infection-trace-recall

# 安装依赖
npm install
```

### 配置

凭据一律从环境变量读，不落配置文件、不进仓库。复制 `.env.example` 为 `.env` 并填入真实凭据后注入进程环境；
`src/config.ts` 用 zod 校验，**缺任一必填凭据启动即失败并一次性点名缺哪一项**。完整键名见 `.env.example`。

| 配置项 | 默认值 | 说明 |
|--------|--------|------|
| `CF_HIS_DSN` | 无（必填） | HIS 只读视图连接串（只读账号，写语句前置拒绝） |
| `CF_LIS_BASE_URL` | 无（必填） | LIS 微生物接口基地址 |
| `CF_LIS_API_TOKEN` | 无（必填） | LIS 接口 Bearer 令牌 |
| `CF_CSSD_DROP_DIR` | 无（必填） | 消毒供应室批次台账投递目录 |
| `CF_INFECTION_BASE_URL` | 无（必填） | 区域院感监测平台上报基地址 |
| `CF_INFECTION_API_TOKEN` | 无（必填） | 上报接口 Bearer 令牌 |
| `CF_IM_WEBHOOK_URL` | 无（必填） | 群机器人出站地址 |
| `CF_IM_CALLBACK_TOKEN` | 无（必填） | 按钮回调验签令牌 |
| `CF_IM_ENCODING_AES_KEY` | 无（必填） | 43 位 Base64 编码的 32 字节 AES 回调解密密钥 |
| `CF_MODEL_BASE_URL` | 无（必填） | 语义归并模型端点（OpenAI 兼容协议） |
| `CF_MODEL_API_KEY` | 无（必填） | 模型密钥 |
| `CF_MODEL_NAME` | 无（必填） | 模型名称 |
| `CF_DB_PATH` | `.data/state.db` | 本机 SQLite 路径 |
| `CF_TRACE_WINDOW_DAYS` | `30` | 感染病例与手术台次关联观察窗天数（左闭右闭） |
| `CF_PATROL_INTERVAL_MS` | `3600000` | 定时巡检间隔毫秒 |
| `CF_WATCHER_POLL_MS` | `5000` | CSSD 投递目录轮询间隔毫秒 |
| `CF_IM_RATE_LIMIT_PER_MIN` | `20` | IM 出站限流：每分钟条数 |
| `CF_RETRY_MAX_ATTEMPTS` | `3` | 上报重投上限 |
| `CF_DAILY_DIGEST_TIME` | `08:30` | 日报推送时间 |
| `CF_MODEL_TIMEOUT_MS` / `CF_MODEL_MAX_RETRIES` | `30000` / `2` | 模型调用超时与重试次数 |
| `CF_LIS_TIMEOUT_MS` | `3000` | LIS 请求超时毫秒 |
| `CF_IM_PLATFORM` | `wecom` | IM 平台：`wecom` 或 `feishu` |
| `CF_DRAIN_TIMEOUT_MS` | `30000` | 优雅停机排空在途回执超时毫秒 |

### 构建与验证

```bash
# 编译（TypeScript 严格模式）
npm run build

# 跑测试（构建 + 全量用例）
npm test

# 只跑最小竖切验收
npm run test:slice
```

预期输出：全量用例 0 失败；`npm run build` 无类型错误；金标准回归 `precision=1.0000 recall=1.0000 rejectRate=0.1714 misclassifications=0`。

### 主命令速查

```bash
# 读消毒供应室投递目录，产出「台次 ↔ 批次」关联判定 CSV（无需凭据即可运行）
node dist/cli.js trace --drop-dir tests/fixtures/cssd --out out/verdicts.csv

# 存在 rejected 行时以退出码 2 结束（可用于 CI 闸门）
node dist/cli.js trace --drop-dir tests/fixtures/cssd --out out/verdicts.csv --strict

# 查看本机状态、待重投清单、导出清单与只读重放
node dist/cli.js status --db .data/state.db
node dist/cli.js retry --db .data/state.db list
node dist/cli.js export --db .data/state.db --kind inventory --out out/inventory.csv

# 常驻 daemon（需完整凭据；SIGTERM 先排空在途回执再退出）
npm start

# 查看帮助
node dist/cli.js --help
```

---

## 命令 / API / 配置说明

### 关键配置项

必填凭据共 12 项、非凭据默认项共 14 项，与 `.env.example` 的 26 个键一一对应；缺省值均可在环境变量覆盖。
凭据校验逻辑见 `src/config.ts`，缺项报错格式：`CONFIG_MISSING_CREDENTIALS: 缺少必填凭据环境变量: <键名列表>`。

### CLI 子命令 / 接口端点

| 命令或路径 | 用途 | 关键参数 |
|------------|------|----------|
| `node dist/cli.js status` | 查看本机 SQLite 状态（run 状态分布、分区行数、事件数、幂等键数） | `--db <路径>` `--json` |
| `node dist/cli.js trace` | 读批次台账并产出关联判定 CSV | `--drop-dir <目录>` `--out <文件>` `--strict` |
| `node dist/cli.js retry` | 列出待重投幂等键，或人工补报回填回执号 | `--db <路径>` `list` / `--key <键> --receipt <回执号>` |
| `node dist/cli.js export` | 导出清单（CSV）、事件链（JSON）或月度台账（CSV） | `--kind inventory\|events\|ledger` `--run` `--month` `--out` |
| `node dist/cli.js replay` | 按 run_id 只读重放事件链与关联链，不改业务状态 | `--run <run_id>` `--json` |
| `node dist/daemon.js` | 常驻进程：watcher + 巡检 + 重投队列 + IM 回调接收器 | 凭据走环境变量 |
| `POST /im/callback` | 唯一入站 HTTP（仅 127.0.0.1）：IM 按钮回调 | 验签 + AES 解密 + 幂等 + 事务 |
| `GET {CF_LIS_BASE_URL}/api/v1/microbiology/{specimen_no}` | LIS 微生物结果取数 | Bearer 令牌 |
| `POST {CF_INFECTION_BASE_URL}/api/v1/case-trace-reports` | 区域平台上报 | Bearer + `Idempotency-Key` |

### 错误与降级

统一 17 个错误码 → 中文原因 → 处置建议的三段映射见 `src/ops/logger.ts`，CLI 与卡片错态共用同一份文案；
每条结构化日志含 `ts / level / run_id / node / code / duration_ms / message`，不含 PHI。

| 场景 | 表现 | 处理方式 |
|------|------|----------|
| 文件编码既不是 UTF-8 也不是 GB18030 | 该文件整份判为解析失败 | 产出带 `ENCODING_ERROR` 的失败行，其余文件继续处理 |
| 前 20 行内找不到列名行 | 该文件整份判为解析失败 | 产出带 `HEADER_NOT_FOUND` 的失败行 |
| 表头缺少必需列 | 该文件不产出任何关联结论 | 产出带 `COLUMN_MISSING` 的失败行并点名缺哪几列 |
| 末行被截断（列数不足 / 引号未闭合） | watcher 整体拒绝该文件入库 | 产出带 `ROW_TRUNCATED` 的失败行，行号指向原文件位置 |
| 批号数字段长度或日期成分不可解析 | 该行不参与关联 | 产出带 `INVALID_LOT_NO` 的失败行 |
| 批次三元键缺一个分量 | 该行不参与关联 | 产出带 `KEY_INCOMPLETE` 的失败行，点名缺哪个分量 |
| 同一台次同一批次重复登记 | 第二条不重复计批 | 判为 `duplicate`，保留原文行作为证据 |
| 单台次多批 / 单批多台次 | 拒判，只列候选 | 产出 `CARDINALITY_*` 候选转人工，不自动判定 |
| 感染部位口径冲突 | 只产候选，不判定、不推进状态 | 规则命中为空才调模型；低置信丢弃 |
| 模型不可达或超时 | 降级为「模型不可达，已降级为规则命中」并列缺项 | 不阻塞主路径；审计 10 字段齐全且不落 PHI |
| 上报只有受理级回执 | 不置 `reported`，入重投队列 | 同幂等键重投 ≤ 3 次；超次置 `pending_writeback` 并仅发 1 条升级消息 |
| 数据源连不上 / 超时 / 无权限 | 对应节点落 `SOURCE_UNAVAILABLE` / `TIMEOUT` / `PERMISSION_DENIED` | 后续节点标 `UPSTREAM_FAILED`，卡片错态点名来源与原因码 |
| 投递目录不可读 | 命令终止 | 退出码 1，打印目录路径与原因 |
| `--strict` 且存在 rejected 行 | 命令终止 | 退出码 2（用于 CI 闸门） |

### 对接现有系统

取数与出站面全部保留真实协议边界，凭据只从环境变量读；本地替身仅用于协议兼容性测试，不是最终对接方式。

| 对端 | 形态 | 方向 | 协议 | 凭据来源 |
|------|------|------|------|----------|
| 消毒供应室批次台账 | 投递目录下的 `.csv` 文件 | 读 | 文件投递（UTF-8 / GB18030 自动识别），按四元组指纹增量去重 | `CF_CSSD_DROP_DIR` |
| HIS 手术操作与感染登记视图 | 数据库只读视图 | 读 | SQL（只允许 SELECT） | `CF_HIS_DSN` |
| LIS 微生物结果接口 | `GET /api/v1/microbiology/{specimen_no}` | 读 | HTTP + Bearer | `CF_LIS_API_TOKEN` |
| 区域院感监测平台 | `POST /api/v1/case-trace-reports` | 写 | HTTP + Bearer + 幂等键 + 两级回执 | `CF_INFECTION_API_TOKEN` |
| 群机器人（企业微信 / 飞书） | 出站卡片 + 入站按钮回调 | 双向 | HTTP template_card / interactive + 验签/AES | `CF_IM_WEBHOOK_URL` 等 |
| OpenAI 兼容模型端点 | 感染部位受限语义归并 | 读 | HTTP（zod 校验请求/响应，字段级脱敏） | `CF_MODEL_*` |

> 脱敏替身只出现在测试数据层：仓库内的 `tests/fixtures/` 与 `tests/stress/` 是自造的脱敏/合成样例，
> 不是真实院内数据，也**不是**最终对接方式。

---

## 典型场景

### 场景 1：院感专职收到一例确诊感染，查暴露范围

1. 临床科室上报确诊感染，院感专职在群里发「追查 `<病例号>`」。
2. 系统按病例 → 手术台次 → 灭菌批次 → 同批台次四节点串行取数，每节点单独记录受理级与应用级回执。
3. 群里收到一张卡片：关联结论 / 溯源链 / 未关联上的节点 / 待人工确认的候选四段固定，
   每个节点与候选带原文锚点；读不动的行带原因码显式列出。

```bash
# 运维通道：对投递目录跑一遍批次关联，核对原文明细
node dist/cli.js trace --drop-dir "$CF_CSSD_DROP_DIR" --out out/verdicts.csv

# 按 run_id 只读重放事件链与关联链
node dist/cli.js replay --db .data/state.db --run RUN-1
```

### 场景 2：消毒供应室护士长逐条确认召回事实

1. 卡片到达护士长，列出该批次关联到的每条领用记录，每条都带台账行号。
2. 护士长点「看原文」，按锚点回放台账原始那一行，逐字可比对。
3. 逐条点「确认」；回调验签（5 分钟窗口 + AES-256-CBC）+ 幂等键去重，点两次只算一次，
   状态推进与审计写入在同一 SQLite 事务内，同成同败。

```bash
# 查看某条待确认与超时升级事项
node dist/cli.js status --db .data/state.db --json
```

### 场景 3：等级评审前导出追溯清单

1. 院感督导对接岗要一份「某批次关联台次 + 确认状态 + 回执号」的清单。
2. 导出 CSV（UTF-8 BOM，Excel 双击直接打开）或 JSON 事件链交给评审组。
3. 清单与事件链只含案号、节点、回执、原因码与证据行号，不含姓名 / 身份证号 / 住院号。

```bash
node dist/cli.js export --db .data/state.db --kind inventory --out out/inventory.csv
node dist/cli.js export --db .data/state.db --kind events --run RUN-1 --out out/events.json
node dist/cli.js export --db .data/state.db --kind ledger --month 202403 --out out/ledger-202403.csv
```

### 场景 4：信息科排查「为什么这次没追出来」

1. 运维先看 `status` 的 run 状态分布与分区行数，再按 `replay` 看节点表与原因码。
2. 结构化日志按 `run_id + node + code + duration_ms` 定位卡在哪个来源、哪一列、哪一行。
3. 若上报超次未拿到回执号，用 `retry --key ... --receipt ...` 人工补报回填并解除 `pending_writeback`。

```bash
node dist/cli.js replay --db .data/state.db --run RUN-1 --json
node dist/cli.js retry --db .data/state.db list
node dist/cli.js retry --db .data/state.db --key 'CASE-1|v1' --receipt 'R-MANUAL-1'
```

### 场景 5：日常巡检与日报

1. daemon 每小时巡检三类事项：待护士长确认超时、pending 队列节点、已确认但超时未上报。
2. 超时项生成升级消息；日报头条为 WS/T 312—2023 §6.2.2 漏报率（分母 0 写「不可计算」），
   另附在办召回数、本日新增关联台次数与未关联节点 Top 原因码，走 IM 卡片推送。
3. 日报与巡检均只读业务数据，不自动推进状态。

---

## 输出样例

### 关联判定 CSV（`out/verdicts.csv`）

列含义：`or_no` 手术台次号 · `lot_no` 归一化后的批号 · `raw_lot_no` 台账原始写法 ·
`sterilizer_id` 灭菌器 · `sterilize_date` 灭菌日期 · `verdict` 判定 ·
`basis_line` 原文行号 · `source_file` 来源文件 · `reason` 原因码与说明。

```csv
or_no,lot_no,raw_lot_no,sterilizer_id,sterilize_date,verdict,basis_line,source_file,reason
OR20240305001,B-20240301-001,B20240301-001,SSD-A01,2024-03-01,linked,6,tests/fixtures/cssd/批次台账-样例.csv,OK: 台次与批次三元键一致
OR20240305003,B-20240301-001,B20240301-1,SSD-A01,2024-03-01,linked,8,tests/fixtures/cssd/批次台账-样例.csv,OK: 台次与批次三元键一致
OR20240309001,,B20240306-005,,2024-03-06,rejected,14,tests/fixtures/cssd/批次台账-样例.csv,KEY_INCOMPLETE: 缺少 sterilizer_id
OR20240309002,,B20241301-006,SSD-B02,2024-03-07,rejected,15,tests/fixtures/cssd/批次台账-样例.csv,INVALID_LOT_NO: 批号数字段长度或日期成分不可解析
,,,,,rejected,16,tests/fixtures/cssd/批次台账-样例.csv,ROW_TRUNCATED: 列数不足：表头 8 列，本行 6 列
```

注意第 2 行：台账写的是 `B20240301-1`（Excel 吃掉了前导零），归一化后与第 1 行同批，
所以同一批牵连了多次台次——这正是召回核查清单的底稿。
末尾三行是「读不动的行」，带着原因码留在产物里，没有被丢掉。

### 命令行会话输出

```
医院感染批次追溯 —— 台次 ↔ 批次 关联切片
投递目录：tests/fixtures/cssd
  文件 tests/fixtures/cssd/批次台账-utf8-样例.csv  编码 utf-8  表头第 1 行  记录 2 行  判定 2 条
  文件 tests/fixtures/cssd/批次台账-样例.csv  编码 gb18030  表头第 5 行  记录 10 行  判定 11 条
判定统计：linked=9 duplicate=1 unlinked=0 rejected=3
输出：out/verdicts.csv（13 行）
```

### 金标准与 benchmark 报告

`reports/gold-matrix.md` 给出 70 例人工标注金标准的混淆矩阵：
`precision=1.0000`、`recall=1.0000`、`rejectRate=0.1714（12/70）`、误判 0 条。
`reports/benchmark.md` 给出同 10 例的对比：人工基线 P50 720 秒/例（12 分钟 × 10 例 = 2 小时，
按院感岗位真实步骤估时、非现场秒表实测），产品路径 P50 毫秒级、10 例合计远低于 30 秒，锚点覆盖 10/10；
报告如实标注产品计时不含真实院内 I/O（未实连）。

### 截图

真实运行截图落在 `docs/screenshots/`（`node scripts/capture-screenshots.ts` 真跑 `node dist/daemon.js` + 本地 IM 替身生成，清单见 `docs/screenshots/manifest.json`）：

![关联链卡片全量态](docs/screenshots/01-card-full-1440.png)

![空态](docs/screenshots/02-card-empty.png) ![错态](docs/screenshots/03-card-error.png) ![加载态](docs/screenshots/04-card-loading.png)

![CLI 真实终端会话](docs/screenshots/06-cli-session.png)

---

## 概念 / 实测对照

### 视觉目标

本产品的界面就是群机器人的卡片，没有独立网页。视觉目标写在 `docs/concepts/`（结构化视觉目标卡），
结构化描述如下：

- **画面类型**：IM 卡片（企业微信 template_card / 飞书交互卡）。主屏一屏一个主角：
  「追到 N 次台次 · 同批另涉 M 台 · 共 K 人」这一行占最大视觉权重。
- **视觉语言**：克制的信息密度 + 医院纸质交班本的顺序感（病例 → 台次 → 批次 → 同批台次，
  逐段向下，不跳段）。配色走令牌制：主色用于主结论，语义四色区分
  已关联 / 待人工确认 / 读取失败 / 已上报。
- **七态齐备**：默认 / 悬停 / 按下 / 焦点可见 / 禁用 / 加载 / 空与错态；
  加载态用令牌骨架块，空态给「换病例号重查 / 看日报漏报」两个下一步动作，
  错态点名来源与原因码并给「重试」；操作反馈「提交中 → 已确认」并禁用按钮防重复提交。
- **必须可达的约束**：卡片只有标题栏、若干字段行、分隔线与按钮四种元素——
  不用图标字体、不用插画、不做渐变。所有间距与字号走统一令牌；数字用等宽 `tabular-nums`；
  尊重 `prefers-reduced-motion`。

### 实测证据

真实运行截图见 `docs/screenshots/`（共 10 张 PNG，含全量态、空态、错态、加载态、
1440 / 1024 / 768 / 390 四视口、CLI 终端会话与导出报告片段）。四视口对照：

![1440 视口](docs/screenshots/05-card-full-1440.png) ![1024 视口](docs/screenshots/05-card-full-1024.png)

![768 视口](docs/screenshots/05-card-full-768.png) ![390 视口](docs/screenshots/05-card-full-390.png)

![导出报告片段](docs/screenshots/07-export-report.png)

> **诚实标注**：上为视觉目标（设计意图），下为实测证据（真实运行产物）。
> 目标与实现在视觉上必然有差距——本环境未接入真实企业微信 / 飞书客户端，
> 截图是真实 daemon 与判定内核产出的 `CardBody` 在本地浏览器按同一批令牌渲染的结果，
> 与真实 IM 客户端的自带控件样式、品牌区、操作条与字体渲染无法完全一致；
> 系统也无独立网页，卡片为主交付面。截图取自真实运行环境，不做「事后效果图」。

---

## 架构与数据流

```
┌──────────────────────────────────────────────────────────────────────┐
│  三类只读来源：CSSD 投递目录(.csv) / HIS 只读视图 / LIS 微生物接口     │
└───────────────┬──────────────────────────────────────────────────────┘
                │ 统一取数契约（19 标量字段 + 行级证据锚点）
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  取数层  src/sources/                                               │
│  编码识别 → 表头定位 → 列别名映射 → 合并单元格续行 → 行级校验         │
│  失败行带统一错误码，显式的 FailedRow / SourceError，不静默吞          │
└───────────────┬──────────────────────────────────────────────────────┘
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  键层  src/keys/                                                     │
│  批号七类异写归一化 → 三元键（批号 + 灭菌器 + 灭菌日期）→ 基数检查      │
│  台次号版本化 → 行级证据锚点与三类锚点原文回放                         │
└───────────────┬──────────────────────────────────────────────────────┘
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  判定内核  src/trace/kernel.ts（R1/R2/R3/R6/R7 + 漏报率 + 状态机）    │
│  关联链 → Card AST（四段固定 + 逐节点锚点）→ 企业微信 / 飞书卡片       │
└───────────────┬──────────────────────────────────────────────────────┘
                │ 人工逐条确认后
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  上报与持久化  src/report/ + src/store/                             │
│  WS 670 齐备性守卫 → 幂等出站 → 两级回执 → 重投/升级                  │
│  SQLite 迁移 + 按月分区 + 幂等键 TTL + 审计事件链（状态与审计同事务）  │
└───────────────┬──────────────────────────────────────────────────────┘
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  常驻 daemon + 运维 CLI                                              │
│  watcher / 巡检 / 重投队列 / IM 回调接收器；status/trace/retry/...     │
└──────────────────────────────────────────────────────────────────────┘
```

### 关键不变量

- **脏数据不静默改数**：读不动的行一律落成带原因码的失败行，绝不丢弃、绝不猜值；watcher 对脏文件整体拒绝，不部分入库。
- **批次靠三元键判定**：只比批号字符串不判关联——「同号不同炉」「同炉不同号」都会把召回面算错。
- **归一化幂等**：同一个批号归一化一次与归一化两次结果必须相同；策略名随判定落库。
- **证据锚点逐字可回放**：结论引用的原文行，回放出来必须与锚点记录的逐字相等，缺锚点不渲染。
- **产物幂等**：同一幂等键（上报 / 回调 / 指令）重复触发只落一条；已终态上报键不参与 TTL 清理。
- **状态与审计同成同败**：状态推进与审计事件在同一 SQLite 事务内完成，非法跃迁拒绝并回滚。
- **模型只做受限候选**：规则命中为空才调模型，输出只含候选与证据句，不判定、不推进状态。

---

## 安全与合规边界

- **只读院内系统**：只读 HIS 视图、LIS 微生物接口与消毒供应室台账；不写 HIS、不改病历、
  不碰医保与处方数据。出站只有区域院感监测平台与群机器人两处。
- **不落患者可识别明细**：姓名、身份证号、住院号不入库、不进卡片、不进日志、不送模型。
- **结论待人工确认**：判定结果只是候选事实，护士长逐条确认之前不推进到「已确认」、
  不发召回核查卡、不上报。
- **凭据只走环境变量**：不落 `.env` 到仓库、不写进日志与导出文件；`.env.example` 仅列键名与说明。
- **WS 670 口径标注**：映射表驱动、可替换不动代码；原文未收录的具体数据元编号逐条标注
  「经验推断 / 待官方 PDF 复核」，换表即可对齐正式 PDF。

---

## 验收与自检

| 验收项 | 命令 | 期望结果 |
|--------|------|----------|
| 类型检查与构建 | `npm run build` | 无错误，`dist/` 产出 |
| 竖切用例 | `npm run test:slice` | 12 条断言全通过 |
| 全量用例 | `npm test` | 全部通过，0 失败 |
| 金标准全量回归 | `node scripts/gold-report.ts` | precision=1.0000，recall=1.0000，rejectRate=0.1714，误判 0 |
| 人工基线 benchmark | `node scripts/benchmark.ts` | 10 例对比与锚点 10/10 写入 `reports/benchmark.md` |
| 端到端产出 | `node dist/cli.js trace --drop-dir tests/fixtures/cssd --out out/verdicts.csv` | `out/verdicts.csv` 生成，含 ≥ 1 行带 `basis_line` 与 `source_file` 的判定 |
| 脏行显式拒绝 | 同上 | 产物含 `ROW_TRUNCATED`、`INVALID_LOT_NO`、`KEY_INCOMPLETE` 三类原因码 |
| 结果幂等 | 连续跑两次后 `diff` 两个 CSV | 两个文件逐字节相同 |
| 设计令牌一致性 | `npx vitest run tests/theme.test.ts` | 真源 ↔ 出口 ↔ 评审副本逐字段相等，源码零裸色值 |
| 令牌评审副本 | `node scripts/gen-tokens.mjs` | 从真源重新生成 `design-system/default/tokens.json` 与 `tokens.css` |
| 真实运行截图 | `node scripts/capture-screenshots.ts` | `docs/screenshots/` 产出 10 张真实 PNG 与 `manifest.json` |
| 干净检出复现 | `bash scripts/verify.sh` | 安装 → 构建 → 全量测试 → `out/verdicts.csv` 一条命令通过 |
| 关注区块 | `grep -q '## 关注我们' README.md && grep -q 'qrcode.jpg' README.md` | 均命中 |

---

## 项目结构

```
infection-trace-recall/
├── src/
│   ├── config.ts                 # 配置面：zod 校验 12 凭据 + 14 默认项，缺凭据点名
│   ├── daemon.ts                 # 常驻进程组装：watcher + 巡检 + 重投队列 + IM 回调接收器
│   ├── cli.ts                    # 运维 CLI：status / trace / retry / export / replay
│   ├── im/
│   │   ├── card.ts               # 平台无关 Card AST + CardBody 纯渲染
│   │   ├── theme.ts              # 卡片设计令牌的唯一出口（颜色 / 字号 / 间距 / 动效）
│   │   ├── tokens.json           # 令牌机器可读真源（唯一允许出现色值的地方）
│   │   ├── render.ts             # 骨架卡片构造
│   │   ├── state.ts              # 七态卡片、操作反馈与重复提交防护
│   │   ├── router.ts             # 四条 IM 指令注册表、中文解析、权限与审计
│   │   ├── callback.ts           # 回调验签、AES 解密、幂等与事务边界
│   │   ├── wecom.ts              # 企业微信模板卡、限流、同批合并与退避重投
│   │   └── feishu.ts             # 飞书交互卡与按钮回调语义等价
│   ├── keys/
│   │   ├── normalize.ts          # 批号 / 灭菌器 / 日期归一化（具名策略、幂等）
│   │   ├── triple-key.ts         # 批次三元键构造、相等判定与基数检查
│   │   ├── case-key.ts           # 手术台次号合成与版本化对齐
│   │   └── evidence.ts           # 行级证据锚点、三类锚点与原文回放
│   ├── sources/
│   │   ├── contract.ts           # 统一取数契约 CaseTraceBundle
│   │   ├── errors.ts             # 17 个统一错误码、严重级别、失败行与异常
│   │   ├── his-sql.ts            # HIS 只读视图适配器（写语句前置拒绝）
│   │   ├── lis-http.ts           # LIS 微生物 HTTP 适配器（Bearer + 超时）
│   │   ├── binding.ts            # 标本号 → 病例号 → 台次号二次绑定
│   │   └── cssd-drop.ts          # 批次台账文件投递解析（编码识别 / 表头 / 脏形态）
│   ├── trace/
│   │   ├── kernel.ts             # 判定内核 v1（R1/R2/R3/R6/R7 + 混淆矩阵门槛）
│   │   ├── link-encoding.ts      # R1 编码精确匹配与观察窗
│   │   ├── link-batch.ts         # R2 三元键批次关联
│   │   ├── ambiguity.ts          # R7 基数歧义候选
│   │   ├── exposure.ts           # R3 同批暴露面聚合与去重
│   │   ├── r6-merge.ts           # R6 受限语义归并候选
│   │   ├── missed-report-rate.ts # WS/T 312—2023 §6.2.2 漏报率
│   │   ├── node-state.ts         # 八态状态机与非法跃迁拒绝
│   │   ├── timing.ts             # 观察窗与三时钟口径
│   │   ├── ack.ts                # 受理级 / 应用级回执分类
│   │   ├── partial.ts            # 未关联段汇总
│   │   ├── run.ts                # 四节点串行编排与幂等复用
│   │   ├── events.ts             # 事件模型与 before 游标分页语义
│   │   └── render.ts             # 关联链 → 四段固定 Card AST（逐节点锚点）
│   ├── model/
│   │   ├── gateway.ts            # OpenAI-compatible 单一出口 + zod schema
│   │   ├── degrade.ts            # 字段级脱敏、重试降级与审计元数据
│   ├── report/
│   │   ├── ws670-map.ts          # WS 670 映射表与启动校验
│   │   ├── completeness.ts       # 逐 linkId 必填齐备性守卫
│   │   ├── outbound.ts           # 幂等出站与两级回执
│   │   └── retry-queue.ts        # 指数退避重投、pending_writeback 与人工补报
│   ├── store/
│   │   ├── schema.ts             # SQLite 表结构与按版本事务迁移、按月分区
│   │   ├── db.ts                 # 数据库入口（CF_DB_PATH）
│   │   ├── idempotency.ts        # 幂等键原子占用、TTL 与终态保留
│   │   └── audit.ts              # 审计事件链、事务边界与 PHI 守卫
│   ├── ops/
│   │   ├── logger.ts             # 结构化日志与 17 码三段映射
│   │   ├── watcher.ts            # CSSD 目录 watcher 与 10 万行级流式月度入库
│   │   ├── patrol.ts             # 定时巡检、超时升级与日报卡片
│   │   └── exporter.ts           # CSV（UTF-8 BOM）与 JSON 清单导出
│   └── util/
│       └── encoding.ts           # UTF-8 严格解码 + GB18030 回退
├── tests/
│   ├── gold/                     # 70 例人工标注金标准夹具与防自产泄漏校验
│   ├── stress/                   # 10 万行级合成数据基线与 manifest
│   ├── fixtures/                 # 脱敏业务事实、三形态对拍组与 CSV 样例
│   ├── sources/                  # 三适配器一致性与错误码测试
│   ├── keys/  trace/  im/  model/  report/  store/  ops/  benchmark/  slice/
│   └── theme.test.ts  config.test.ts  daemon.test.ts
├── scripts/
│   ├── gold-report.ts            # 金标准全量回归与报告刷新
│   ├── benchmark.ts              # 人工基线 benchmark 与报告刷新
│   ├── capture-screenshots.ts    # 真实 daemon + IM 替身 + 浏览器截图采集
│   ├── gen-dataset.ts            # 固定种子合成数据生成器
│   ├── gen-tokens.mjs            # 从令牌真源生成 design-system/ 评审副本
│   ├── make-fixture.mjs          # 把 UTF-8 源台账转成 GB18030 投递文件
│   └── check-tokens.mjs          # 裸色值 / 裸字号 / 裸间距 / emoji 扫描
├── design-system/
│   └── default/                  # 评审基线：MASTER.md + tokens.json + tokens.css
├── docs/
│   ├── DESIGN.md                 # 卡片设计落地规范（令牌 / 七态 / 空错态文案）
│   ├── interface-spec.md         # 出入站接口、映射表、幂等键、错误码与回执契约
│   ├── synthetic-data.md         # 合成数据口径与使用边界
│   ├── concepts/                 # 视觉目标（结构化视觉目标卡）
│   └── screenshots/              # 10 张真实运行截图与 manifest.json
├── reports/
│   ├── gold-matrix.md / .json    # 金标准混淆矩阵与逐条误判清单
│   └── benchmark.md / .json      # 人工基线 benchmark 实测报告
├── out/                          # 运行产物（判定 CSV 等），不随仓库提交
├── .env.example                  # 26 个配置键名与说明，无真实值
├── package.json                  # 依赖与脚本
├── tsconfig.json                 # TypeScript 严格模式配置
├── qrcode.jpg                    # README 关注区块引用的图片
└── README.md                     # 本说明
```

---

## License

MIT

---

## 关注我们

欢迎扫码关注公众号，获取项目更新与交流加群：

![关注我们](qrcode.jpg)