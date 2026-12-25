/**
 * 配置面：凭据一律从环境变量读，不落配置文件、不进仓库。
 * 缺任一必填凭据启动即失败并点名缺哪一项；非凭据项各有默认值且可覆盖。
 */

import { z } from 'zod';

export const REQUIRED_CREDENTIAL_KEYS = [
  'CF_HIS_DSN',
  'CF_LIS_BASE_URL',
  'CF_LIS_API_TOKEN',
  'CF_CSSD_DROP_DIR',
  'CF_INFECTION_BASE_URL',
  'CF_INFECTION_API_TOKEN',
  'CF_IM_WEBHOOK_URL',
  'CF_IM_CALLBACK_TOKEN',
  'CF_IM_ENCODING_AES_KEY',
  'CF_MODEL_BASE_URL',
  'CF_MODEL_API_KEY',
  'CF_MODEL_NAME',
] as const;

export type RequiredCredentialKey = (typeof REQUIRED_CREDENTIAL_KEYS)[number];

export const OPTIONAL_DEFAULTS = {
  CF_TRACE_WINDOW_DAYS: 30,
  CF_PATROL_INTERVAL_MS: 3_600_000,
  CF_WATCHER_POLL_MS: 5_000,
  CF_IM_RATE_LIMIT_PER_MIN: 20,
  CF_RETRY_MAX_ATTEMPTS: 3,
  CF_DAILY_DIGEST_TIME: '08:30',
  CF_MODEL_TIMEOUT_MS: 30_000,
  CF_MODEL_MAX_RETRIES: 2,
  CF_LIS_TIMEOUT_MS: 3_000,
  CF_DB_PATH: '.data/state.db',
  CF_IM_PLATFORM: 'wecom',
  CF_DRAIN_TIMEOUT_MS: 30_000,
  CF_PATROL_CONFIRM_TIMEOUT_MS: 1_800_000,
  CF_PATROL_REPORT_TIMEOUT_MS: 3_600_000,
} as const;

/** .env.example 与 config.ts 读取键一一对应（凭据 + 非凭据）。 */
export const CONFIG_ENV_KEYS = [...REQUIRED_CREDENTIAL_KEYS, ...Object.keys(OPTIONAL_DEFAULTS)] as const;

export class ConfigError extends Error {
  readonly code: string;
  readonly missingKeys: readonly string[];

  constructor(code: string, message: string, missingKeys: readonly string[] = []) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
    this.missingKeys = missingKeys;
  }
}

const positiveInt = (fallback: number) =>
  z.preprocess(
    (v) => (v === undefined || v === '' || v === null ? fallback : v),
    z.coerce.number().int().positive()
  );

const nonNegativeInt = (fallback: number) =>
  z.preprocess(
    (v) => (v === undefined || v === '' || v === null ? fallback : v),
    z.coerce.number().int().min(0)
  );

const stringWithDefault = (fallback: string) =>
  z.preprocess((v) => (v === undefined || v === '' || v === null ? fallback : v), z.string().min(1));

