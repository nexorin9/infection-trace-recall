#!/usr/bin/env node
/**
 * 把可读的 UTF-8 台账源文件转成 GB18030 编码的投递文件。
 *
 * 为什么要有这一步：消毒供应室从 Windows 版 Excel 导出的台账在中文 Windows 上
 * 默认是 GB18030，文件里带生僻字（郜、昝、冼）。解析器必须真的面对非 UTF-8 字节，
 * 否则「编码识别」只是纸面功能。仓库里保留 UTF-8 源文件（可读、可 diff），
 * 用本脚本生成投递目录里的 GB18030 产物。
 *
 * 用法：node scripts/make-fixture.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import iconv from 'iconv-lite';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const SOURCE = join(root, 'tests', 'fixtures', 'source', '批次台账-样例.utf8.csv');
const TARGET = join(root, 'tests', 'fixtures', 'cssd', '批次台账-样例.csv');

const text = readFileSync(SOURCE, 'utf-8');
writeFileSync(TARGET, iconv.encode(text, 'gb18030'));
console.log(`已生成 ${TARGET}（GB18030，${Buffer.byteLength(iconv.encode(text, 'gb18030'))} 字节）`);
