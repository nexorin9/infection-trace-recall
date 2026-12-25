/**
 * 指令注册表：群里一句中文指令 → 院内动作。
 *
 * 改写自参考仓库的服务端逻辑注册表
 * （`packages/server/src/ws/agent.ts` 的 executeBot + publishAgentCallback，
 * 以及 `packages/dosespot-core/src/pharmacy-utils.ts` 的 Identifier{system,value} 绑定）：
 * 源仓库把远端动作注册成可调逻辑，本产品把「追查 <病例号>」等中文指令注册成院内动作，
 * 每条指令显式绑定处理器、权限要求与幂等键作用域。
 *
 * 参数缺失一律回可操作提示（含用法示例），不静默；越权调用回拒并记审计。
 */

export const COMMAND_IDS = ['trace-case', 'confirm-recall', 'retry-report', 'daily-digest'] as const;
export type CommandId = (typeof COMMAND_IDS)[number];

export type Role = 'infection_officer' | 'head_nurse' | 'ops';

export type CommandResult =
  | { ok: true; command: CommandId; param: string; idempotencyKey: string; output: unknown }
  | {
      ok: false;
      command?: CommandId;
      code: 'PARAM_MISSING' | 'UNKNOWN_COMMAND' | 'PERMISSION_DENIED' | 'HANDLER_MISSING';
      hint: string;
      idempotencyKey?: string;
    };

export type CommandAudit = {
  at: string;
  actor: string;
  role: Role;
  text: string;
  command?: CommandId;
  code: 'OK' | 'PARAM_MISSING' | 'UNKNOWN_COMMAND' | 'PERMISSION_DENIED' | 'HANDLER_MISSING';
  idempotencyKey?: string;
};

export type CommandHandler = (input: {
  command: CommandId;
  param: string;
  actor: string;
  idempotencyKey: string;
}) => unknown;

export type CommandSpec = {
  id: CommandId;
  /** 中文触发词（按数组顺序匹配）。 */
  triggers: readonly string[];
  /** 是否要求紧跟一个参数（病例号 / 条目号）。 */
  requiresParam: boolean;
  paramLabel: string;
  usage: string;
  roles: readonly Role[];
  /** 幂等键作用域，与业务参数一起构成幂等键。 */
  scope: 'trace' | 'confirm' | 'retry' | 'digest';
  handler: CommandHandler;
};

export function commandSpec(spec: Omit<CommandSpec, 'usage'> & { usage?: string }): CommandSpec {
  return {
    ...spec,
    usage: spec.usage ?? `${spec.triggers[0]} ${spec.paramLabel}`.trim(),
  };
}

/** 中文指令文本 → 指令 + 参数；参数缺失时返回带用法的可操作提示。 */
export function parseCommand(
  text: string,
  specs: readonly CommandSpec[]
): { ok: true; command: CommandId; param: string; spec: CommandSpec } | { ok: false; code: 'PARAM_MISSING' | 'UNKNOWN_COMMAND'; hint: string } {
  const trimmed = text.trim().replace(/^[@/]/u, '');
  for (const spec of specs) {
    for (const trigger of spec.triggers) {
      if (trimmed === trigger || trimmed.startsWith(`${trigger} `) || trimmed.startsWith(`${trigger}\u3000`)) {
        const param = trimmed.slice(trigger.length).trim().replace(/^[:：]/u, '').trim();
        if (spec.requiresParam && param.length === 0) {
          return { ok: false, code: 'PARAM_MISSING', hint: `缺少${spec.paramLabel}。用法：${spec.usage}` };
        }
        return { ok: true, command: spec.id, param, spec };
      }
    }
  }
  return {
    ok: false,
    code: 'UNKNOWN_COMMAND',
    hint: `未识别的指令。可用指令：${specs.map((s) => s.usage).join('；')}`,
  };
}

export const DEFAULT_ROLES: Record<CommandId, readonly Role[]> = {
  'trace-case': ['infection_officer', 'head_nurse', 'ops'],
  'confirm-recall': ['head_nurse'],
  'retry-report': ['infection_officer', 'ops'],
  'daily-digest': ['infection_officer', 'head_nurse', 'ops'],
};

