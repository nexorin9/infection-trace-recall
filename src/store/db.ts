/**
 * SQLite 数据库入口：打开连接并自动执行迁移。
 * 路径由 CF_DB_PATH 指定（默认本机 .data/state.db），凭据类数据不落配置文件。
 */

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { createStoreDb, migrate, type StoreDb } from './schema.js';

export const DB_PATH_ENV = 'CF_DB_PATH';

export function openDatabase(dbPath: string | undefined = process.env[DB_PATH_ENV]): StoreDb {
  const target = (dbPath ?? '').trim();
  const path = target.length === 0 ? ':memory:' : resolve(target);
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = createStoreDb(path);
  migrate(db);
  return db;
}
