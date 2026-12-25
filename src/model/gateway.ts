/**
 * 模型层单一出口：OpenAI-compatible ModelGateway。
 *
 * ai_role=assist。协议只选 OpenAI-compatible，业务层不得直接耦合厂商 SDK：
 * 院内自建端点、本地模型与云服务共用同一配置面，全部从环境变量读。
 * 结构化输入输出用 zod 校验，校验失败返回明确错误码而非抛未捕获异常。
 *
 * 凭据位：CF_MODEL_BASE_URL / CF_MODEL_API_KEY / CF_MODEL_NAME /
 *        CF_MODEL_TIMEOUT_MS / CF_MODEL_MAX_RETRIES
 */

import { z } from 'zod';

export const MODEL_ENV = {
  baseUrl: 'CF_MODEL_BASE_URL',
  apiKey: 'CF_MODEL_API_KEY',
  name: 'CF_MODEL_NAME',
  timeoutMs: 'CF_MODEL_TIMEOUT_MS',
  maxRetries: 'CF_MODEL_MAX_RETRIES',
} as const;

export const ChatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string().min(1),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ModelRequestSchema = z.object({
  messages: z.array(ChatMessageSchema).min(1),
  temperature: z.number().min(0).max(2).default(0),
  max_tokens: z.number().int().positive().default(512),
  response_format: z.enum(['json_object', 'text']).default('json_object'),
});
export type ModelRequest = z.infer<typeof ModelRequestSchema>;

export const ModelResponseSchema = z.object({
  id: z.string().default(''),
  model: z.string().default(''),
  choices: z
    .array(
      z.object({
        index: z.number().int().default(0),
        message: z.object({ role: z.string(), content: z.string() }),
        finish_reason: z.string().nullable().default(null),
      })
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().default(0),
      completion_tokens: z.number().int().nonnegative().default(0),
      total_tokens: z.number().int().nonnegative().default(0),
    })
    .optional(),
});
export type ModelResponse = z.infer<typeof ModelResponseSchema>;

export type ModelConfig = {
  baseUrl: string;
  apiKey: string;
  name: string;
  timeoutMs: number;
  maxRetries: number;
};

export function modelConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ModelConfig | undefined {
  const baseUrl = (env[MODEL_ENV.baseUrl] ?? '').trim();
  const apiKey = (env[MODEL_ENV.apiKey] ?? '').trim();
  const name = (env[MODEL_ENV.name] ?? '').trim();
  if (baseUrl.length === 0 || apiKey.length === 0 || name.length === 0) {
    return undefined;
  }
  const timeoutMs = Number(env[MODEL_ENV.timeoutMs] ?? 10000);
  const maxRetries = Number(env[MODEL_ENV.maxRetries] ?? 2);
  return {
    baseUrl: baseUrl.replace(/\/+$/u, ''),
    apiKey,
    name,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10000,
    maxRetries: Number.isFinite(maxRetries) && maxRetries >= 0 ? Math.min(Math.floor(maxRetries), 2) : 2,
  };
}

export type ModelCallResult =
  | { ok: true; response: ModelResponse; content: string; attempts: number }
  | { ok: false; code: 'REQUEST_INVALID' | 'TIMEOUT' | 'HTTP_ERROR' | 'NETWORK_ERROR' | 'SCHEMA_INVALID'; reason: string; attempts: number };

/** 组装 OpenAI-compatible 请求体（供协议兼容性测试锁定形状）。 */
export function buildChatRequestBody(config: ModelConfig, request: ModelRequest): Record<string, unknown> {
  return {
    model: config.name,
    messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
    temperature: request.temperature,
    max_tokens: request.max_tokens,
    response_format: { type: request.response_format },
  };
}

export class ModelGateway {
  private readonly config: ModelConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ModelConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  getConfig(): ModelConfig {
    return { ...this.config };
  }

  /** 单次调用：构造请求、校验响应；失败返回明确错误码，不抛未捕获异常。 */
  async chat(request: unknown): Promise<ModelCallResult> {
    const parsed = ModelRequestSchema.safeParse(request);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'REQUEST_INVALID',
        reason: `请求 schema 校验失败：${parsed.error.issues.map((i) => i.path.join('.')).join('、')}`,
        attempts: 0,
      };
    }
    const body = buildChatRequestBody(this.config, parsed.data);
    try {
      const response = await this.fetchImpl(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      if (!response.ok) {
        return { ok: false, code: 'HTTP_ERROR', reason: `HTTP ${response.status}`, attempts: 1 };
      }
      const raw = (await response.json()) as unknown;
      const validated = ModelResponseSchema.safeParse(raw);
      if (!validated.success) {
        return {
          ok: false,
          code: 'SCHEMA_INVALID',
          reason: `响应 schema 校验失败：${validated.error.issues.map((i) => i.path.join('.')).join('、')}`,
          attempts: 1,
        };
      }
      return {
        ok: true,
        response: validated.data,
        content: validated.data.choices[0]?.message.content ?? '',
        attempts: 1,
      };
    } catch (err) {
      const name = (err as Error).name;
      return {
        ok: false,
        code: name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
        reason: (err as Error).message,
        attempts: 1,
      };
    }
  }
}
