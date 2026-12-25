# 合成数据基线的来源、用途与边界

## 来源

`tests/stress/` 下的全部数据由 `scripts/gen-dataset.ts` 脚本化生成，固定随机种子 `20240301`，
零网络依赖，离线可跑；所有编号均为 `<SYN-*>` / `SSD-*` 占位形态，**不是真实院内数据**，
也不是对真实医院的脱敏复刻。GB18030 脏样本由 `iconv-lite` 本地编码生成。

## 用途

1. 月度增量入库的容量压测（主台账 100000 行 + 台次记录 5000 条）；
2. 三形态等价性验证（同一批业务事实在 SQL / HTTP / 文件三种表示下的同一内部结构）；
3. 脏形态鲁棒性（多表头、合并续行、GB18030 生僻字、前导零被吞、重复批次号、末行截断）。

## 边界（硬规则）

- **不参与判定准确率**：precision / recall / 拒判率一律只认 `tests/gold/` 的人工标注 70 例。
- 生成脚本拒绝写入 `tests/gold/`；写错目录会抛 `OUT_DIR_FORBIDDEN`。
- `tests/stress/manifest.json` 记录每个文件的行数、字节数、sha256 与生成参数；同 seed 两次运行逐字节一致。
- 不得把合成数据当作真实病例用于临床、科研或上报；不得删除 README 与本报告中的来源说明。

## 复现

```bash
node scripts/gen-dataset.ts
npx vitest run tests/stress/dataset.test.ts
```
