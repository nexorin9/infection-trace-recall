# 出入站接口规范

本文档是运维与对接的契约真源。系统形态为 **IM 机器人 + 常驻 daemon + 运维 CLI**，不对外开业务 HTTP 面；唯一入站 HTTP 是 IM 按钮回调接收器（仅监听 `127.0.0.1`）。

## 1. 入站数据源（只读）

| 来源 | 协议 | 凭据位 | 说明 |
| --- | --- | --- | --- |
| HIS | 只读 SQL 视图 | `CF_HIS_DSN` | 写语句在执行前被 `assertReadOnlySql` 拒绝 |
| LIS | `GET {CF_LIS_BASE_URL}/api/v1/microbiology/{specimen_no}` | `CF_LIS_API_TOKEN`（Bearer） | 超时 `CF_LIS_TIMEOUT_MS`，默认 3000ms；同标本去重幂等 |
| CSSD | 投递目录 CSV（UTF-8 / GB18030） | `CF_CSSD_DROP_DIR` | 按 `(文件名, 大小, mtime, sha256)` 增量去重；脏文件整体拒收 |

三路统一产出 `CaseTraceBundle`（19 个标量字段 + 行级证据锚点），由 `tests/sources/conformance.test.ts` 做一致性对拍。

## 2. 入站 IM 回调

- 路径：`POST /im/callback`（仅回环地址）
- 验签：`msg_signature = sha1(sort(token, timestamp, nonce, encrypt))`，`CF_IM_CALLBACK_TOKEN`；时间戳 5 分钟窗口
- 解密：AES-256-CBC，密钥来自 43 位 Base64 `CF_IM_ENCODING_AES_KEY`（前 16 字节作 IV），明文 = 16 字节随机前缀 + 4 字节大端长度 + msg + receiveid
- 幂等：`CallbackPayload.idempotency_key` 同键只处理一次
- 事务边界：状态推进与审计写入同成同败，失败回滚

## 3. 出站上报（区域院感监测平台）

- 路径：`POST {CF_INFECTION_BASE_URL}/api/v1/case-trace-reports`
- 认证：`Authorization: Bearer {CF_INFECTION_API_TOKEN}`
- 幂等键：`reportIdempotencyKey(caseNo, chainVersion) = case_no|chain_version`；同时写入请求头 `Idempotency-Key` 与请求体 `idempotency_key`
- 请求体按 WS 670 四分区组织：`case_info / infection_info / operation_info / exposure_info`，并附带 `ws670_map_version`
- 出站守卫：`guardBeforeOutbound` 先按 `linkId` 逐条校验必填齐备性，缺任一项拒写（出站调用次数为 0）

### 两级回执语义

| 回执级别 | 判定条件 | 状态推进 |
| --- | --- | --- |
| 受理级 `acceptance_only` | 下游仅受理，无 `receipt_no` | **不**置 `reported`，入重投队列 |
| 应用级 `reported` | 响应含非空 `receipt_no` | 置 `reported` |

重投队列最多 3 次指数退避；超次置 `pending_writeback` 且只发 1 条升级消息「已重投 3 次仍未拿到回执号，需人工到区域平台确认」。人工补报后由 `manualResolve` 或 `node dist/cli.js retry --key <键> --receipt <回执号>` 回填回执号解除。

## 4. WS 670 映射表

- 映射表真源：`src/report/ws670-map.ts` 的 `DEFAULT_WS670_MAP`（18 条，覆盖四分区）
- 项 15 数据元编号与分区来源原文未收录，逐条标注「经验推断 / 待官方 PDF 复核」；换表不改代码（`loadWs670Map` 启动时校验必填数据元有且仅有一个来源）
- 判定口径：WS/T 312—2023 附录 A.2.1/A.2.2、§6.2.2 漏报率公式、§6.3.5、§6.3.6

## 5. 错误码

统一 17 码定义于 `src/sources/errors.ts` 的 `SOURCE_ERROR_CODES`；错误码 → 中文原因 → 处置建议的三段映射定义于 `src/ops/logger.ts` 的 `ERROR_CODE_GUIDE`，CLI 与卡片错态共用同一份文案。结构化日志字段：`ts / level / run_id / node / code / duration_ms / message`，不落 PHI。

## 6. 幂等键作用域与 TTL

| 作用域 | 键构成 | 默认 TTL | 终态保留 |
| --- | --- | --- | --- |
| `report` | `case_no\|chain_version` | 30 天 | 是（`terminal=1` 不清） |
| `callback` | `idempotency_key` | 24 小时 | 否 |
| `command` | 指令幂等键 | 24 小时 | 否 |

## 7. 状态机与事件链

run 八态：`received → tracing → traced_partial/traced_all → awaiting_confirm → confirmed → reported → acknowledged`（撤回回退 `awaiting_confirm` 并留审计）。事件按单调递增 `seq` 落 `run_events`；查询端口 `queryStoredEvents(db, {runId, before, limit})` 返回 `seq < before` 的更早事件，`nextBefore` 取本页最后一条 seq。

## 8. 运维 CLI

| 子命令 | 用途 |
| --- | --- |
| `status` | run 状态分布、分区行数、事件数、幂等键数 |
| `trace --drop-dir <目录> --out <CSV>` | 台次 ↔ 批次关联判定切片 |
| `retry [list \| --key <键> --receipt <回执号>]` | 待重投清单 / 人工补报回填 |
| `export --kind inventory\|events\|ledger --out <文件>` | 清单与事件链导出（CSV 带 UTF-8 BOM） |
| `replay --run <run_id>` | 只读重放事件链与关联链 |