export const DEFAULT_SCOPES: Record<CommandId, CommandSpec['scope']> = {
  'trace-case': 'trace',
  'confirm-recall': 'confirm',
  'retry-report': 'retry',
  'daily-digest': 'digest',
};

/** 注册表。处理器由上层注入，未注册的处理器调用时显式回 HANDLER_MISSING。 */
export class CommandRouter {
  private readonly specs = new Map<CommandId, CommandSpec>();
  private readonly auditLog: CommandAudit[] = [];

  constructor(specs: readonly CommandSpec[] = []) {
    for (const spec of specs) {
      this.register(spec);
    }
  }

  register(spec: CommandSpec): void {
    this.specs.set(spec.id, spec);
  }

  getSpecs(): CommandSpec[] {
    return [...this.specs.values()];
  }

  getAudit(): readonly CommandAudit[] {
    return [...this.auditLog];
  }

  private record(entry: Omit<CommandAudit, 'at'>): void {
    this.auditLog.push({ at: new Date().toISOString(), ...entry });
  }

  dispatch(input: { text: string; role: Role; actor: string }): CommandResult {
    const specs = this.getSpecs();
    const parsed = parseCommand(input.text, specs);
    if (!parsed.ok) {
      this.record({ actor: input.actor, role: input.role, text: input.text, code: parsed.code });
      return { ok: false, code: parsed.code, hint: parsed.hint };
    }
    const { spec, command, param } = parsed;
    const idempotencyKey = `${spec.scope}:${param || 'all'}`;
    if (!spec.roles.includes(input.role)) {
      const hint = `越权：${command} 仅允许 ${spec.roles.join(' / ')} 执行`;
      this.record({
        actor: input.actor,
        role: input.role,
        text: input.text,
        command,
        code: 'PERMISSION_DENIED',
        idempotencyKey,
      });
      return { ok: false, command, code: 'PERMISSION_DENIED', hint, idempotencyKey };
    }
    try {
      const output = spec.handler({ command, param, actor: input.actor, idempotencyKey });
      this.record({
        actor: input.actor,
        role: input.role,
        text: input.text,
        command,
        code: 'OK',
        idempotencyKey,
      });
      return { ok: true, command, param, idempotencyKey, output };
    } catch (err) {
      this.record({
        actor: input.actor,
        role: input.role,
        text: input.text,
        command,
        code: 'HANDLER_MISSING',
        idempotencyKey,
      });
      return {
        ok: false,
        command,
        code: 'HANDLER_MISSING',
        hint: `处理器执行失败：${(err as Error).message}`,
        idempotencyKey,
      };
    }
  }
}

/** 四条内置指令的中文触发词与参数形态。 */
export const COMMAND_TRIGGERS: Record<CommandId, { triggers: readonly string[]; paramLabel: string; requiresParam: boolean }> = {
  'trace-case': { triggers: ['追查', '查病例'], paramLabel: '病例号', requiresParam: true },
  'confirm-recall': { triggers: ['逐条确认', '确认'], paramLabel: '条目号', requiresParam: true },
  'retry-report': { triggers: ['重投', '重报'], paramLabel: '病例号', requiresParam: true },
  'daily-digest': { triggers: ['日报', '看日报'], paramLabel: '日期', requiresParam: false },
};

/** 按默认权限与作用域构造四条指令的注册表项；处理器由调用方注入。 */
export function defaultCommandSpecs(handlers: Record<CommandId, CommandHandler>): CommandSpec[] {
  return COMMAND_IDS.map((id) => {
    const def = COMMAND_TRIGGERS[id];
    return commandSpec({
      id,
      triggers: def.triggers,
      requiresParam: def.requiresParam,
      paramLabel: def.paramLabel,
      roles: DEFAULT_ROLES[id],
      scope: DEFAULT_SCOPES[id],
      handler: handlers[id],
    });
  });
}
