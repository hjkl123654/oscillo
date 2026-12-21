import type { CostBreakdown, ModelPricing } from '../types.js';

/**
 * Built-in approximate API pricing table (USD per 1M tokens).
 * Values are best-effort estimates for local debugging & cache-waste visibility.
 */
export const MODEL_PRICING: Record<string, ModelPricing> = {
  // Anthropic
  'claude-opus-4': { inputPerM: 15.0, outputPerM: 75.0, cacheReadPerM: 1.5, cacheWritePerM: 18.75 },
  'claude-sonnet-4': { inputPerM: 3.0, outputPerM: 15.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'claude-3-7-sonnet': { inputPerM: 3.0, outputPerM: 15.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'claude-3-5-sonnet': { inputPerM: 3.0, outputPerM: 15.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'claude-haiku-4': { inputPerM: 1.0, outputPerM: 5.0, cacheReadPerM: 0.1, cacheWritePerM: 1.25 },
  'claude-3-5-haiku': { inputPerM: 0.8, outputPerM: 4.0, cacheReadPerM: 0.08, cacheWritePerM: 1.0 },
  // OpenAI
  'gpt-5': { inputPerM: 1.25, outputPerM: 10.0, cacheReadPerM: 0.125, cacheWritePerM: 1.25 },
  'gpt-4.1-mini': { inputPerM: 0.4, outputPerM: 1.6, cacheReadPerM: 0.1, cacheWritePerM: 0.4 },
  'gpt-4.1-nano': { inputPerM: 0.1, outputPerM: 0.4, cacheReadPerM: 0.025, cacheWritePerM: 0.1 },
  'gpt-4.1': { inputPerM: 2.0, outputPerM: 8.0, cacheReadPerM: 0.5, cacheWritePerM: 2.0 },
  'gpt-4o-mini': { inputPerM: 0.15, outputPerM: 0.6, cacheReadPerM: 0.075, cacheWritePerM: 0.15 },
  'gpt-4o': { inputPerM: 2.5, outputPerM: 10.0, cacheReadPerM: 1.25, cacheWritePerM: 2.5 },
  'o4-mini': { inputPerM: 1.1, outputPerM: 4.4, cacheReadPerM: 0.275, cacheWritePerM: 1.1 },
  'o3-mini': { inputPerM: 1.1, outputPerM: 4.4, cacheReadPerM: 0.55, cacheWritePerM: 1.1 },
  'o3': { inputPerM: 2.0, outputPerM: 8.0, cacheReadPerM: 0.5, cacheWritePerM: 2.0 },
  // Gemini
  'gemini-2.5-pro': { inputPerM: 1.25, outputPerM: 10.0, cacheReadPerM: 0.31, cacheWritePerM: 1.25 },
  'gemini-2.5-flash': { inputPerM: 0.3, outputPerM: 2.5, cacheReadPerM: 0.075, cacheWritePerM: 0.3 },
  'gemini-2.0-flash': { inputPerM: 0.1, outputPerM: 0.4, cacheReadPerM: 0.025, cacheWritePerM: 0.1 },
  // DeepSeek
  'deepseek-reasoner': { inputPerM: 0.55, outputPerM: 2.19, cacheReadPerM: 0.14, cacheWritePerM: 0.55 },
  'deepseek-r1': { inputPerM: 0.55, outputPerM: 2.19, cacheReadPerM: 0.14, cacheWritePerM: 0.55 },
  'deepseek-chat': { inputPerM: 0.27, outputPerM: 1.1, cacheReadPerM: 0.07, cacheWritePerM: 0.27 },
  'deepseek-v3': { inputPerM: 0.27, outputPerM: 1.1, cacheReadPerM: 0.07, cacheWritePerM: 0.27 },
  // Local / Ollama
  'ollama': { inputPerM: 0, outputPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0 },
};

const FALLBACK_PRICING: ModelPricing = {
  inputPerM: 2.0,
  outputPerM: 8.0,
  cacheReadPerM: 0.2,
  cacheWritePerM: 2.5,
};

const SORTED_KEYS = Object.keys(MODEL_PRICING).sort((a, b) => b.length - a.length);

export function resolveModelPricing(model: string): ModelPricing {
  const m = (model || '').toLowerCase().trim();
  if (!m) return FALLBACK_PRICING;
  if (
    m.startsWith('llama') ||
    m.startsWith('qwen') ||
    m.startsWith('mistral') ||
    m.startsWith('gemma') ||
    m.startsWith('phi') ||
    m.includes(':latest') ||
    m.includes('ollama')
  ) {
    return MODEL_PRICING.ollama;
  }
  if (MODEL_PRICING[m]) return MODEL_PRICING[m];
  for (const key of SORTED_KEYS) {
    if (key !== 'ollama' && m.includes(key)) {
      return MODEL_PRICING[key];
    }
  }
  return FALLBACK_PRICING;
}

export function estimateCost(
  model: string,
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  },
): CostBreakdown {
  const p = resolveModelPricing(model);
  const inputTokens = Math.max(0, usage.inputTokens || 0);
  const outputTokens = Math.max(0, usage.outputTokens || 0);
  const cacheReadTokens = Math.max(0, usage.cacheReadTokens || 0);
  const cacheWriteTokens = Math.max(0, usage.cacheWriteTokens || 0);

  const inputUsd = (inputTokens * p.inputPerM) / 1_000_000;
  const outputUsd = (outputTokens * p.outputPerM) / 1_000_000;
  const cacheReadUsd = (cacheReadTokens * p.cacheReadPerM) / 1_000_000;
  const cacheWriteUsd = (cacheWriteTokens * p.cacheWritePerM) / 1_000_000;
  const cacheSavedUsd = Math.max(0, (cacheReadTokens * (p.inputPerM - p.cacheReadPerM)) / 1_000_000);
  const totalUsd = inputUsd + outputUsd + cacheReadUsd + cacheWriteUsd;

  return {
    totalUsd: roundUsd(totalUsd),
    inputUsd: roundUsd(inputUsd),
    outputUsd: roundUsd(outputUsd),
    cacheReadUsd: roundUsd(cacheReadUsd),
    cacheWriteUsd: roundUsd(cacheWriteUsd),
    cacheSavedUsd: roundUsd(cacheSavedUsd),
  };
}

export function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function formatUsd(value: number): string {
  if (value === 0) return '$0.00';
  if (value < 0.0001) return `$${value.toFixed(6)}`;
  if (value < 0.01) return `$${value.toFixed(5)}`;
  if (value < 1) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}
