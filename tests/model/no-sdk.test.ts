/**
 * 任务 33：业务层不得直接 import 任何厂商 SDK 包。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..');
const VENDOR_SDK = /(?:from|import\s*\(|require\s*\()\s*['"](?:openai|anthropic|@anthropic-ai\/sdk|@google\/generative-ai|@azure\/openai|cohere-ai|langchain|llama-index)['"]/u;

function collectTs(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) {
      out.push(...collectTs(path));
    } else if (name.name.endsWith('.ts')) {
      out.push(path);
    }
  }
  return out;
}

describe('业务层不耦合厂商 SDK', () => {
  it('src/trace 与 src/report 源码中无任何厂商 SDK import', () => {
    const files = [...collectTs(join(ROOT, 'src', 'trace')), ...collectTs(join(ROOT, 'src', 'report'))];
    const violations = files.filter((file) => VENDOR_SDK.test(readFileSync(file, 'utf8')));
    expect(violations).toEqual([]);
  });
});
