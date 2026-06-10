import Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

let cached: Anthropic | null = null;
function client(): Anthropic {
  if (!cached) cached = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return cached;
}

export const getModel = (): string => process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-6';

export interface ClaudeCall {
  system?: string;
  user: string;
  maxTokens?: number;
  cacheKey: string;
}

export interface ClaudeResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  cacheHit: boolean;
}

export async function callClaude(call: ClaudeCall): Promise<ClaudeResult> {
  const cacheDir = path.join(process.env.CACHE_DIR ?? '.cache', 'claude');
  await mkdir(cacheDir, { recursive: true });
  const model = getModel();
  const hash = createHash('sha256')
    .update(model + (call.system ?? '') + call.user + call.cacheKey)
    .digest('hex');
  const cachePath = path.join(cacheDir, `${hash}.json`);

  if (existsSync(cachePath)) {
    const cachedResult = JSON.parse(await readFile(cachePath, 'utf-8')) as ClaudeResult;
    return { ...cachedResult, cacheHit: true };
  }

  const resp = await client().messages.create({
    model,
    max_tokens: call.maxTokens ?? 4096,
    system: call.system,
    messages: [{ role: 'user', content: call.user }],
  });

  const text = resp.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n');

  const result: ClaudeResult = {
    text,
    inputTokens: resp.usage.input_tokens,
    outputTokens: resp.usage.output_tokens,
    cacheHit: false,
  };
  await writeFile(cachePath, JSON.stringify(result, null, 2));
  return result;
}

export function extractJSON<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text;
  const start = raw.search(/[{[]/);
  if (start < 0) throw new Error(`No JSON found in: ${text.slice(0, 200)}`);
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  const open = raw[start];
  const close = open === '{' ? '}' : ']';
  for (let i = start; i < raw.length; i++) {
    const c = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else {
      if (c === '"') inStr = true;
      else if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
  }
  if (end < 0) throw new Error('Unbalanced JSON');
  return JSON.parse(raw.slice(start, end + 1)) as T;
}
