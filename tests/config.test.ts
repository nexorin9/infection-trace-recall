/**
 * 任务 43：配置面验证。
 * 断言：缺任一必填凭据时报错点名该键；全齐时配置加载成功；非凭据默认值与覆盖；.env.example 键名一一对应且无真实值。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CONFIG_ENV_KEYS,
  ConfigError,
  OPTIONAL_DEFAULTS,
  REQUIRED_CREDENTIAL_KEYS,
  loadConfig,
  sampleCredentialEnv,
} from '../src/config.js';

describe('config 凭据必填与点名', () => {
  it('缺任一必填凭据时报错点名该键', () => {
    for (const key of REQUIRED_CREDENTIAL_KEYS) {
      const env = { ...sampleCredentialEnv() };
      delete env[key];
      expect(() => loadConfig(env)).toThrow(key);
      try {
        loadConfig(env);
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigError);
        expect((err as ConfigError).code).toBe('CONFIG_MISSING_CREDENTIALS');
        expect((err as ConfigError).missingKeys).toEqual([key]);
      }
    }
  });

  it('全部缺失时一次性点名所有 12 个键', () => {
    try {
      loadConfig({});
      expect.unreachable('应当抛出 ConfigError');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).missingKeys).toEqual([...REQUIRED_CREDENTIAL_KEYS]);
    }
  });

  it('全齐时配置加载成功，且非凭据项取默认值', () => {
    const config = loadConfig(sampleCredentialEnv());
    expect(config.CF_HIS_DSN).toBe('sqlite:/tmp/his-readonly.db');
    expect(config.CF_TRACE_WINDOW_DAYS).toBe(OPTIONAL_DEFAULTS.CF_TRACE_WINDOW_DAYS);
    expect(config.CF_PATROL_INTERVAL_MS).toBe(OPTIONAL_DEFAULTS.CF_PATROL_INTERVAL_MS);
    expect(config.CF_WATCHER_POLL_MS).toBe(OPTIONAL_DEFAULTS.CF_WATCHER_POLL_MS);
    expect(config.CF_IM_RATE_LIMIT_PER_MIN).toBe(OPTIONAL_DEFAULTS.CF_IM_RATE_LIMIT_PER_MIN);
    expect(config.CF_RETRY_MAX_ATTEMPTS).toBe(OPTIONAL_DEFAULTS.CF_RETRY_MAX_ATTEMPTS);
    expect(config.CF_DAILY_DIGEST_TIME).toBe(OPTIONAL_DEFAULTS.CF_DAILY_DIGEST_TIME);
    expect(config.CF_DB_PATH).toBe(OPTIONAL_DEFAULTS.CF_DB_PATH);
    expect(config.CF_IM_PLATFORM).toBe(OPTIONAL_DEFAULTS.CF_IM_PLATFORM);
  });

  it('非凭据默认项均可覆盖', () => {
    const config = loadConfig({
      ...sampleCredentialEnv(),
      CF_TRACE_WINDOW_DAYS: '14',
      CF_PATROL_INTERVAL_MS: '60000',
      CF_WATCHER_POLL_MS: '1000',
      CF_IM_RATE_LIMIT_PER_MIN: '5',
      CF_RETRY_MAX_ATTEMPTS: '2',
      CF_DAILY_DIGEST_TIME: '07:45',
      CF_MODEL_TIMEOUT_MS: '9000',
      CF_MODEL_MAX_RETRIES: '1',
      CF_LIS_TIMEOUT_MS: '1500',
      CF_DB_PATH: '.data/custom.db',
      CF_IM_PLATFORM: 'feishu',
      CF_DRAIN_TIMEOUT_MS: '12000',
    });
    expect(config.CF_TRACE_WINDOW_DAYS).toBe(14);
    expect(config.CF_PATROL_INTERVAL_MS).toBe(60_000);
    expect(config.CF_WATCHER_POLL_MS).toBe(1_000);
    expect(config.CF_IM_RATE_LIMIT_PER_MIN).toBe(5);
    expect(config.CF_RETRY_MAX_ATTEMPTS).toBe(2);
    expect(config.CF_DAILY_DIGEST_TIME).toBe('07:45');
    expect(config.CF_MODEL_TIMEOUT_MS).toBe(9_000);
    expect(config.CF_MODEL_MAX_RETRIES).toBe(1);
    expect(config.CF_LIS_TIMEOUT_MS).toBe(1_500);
    expect(config.CF_DB_PATH).toBe('.data/custom.db');
    expect(config.CF_IM_PLATFORM).toBe('feishu');
    expect(config.CF_DRAIN_TIMEOUT_MS).toBe(12_000);
  });

  it('非法凭据格式被拒绝并点名键', () => {
    for (const [key, bad] of [
      ['CF_LIS_BASE_URL', 'not-a-url'],
      ['CF_IM_ENCODING_AES_KEY', 'too-short'],
      ['CF_DAILY_DIGEST_TIME', '25:99'],
      ['CF_IM_PLATFORM', 'unknown'],
    ] as const) {
      expect(() => loadConfig({ ...sampleCredentialEnv(), [key]: bad })).toThrow(key);
    }
  });
});

describe('config .env.example 键名一一对应', () => {
  it('键名集合与 config.ts 读取键完全一致且无真实值', () => {
    const text = readFileSync(resolve(process.cwd(), '.env.example'), 'utf8');
    const keys = text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => /^CF_[A-Z0-9_]+=/u.test(line))
      .map((line) => line.split('=')[0]!);
    expect(keys).toEqual([...CONFIG_ENV_KEYS]);
    expect(new Set(keys).size).toBe(keys.length);
    for (const line of text.split(/\r?\n/u)) {
      if (/^CF_[A-Z0-9_]+=/u.test(line.trim())) {
        expect(line.trim().split('=').slice(1).join('=')).toBe('');
      }
    }
  });
});
