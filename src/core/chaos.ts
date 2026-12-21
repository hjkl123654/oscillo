import type { ChaosConfig, Provider } from '../types.js';

export function defaultChaosConfig(): ChaosConfig {
  return {
    enabled: false,
    rateLimit429Rate: 0,
    serverError500Rate: 0,
    overloaded529Rate: 0,
    latencyMs: 0,
    chunkDelayMs: 0,
    truncateStreamAtChunk: null,
    corruptToolJson: false,
    modelPattern: '',
    pathPattern: '',
  };
}

export interface ChaosContext {
  provider: Provider;
  model: string;
  path: string;
  requestIndex: number;
  rng?: () => number;
}

export interface ChaosDecision {
  applied: string[];
  latencyMs: number;
  chunkDelayMs: number;
  truncateStreamAtChunk: number | null;
  corruptToolJson: boolean;
  shortCircuit: {
    status: number;
    headers: Record<string, string>;
    body: string;
    label: string;
  } | null;
}

export function sanitizeChaosConfig(input: Partial<ChaosConfig>, current?: ChaosConfig): ChaosConfig {
  const base = current ? { ...current } : defaultChaosConfig();
  return {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : base.enabled,
    rateLimit429Rate: clampRate(input.rateLimit429Rate, base.rateLimit429Rate),
    serverError500Rate: clampRate(input.serverError500Rate, base.serverError500Rate),
    overloaded529Rate: clampRate(input.overloaded529Rate, base.overloaded529Rate),
    latencyMs: clampInt(input.latencyMs, base.latencyMs, 0, 30000),
    chunkDelayMs: clampInt(input.chunkDelayMs, base.chunkDelayMs, 0, 5000),
    truncateStreamAtChunk:
      input.truncateStreamAtChunk === null
        ? null
        : input.truncateStreamAtChunk !== undefined
          ? clampInt(input.truncateStreamAtChunk, 0, 1, 500)
          : base.truncateStreamAtChunk,
    corruptToolJson:
      input.corruptToolJson !== undefined ? Boolean(input.corruptToolJson) : base.corruptToolJson,
    modelPattern: input.modelPattern !== undefined ? String(input.modelPattern).trim() : base.modelPattern,
    pathPattern: input.pathPattern !== undefined ? String(input.pathPattern).trim() : base.pathPattern,
  };
}

function clampRate(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(1, Math.max(0, val));
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, Math.round(val)));
}

function matchesPattern(value: string, pattern: string): boolean {
  if (!pattern) return true;
  try {
    return new RegExp(pattern, 'i').test(value);
  } catch {
    return value.toLowerCase().includes(pattern.toLowerCase());
  }
}

export function buildProviderErrorPayload(
  provider: Provider,
  status: number,
  message: string,
): { body: string; headers: Record<string, string> } {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-oscillo-chaos': `http-${status}`,
  };
  if (status === 429) {
    headers['retry-after'] = '2';
  }

  if (provider === 'anthropic') {
    const errType =
      status === 429 ? 'rate_limit_error' : status === 529 ? 'overloaded_error' : 'api_error';
    return {
      headers,
      body: JSON.stringify({
        type: 'error',
        error: { type: errType, message: `[Oscillo Chaos] ${message}` },
      }),
    };
  }

  if (provider === 'gemini') {
    const errStatus =
      status === 429 ? 'RESOURCE_EXHAUSTED' : status === 529 ? 'UNAVAILABLE' : 'INTERNAL';
    return {
      headers,
      body: JSON.stringify({
        error: { code: status, status: errStatus, message: `[Oscillo Chaos] ${message}` },
      }),
    };
  }

  // OpenAI / Ollama / custom
  const errType = status === 429 ? 'rate_limit_error' : 'server_error';
  const errCode = status === 429 ? 'rate_limit_exceeded' : status === 529 ? 'overloaded' : 'internal_error';
  return {
    headers,
    body: JSON.stringify({
      error: {
        message: `[Oscillo Chaos] ${message}`,
        type: errType,
        code: errCode,
      },
    }),
  };
}

