import type { Provider, StabilizerConfig } from '../types.js';
import { estimateJsonTokens, estimateTokens } from './tokenizer.js';

export function defaultStabilizerConfig(): StabilizerConfig {
  return {
    enabled: false,
    sortTools: true,
    injectAnthropicCacheControl: true,
    minTokensForBreakpoint: 1024,
  };
}

export function sanitizeStabilizerConfig(
  input: Partial<StabilizerConfig>,
  current?: StabilizerConfig,
): StabilizerConfig {
  const base = current ? { ...current } : defaultStabilizerConfig();
  const minTok =
    typeof input.minTokensForBreakpoint === 'number' && Number.isFinite(input.minTokensForBreakpoint)
      ? Math.max(0, Math.min(100000, Math.round(input.minTokensForBreakpoint)))
      : base.minTokensForBreakpoint;
  return {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : base.enabled,
    sortTools: input.sortTools !== undefined ? Boolean(input.sortTools) : base.sortTools,
    injectAnthropicCacheControl:
      input.injectAnthropicCacheControl !== undefined
        ? Boolean(input.injectAnthropicCacheControl)
        : base.injectAnthropicCacheControl,
    minTokensForBreakpoint: minTok,
  };
}

export interface StabilizeResult {
  body: string;
  changed: boolean;
  applied: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sortArrayByName<T>(items: T[], getName: (item: T) => string): { sorted: T[]; changed: boolean } {
  if (items.length < 2) return { sorted: items, changed: false };
  const originalNames = items.map(getName);
  const sorted = [...items].sort((a, b) => getName(a).localeCompare(getName(b)));
  const sortedNames = sorted.map(getName);
  const changed = originalNames.some((name, idx) => name !== sortedNames[idx]);
  return { sorted, changed };
}

function hasExistingCacheControl(obj: Record<string, unknown>): boolean {
  if (Array.isArray(obj.system)) {
    for (const block of obj.system) {
      if (isPlainObject(block) && block.cache_control) return true;
    }
  }
  if (Array.isArray(obj.tools)) {
    for (const tool of obj.tools) {
      if (isPlainObject(tool) && tool.cache_control) return true;
    }
  }
  if (Array.isArray(obj.messages)) {
    for (const msg of obj.messages) {
      if (!isPlainObject(msg)) continue;
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (isPlainObject(block) && block.cache_control) return true;
        }
      }
    }
  }
  return false;
}

function estimateAnthropicPrefixTokens(obj: Record<string, unknown>): number {
  let total = 0;
  if (typeof obj.system === 'string') {
    total += estimateTokens(obj.system);
  } else if (Array.isArray(obj.system)) {
    total += estimateJsonTokens(obj.system);
  }
  if (Array.isArray(obj.tools)) {
    total += estimateJsonTokens(obj.tools);
  }
  return total;
}

export function stabilizeRequestBody(
  provider: Provider,
  rawBody: string,
  config: StabilizerConfig,
): StabilizeResult {
  if (!config.enabled || !rawBody) {
    return { body: rawBody, changed: false, applied: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { body: rawBody, changed: false, applied: [] };
  }

  if (!isPlainObject(parsed)) {
    return { body: rawBody, changed: false, applied: [] };
  }

  const applied: string[] = [];

  // 1. Deterministic tool sorting
  if (config.sortTools && Array.isArray(parsed.tools)) {
    if (provider === 'gemini') {
      let anyChanged = false;
      const nextGroups = parsed.tools.map((group) => {
        if (!isPlainObject(group) || !Array.isArray(group.functionDeclarations)) {
          return group;
        }
        const { sorted, changed } = sortArrayByName(group.functionDeclarations, (d) =>
          isPlainObject(d) ? String(d.name ?? '') : '',
        );
        if (changed) anyChanged = true;
        return changed ? { ...group, functionDeclarations: sorted } : group;
      });
      if (anyChanged) {
        parsed.tools = nextGroups;
        applied.push('sort_tools');
      }
    } else if (provider === 'anthropic') {
      const { sorted, changed } = sortArrayByName(parsed.tools, (t) =>
        isPlainObject(t) ? String(t.name ?? '') : '',
      );
      if (changed) {
        parsed.tools = sorted;
        applied.push('sort_tools');
      }
    } else {
      // openai / ollama / custom
      const { sorted, changed } = sortArrayByName(parsed.tools, (t) => {
        if (!isPlainObject(t)) return '';
        if (isPlainObject(t.function) && t.function.name !== undefined) {
          return String(t.function.name);
        }
        return String(t.name ?? '');
      });
      if (changed) {
        parsed.tools = sorted;
        applied.push('sort_tools');
      }
    }
  }

  // 2. Anthropic ephemeral cache_control auto-injection
  if (config.injectAnthropicCacheControl && provider === 'anthropic') {
    if (!hasExistingCacheControl(parsed)) {
      const prefixTokens = estimateAnthropicPrefixTokens(parsed);
      if (prefixTokens >= config.minTokensForBreakpoint) {
        if (typeof parsed.system === 'string' && parsed.system.trim().length > 0) {
          parsed.system = [
            {
              type: 'text',
              text: parsed.system,
              cache_control: { type: 'ephemeral' },
            },
          ];
          applied.push('inject_anthropic_cache_control');
        } else if (Array.isArray(parsed.system) && parsed.system.length > 0) {
          const lastIdx = parsed.system.length - 1;
          const lastBlock = parsed.system[lastIdx];
          if (isPlainObject(lastBlock)) {
            parsed.system = [
              ...parsed.system.slice(0, lastIdx),
              { ...lastBlock, cache_control: { type: 'ephemeral' } },
            ];
            applied.push('inject_anthropic_cache_control');
          }
        } else if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
          const lastIdx = parsed.tools.length - 1;
          const lastTool = parsed.tools[lastIdx];
          if (isPlainObject(lastTool)) {
            parsed.tools = [
              ...parsed.tools.slice(0, lastIdx),
              { ...lastTool, cache_control: { type: 'ephemeral' } },
            ];
            applied.push('inject_anthropic_cache_control');
          }
        }
      }
    }
  }

  if (applied.length === 0) {
    return { body: rawBody, changed: false, applied: [] };
  }

  return {
    body: JSON.stringify(parsed),
    changed: true,
    applied,
  };
}