const ConfigSchema = z.object({
  // 凭据（必填）
  CF_HIS_DSN: z.string().min(1),
  CF_LIS_BASE_URL: z.string().url(),
  CF_LIS_API_TOKEN: z.string().min(1),
  CF_CSSD_DROP_DIR: z.string().min(1),
  CF_INFECTION_BASE_URL: z.string().url(),
  CF_INFECTION_API_TOKEN: z.string().min(1),
  CF_IM_WEBHOOK_URL: z.string().url(),
  CF_IM_CALLBACK_TOKEN: z.string().min(1),
  CF_IM_ENCODING_AES_KEY: z.string().regex(/^[A-Za-z0-9+/]{43}$/u, '须为 43 位 Base64 编码的 32 字节 AES 密钥'),
  CF_MODEL_BASE_URL: z.string().url(),
  CF_MODEL_API_KEY: z.string().min(1),
  CF_MODEL_NAME: z.string().min(1),
  // 非凭据（有默认值，可覆盖）
  CF_TRACE_WINDOW_DAYS: positiveInt(OPTIONAL_DEFAULTS.CF_TRACE_WINDOW_DAYS),
  CF_PATROL_INTERVAL_MS: positiveInt(OPTIONAL_DEFAULTS.CF_PATROL_INTERVAL_MS),
  CF_WATCHER_POLL_MS: positiveInt(OPTIONAL_DEFAULTS.CF_WATCHER_POLL_MS),
  CF_IM_RATE_LIMIT_PER_MIN: positiveInt(OPTIONAL_DEFAULTS.CF_IM_RATE_LIMIT_PER_MIN),
  CF_RETRY_MAX_ATTEMPTS: positiveInt(OPTIONAL_DEFAULTS.CF_RETRY_MAX_ATTEMPTS),
  CF_DAILY_DIGEST_TIME: z.preprocess(
    (v) => (v === undefined || v === '' || v === null ? OPTIONAL_DEFAULTS.CF_DAILY_DIGEST_TIME : v),
    z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, '日报时间格式须为 HH:mm')
  ),
  CF_MODEL_TIMEOUT_MS: positiveInt(OPTIONAL_DEFAULTS.CF_MODEL_TIMEOUT_MS),
  CF_MODEL_MAX_RETRIES: nonNegativeInt(OPTIONAL_DEFAULTS.CF_MODEL_MAX_RETRIES),
  CF_LIS_TIMEOUT_MS: positiveInt(OPTIONAL_DEFAULTS.CF_LIS_TIMEOUT_MS),
  CF_DB_PATH: stringWithDefault(OPTIONAL_DEFAULTS.CF_DB_PATH),
  CF_IM_PLATFORM: z.preprocess(
    (v) => (v === undefined || v === '' || v === null ? OPTIONAL_DEFAULTS.CF_IM_PLATFORM : v),
    z.enum(['wecom', 'feishu'])
  ),
  CF_DRAIN_TIMEOUT_MS: positiveInt(OPTIONAL_DEFAULTS.CF_DRAIN_TIMEOUT_MS),
  CF_PATROL_CONFIRM_TIMEOUT_MS: positiveInt(OPTIONAL_DEFAULTS.CF_PATROL_CONFIRM_TIMEOUT_MS),
  CF_PATROL_REPORT_TIMEOUT_MS: positiveInt(OPTIONAL_DEFAULTS.CF_PATROL_REPORT_TIMEOUT_MS),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

/** 校验并加载配置；缺凭据时一次性点名所有缺失项，绝不带着 undefined 启动。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const missing = REQUIRED_CREDENTIAL_KEYS.filter((key) => {
    const value = env[key];
    return value === undefined || value.trim().length === 0;
  });
  if (missing.length > 0) {
    throw new ConfigError(
      'CONFIG_MISSING_CREDENTIALS',
      `CONFIG_MISSING_CREDENTIALS: 缺少必填凭据环境变量: ${missing.join(', ')}`,
      missing
    );
  }

  const result = ConfigSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError('CONFIG_INVALID', `CONFIG_INVALID: ${issues}`);
  }

  // AES 密钥解出 32 字节后才算有效（43 位 Base64 补 "="）。
  if (Buffer.from(`${result.data.CF_IM_ENCODING_AES_KEY}=`, 'base64').length !== 32) {
    throw new ConfigError('CONFIG_INVALID', 'CONFIG_INVALID: CF_IM_ENCODING_AES_KEY 不是 32 字节 AES 密钥');
  }
  return result.data;
}

/** 供测试与本地替身构造完整凭据（不写入任何配置文件）。 */
export function sampleCredentialEnv(): Record<RequiredCredentialKey, string> {
  return {
    CF_HIS_DSN: 'sqlite:/tmp/his-readonly.db',
    CF_LIS_BASE_URL: 'https://lis.example.invalid',
    CF_LIS_API_TOKEN: 'replace-with-real-token',
    CF_CSSD_DROP_DIR: '/tmp/cssd-drop',
    CF_INFECTION_BASE_URL: 'https://infection.example.invalid',
    CF_INFECTION_API_TOKEN: 'replace-with-real-token',
    CF_IM_WEBHOOK_URL: 'https://im.example.invalid/hook',
    CF_IM_CALLBACK_TOKEN: 'replace-with-real-token',
    CF_IM_ENCODING_AES_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    CF_MODEL_BASE_URL: 'https://model.example.invalid/v1',
    CF_MODEL_API_KEY: 'replace-with-real-token',
    CF_MODEL_NAME: 'example-model',
  };
}