export function evaluateChaos(config: ChaosConfig, ctx: ChaosContext): ChaosDecision {
  const noOp: ChaosDecision = {
    applied: [],
    latencyMs: 0,
    chunkDelayMs: 0,
    truncateStreamAtChunk: null,
    corruptToolJson: false,
    shortCircuit: null,
  };

  if (!config.enabled) return noOp;
  if (!matchesPattern(ctx.model, config.modelPattern)) return noOp;
  if (!matchesPattern(ctx.path, config.pathPattern)) return noOp;

  const rng = ctx.rng ?? Math.random;
  const applied: string[] = [];

  if (config.latencyMs > 0) applied.push(`latency:${config.latencyMs}ms`);
  if (config.chunkDelayMs > 0) applied.push(`chunk_delay:${config.chunkDelayMs}ms`);
  if (config.truncateStreamAtChunk !== null && config.truncateStreamAtChunk > 0) {
    applied.push(`truncate_at:${config.truncateStreamAtChunk}`);
  }
  if (config.corruptToolJson) applied.push('corrupt_tool_json');

  // Evaluate short-circuit HTTP error injection
  const roll = rng();
  const p429 = config.rateLimit429Rate;
  const p529 = config.overloaded529Rate;
  const p500 = config.serverError500Rate;

  let shortCircuit: ChaosDecision['shortCircuit'] = null;
  if (p429 > 0 && roll < p429) {
    const payload = buildProviderErrorPayload(ctx.provider, 429, 'Simulated 429 rate limit exceeded');
    shortCircuit = { status: 429, ...payload, label: 'chaos:429' };
    applied.push('chaos:429');
  } else if (p529 > 0 && roll < p429 + p529) {
    const payload = buildProviderErrorPayload(ctx.provider, 529, 'Simulated 529 provider overloaded');
    shortCircuit = { status: 529, ...payload, label: 'chaos:529' };
    applied.push('chaos:529');
  } else if (p500 > 0 && roll < p429 + p529 + p500) {
    const payload = buildProviderErrorPayload(ctx.provider, 500, 'Simulated 500 internal server error');
    shortCircuit = { status: 500, ...payload, label: 'chaos:500' };
    applied.push('chaos:500');
  }

  return {
    applied,
    latencyMs: config.latencyMs,
    chunkDelayMs: config.chunkDelayMs,
    truncateStreamAtChunk: config.truncateStreamAtChunk,
    corruptToolJson: config.corruptToolJson,
    shortCircuit,
  };
}

export function maybeCorruptToolJson(rawBody: string, provider: Provider): string {
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    if (provider === 'anthropic' && Array.isArray(parsed.content)) {
      for (const block of parsed.content) {
        if (block && typeof block === 'object' && (block as { type?: string }).type === 'tool_use') {
          (block as { input?: unknown }).input = '{"broken": true, "truncated":';
          return JSON.stringify(parsed);
        }
      }
    }
    if (Array.isArray(parsed.choices)) {
      const first = parsed.choices[0] as { message?: { tool_calls?: Array<{ function?: { arguments?: string } }> } } | undefined;
      if (first?.message?.tool_calls?.[0]?.function) {
        first.message.tool_calls[0].function.arguments = '{"broken": true, "truncated":';
        return JSON.stringify(parsed);
      }
    }
    if (provider === 'gemini' && Array.isArray(parsed.candidates)) {
      const first = parsed.candidates[0] as { content?: { parts?: Array<{ functionCall?: { args?: unknown } }> } } | undefined;
      const callPart = first?.content?.parts?.find((p) => p.functionCall);
      if (callPart?.functionCall) {
        callPart.functionCall.args = { __oscillo_corrupted: '{truncated' };
        return JSON.stringify(parsed);
      }
    }
  } catch {
    // leave body untouched if not JSON
  }
  return rawBody;
}
