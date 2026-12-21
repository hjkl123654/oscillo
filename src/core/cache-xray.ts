import type {
  CacheDiagnosis,
  CacheDivergence,
  CacheRootCause,
  SessionCacheSummary,
  TraceRecord,
} from '../types.js';
import { resolveModelPricing, roundUsd } from './pricing.js';
import { estimateTokens } from './tokenizer.js';

interface PrefixSections {
  toolsText: string;
  systemText: string;
  messagesText: string;
  combined: string;
}

const TIMESTAMP_REGEX =
  /\b(?:\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}\s+\d{2}:\d{2}:\d{2}|1[6-9]\d{8,11})\b/i;

const VOLATILE_ID_REGEX =
  /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:req|trace|nonce|session|span|corr)[_-][a-zA-Z0-9]{6,}|[0-9a-f]{24,})\b/i;

function stableJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

export function canonicalizePrefix(trace: TraceRecord): PrefixSections {
  const toolsText = trace.tools
    .map((t) => `tool:${t.name} | ${t.description ?? ''} | ${stableJson(t.schema)}`)
    .join('\n');
  const systemText = trace.systemPrompt || '';
  const messagesText = trace.messages
    .map((m) => `[${m.role}] ${m.content}`)
    .join('\n---\n');
  const combined = [
    toolsText ? `## TOOLS\n${toolsText}` : '',
    systemText ? `## SYSTEM\n${systemText}` : '',
    messagesText ? `## MESSAGES\n${messagesText}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return { toolsText, systemText, messagesText, combined };
}

function findFirstCharDiff(a: string, b: string): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 1) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) return i;
  }
  return a.length === b.length ? -1 : minLen;
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function snippetAround(text: string, offset: number, radius = 90): string {
  const start = Math.max(0, offset - Math.floor(radius * 0.4));
  const end = Math.min(text.length, offset + radius);
  const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1));
  const lineEnd = text.indexOf('\n', offset);
  if (lineStart !== -1 || lineEnd !== -1) {
    const ls = lineStart === -1 ? 0 : lineStart + 1;
    const le = lineEnd === -1 ? text.length : lineEnd;
    if (le - ls <= 220) {
      return text.slice(ls, le);
    }
  }
  return text.slice(start, end);
}

function estimateWastedUsd(trace: TraceRecord, invalidatedChars: number): number {
  const pricing = resolveModelPricing(trace.model);
  const deltaPerM = Math.max(0, pricing.inputPerM - pricing.cacheReadPerM);
  if (deltaPerM <= 0) return 0;

  const totalInputBasis =
    trace.usage.inputTokens + trace.usage.cacheWriteTokens;
  if (totalInputBasis <= 0) return 0;

  const approxInvalidatedTokens = Math.min(
    totalInputBasis,
    Math.max(0, estimateTokens('x'.repeat(Math.max(0, invalidatedChars)))),
  );
  // If provider reported zero cache reads on a large request, weigh by full uncached input
  const basisTokens =
    trace.usage.cacheReadTokens === 0 && totalInputBasis >= 512
      ? totalInputBasis
      : Math.max(approxInvalidatedTokens, Math.round(totalInputBasis * 0.5));
  return roundUsd((basisTokens * deltaPerM) / 1_000_000);
}

function computeReportedHitRate(trace: TraceRecord): number {
  const totalPrompt =
    trace.usage.inputTokens +
    trace.usage.cacheReadTokens +
    trace.usage.cacheWriteTokens;
  if (totalPrompt <= 0) return 0;
  return Math.min(1, Math.max(0, trace.usage.cacheReadTokens / totalPrompt));
}

function detectSectionDivergence(
  section: 'tools' | 'system' | 'messages',
  a: string,
  b: string,
): CacheDivergence | null {
  const idx = findFirstCharDiff(a, b);
  if (idx === -1) return null;
  return {
    section,
    line: lineNumberAt(b || a, idx),
    charOffset: idx,
    beforeSnippet: snippetAround(a, idx),
    afterSnippet: snippetAround(b, idx),
  };
}

function adviceForCause(cause: CacheRootCause): string {
  switch (cause) {
    case 'CACHE_HIT':
      return 'Prefix stayed byte-stable. Keep static tools and system prompts at the top.';
    case 'FIRST_TURN':
      return 'Baseline turn recorded. Send a second turn to measure cache hit rate.';
    case 'VOLATILE_TIMESTAMP':
      return 'Move dynamic timestamps/dates out of system prompts and tool definitions into the final user message.';
    case 'NON_DETERMINISTIC_ID':
      return 'Remove random UUIDs, request IDs, or nonces from the cached prefix; pass them via headers or the latest user turn.';
    case 'TOOL_ORDER_DRIFT':
      return 'Sort your tools array deterministically by tool name before every API call so provider prefix caches remain intact.';
    case 'TOOL_SCHEMA_MUTATION':
      return 'Avoid mutating tool descriptions or schemas mid-session; version tool schemas separately or keep them static.';
    case 'MISSING_CACHE_BREAKPOINT':
      return 'Add cache_control: { type: "ephemeral" } on the last static system block or tool definition (Anthropic requires >= 1024 tokens).';
    case 'SYSTEM_PROMPT_EDIT':
      return 'Keep the core system prompt immutable across turns; append per-turn context at the end of messages instead.';
    case 'HISTORY_REWRITE':
      return 'Do not mutate or trim earlier conversation turns mid-session; append-only history preserves prefix caches.';
    case 'MODEL_CHANGED':
      return 'Prompt caches are scoped per model. Switching models resets the cache prefix.';
    default:
      return 'Inspect the exact diff between Turn A and Turn B to stabilize the request prefix.';
  }
}

export function diagnosePair(prev: TraceRecord | null, curr: TraceRecord): CacheDiagnosis {
  const reportedCacheHitRate = computeReportedHitRate(curr);
  const totalPromptTokens =
    curr.usage.inputTokens +
    curr.usage.cacheReadTokens +
    curr.usage.cacheWriteTokens;

  if (!prev) {
    const missingBreakpoint =
      curr.provider === 'anthropic' &&
      !curr.hasCacheControl &&
      curr.usage.cacheReadTokens === 0 &&
      curr.usage.cacheWriteTokens === 0 &&
      totalPromptTokens >= 1024;
    if (missingBreakpoint) {
      return {
        traceId: curr.id,
        previousTraceId: null,
        status: 'miss',
        reportedCacheHitRate,
        prefixMatchRatio: 1,
        prefixMatchChars: 0,
        totalComparableChars: 0,
        rootCause: 'MISSING_CACHE_BREAKPOINT',
        summary: `No cache_control breakpoint on a ${totalPromptTokens}-token Anthropic prompt`,
        advice: adviceForCause('MISSING_CACHE_BREAKPOINT'),
        estimatedWastedUsd: estimateWastedUsd(curr, curr.systemPrompt.length),
        estimatedSavedUsd: curr.usage.cacheSavedUsd,
        divergence: null,
      };
    }

    return {
      traceId: curr.id,
      previousTraceId: null,
      status: 'first',
      reportedCacheHitRate,
      prefixMatchRatio: 1,
      prefixMatchChars: 0,
      totalComparableChars: 0,
      rootCause: 'FIRST_TURN',
      summary: 'Baseline turn (no previous turn to compare prefix against)',
      advice: adviceForCause('FIRST_TURN'),
      estimatedWastedUsd: 0,
      estimatedSavedUsd: curr.usage.cacheSavedUsd,
      divergence: null,
    };
  }

  const prevSections = canonicalizePrefix(prev);
  const currSections = canonicalizePrefix(curr);

  // Compare tools -> system -> shared message prefix (excluding newly appended messages in curr)
  const sharedMessageCount = Math.min(prev.messages.length, curr.messages.length);
  const prevMsgPrefix = prev.messages
    .slice(0, sharedMessageCount)
    .map((m) => `[${m.role}] ${m.content}`)
    .join('\n---\n');
  const currMsgPrefix = curr.messages
    .slice(0, sharedMessageCount)
    .map((m) => `[${m.role}] ${m.content}`)
    .join('\n---\n');

  const comparablePrev = [prevSections.toolsText, prevSections.systemText, prevMsgPrefix].join('\n\n');
  const comparableCurr = [currSections.toolsText, currSections.systemText, currMsgPrefix].join('\n\n');
  const totalComparableChars = Math.max(1, Math.max(comparablePrev.length, comparableCurr.length));
  const rawMatchIdx = findFirstCharDiff(comparablePrev, comparableCurr);
  const prefixMatchChars = rawMatchIdx === -1 ? totalComparableChars : rawMatchIdx;
  const prefixMatchRatio = Math.min(1, Math.max(0, prefixMatchChars / totalComparableChars));

  let rootCause: CacheRootCause = 'CACHE_HIT';
  let divergence: CacheDivergence | null = null;
  let summary = '';

  if (prev.model !== curr.model) {
    rootCause = 'MODEL_CHANGED';
    divergence = {
      section: 'model',
      line: 1,
      charOffset: 0,
      beforeSnippet: prev.model,
      afterSnippet: curr.model,
    };
    summary = `Model changed from ${prev.model} to ${curr.model}`;
  } else if (prevSections.toolsText !== currSections.toolsText) {
    divergence = detectSectionDivergence('tools', prevSections.toolsText, currSections.toolsText);
    const prevNames = prev.tools.map((t) => t.name);
    const currNames = curr.tools.map((t) => t.name);
    const orderChanged = prevNames.join('\0') !== currNames.join('\0');
    const sameSet =
      prevNames.length === currNames.length &&
      [...prevNames].sort().join('\0') === [...currNames].sort().join('\0');
    if (sameSet && orderChanged) {
      rootCause = 'TOOL_ORDER_DRIFT';
      summary = `Tool array order changed (${prevNames.slice(0, 3).join(', ')} → ${currNames.slice(0, 3).join(', ')})`;
    } else if (divergence && TIMESTAMP_REGEX.test(`${divergence.beforeSnippet} ${divergence.afterSnippet}`)) {
      rootCause = 'VOLATILE_TIMESTAMP';
      summary = `Volatile timestamp changed inside tool schema (line ${divergence.line})`;
    } else if (divergence && VOLATILE_ID_REGEX.test(`${divergence.beforeSnippet} ${divergence.afterSnippet}`)) {
      rootCause = 'NON_DETERMINISTIC_ID';
      summary = `Non-deterministic ID changed inside tool schema (line ${divergence.line})`;
    } else {
      rootCause = 'TOOL_SCHEMA_MUTATION';
      summary = `Tool definitions changed at line ${divergence?.line ?? 1}`;
    }
  } else if (prevSections.systemText !== currSections.systemText) {
    divergence = detectSectionDivergence('system', prevSections.systemText, currSections.systemText);
    const windowText = `${divergence?.beforeSnippet ?? ''}\n${divergence?.afterSnippet ?? ''}`;
    if (TIMESTAMP_REGEX.test(windowText)) {
      rootCause = 'VOLATILE_TIMESTAMP';
      summary = `Volatile timestamp broke system prompt cache at line ${divergence?.line ?? 1}`;
    } else if (VOLATILE_ID_REGEX.test(windowText)) {
      rootCause = 'NON_DETERMINISTIC_ID';
      summary = `Random ID/nonce broke system prompt cache at line ${divergence?.line ?? 1}`;
    } else {
      rootCause = 'SYSTEM_PROMPT_EDIT';
      summary = `System prompt edited at line ${divergence?.line ?? 1}`;
    }
  } else if (prevMsgPrefix !== currMsgPrefix) {
    divergence = detectSectionDivergence('messages', prevMsgPrefix, currMsgPrefix);
    const windowText = `${divergence?.beforeSnippet ?? ''}\n${divergence?.afterSnippet ?? ''}`;
    if (TIMESTAMP_REGEX.test(windowText)) {
      rootCause = 'VOLATILE_TIMESTAMP';
      summary = `Volatile timestamp modified earlier message history at line ${divergence?.line ?? 1}`;
    } else if (VOLATILE_ID_REGEX.test(windowText)) {
      rootCause = 'NON_DETERMINISTIC_ID';
      summary = `Random ID modified earlier message history at line ${divergence?.line ?? 1}`;
    } else {
      rootCause = 'HISTORY_REWRITE';
      summary = `Earlier conversation history was rewritten at line ${divergence?.line ?? 1}`;
    }
  } else if (
    curr.provider === 'anthropic' &&
    !curr.hasCacheControl &&
    curr.usage.cacheReadTokens === 0 &&
    curr.usage.cacheWriteTokens === 0 &&
    totalPromptTokens >= 1024
  ) {
    rootCause = 'MISSING_CACHE_BREAKPOINT';
    summary = `Prefix is stable, but no cache_control breakpoint was set (${totalPromptTokens} tokens)`;
  } else {
    rootCause = 'CACHE_HIT';
    const pct = Math.round((reportedCacheHitRate || prefixMatchRatio) * 100);
    summary = `Stable prefix (${pct}% cached)`;
  }

  let status: CacheDiagnosis['status'] = 'hit';
  let estimatedWastedUsdValue = 0;

  if (rootCause === 'CACHE_HIT') {
    if (reportedCacheHitRate > 0 && reportedCacheHitRate < 0.5 && totalPromptTokens >= 512) {
      status = 'partial';
    } else {
      status = 'hit';
    }
  } else if (rootCause === 'MISSING_CACHE_BREAKPOINT') {
    status = 'miss';
    estimatedWastedUsdValue = estimateWastedUsd(curr, comparableCurr.length);
  } else {
    status = prefixMatchRatio >= 0.8 ? 'partial' : 'miss';
    estimatedWastedUsdValue = estimateWastedUsd(curr, totalComparableChars - prefixMatchChars);
  }

  return {
    traceId: curr.id,
    previousTraceId: prev.id,
    status,
    reportedCacheHitRate: roundRatio(reportedCacheHitRate),
    prefixMatchRatio: roundRatio(prefixMatchRatio),
    prefixMatchChars,
    totalComparableChars,
    rootCause,
    summary,
    advice: adviceForCause(rootCause),
    estimatedWastedUsd: estimatedWastedUsdValue,
    estimatedSavedUsd: curr.usage.cacheSavedUsd,
    divergence,
  };
}

function roundRatio(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function analyzeSessionCache(traces: TraceRecord[]): {
  diagnoses: Record<string, CacheDiagnosis>;
  summary: SessionCacheSummary;
} {
  const ordered = [...traces].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const diagnoses: Record<string, CacheDiagnosis> = {};
  const lastByKey = new Map<string, TraceRecord>();

  let comparableTurns = 0;
  let cacheHitTurns = 0;
  let cacheBustTurns = 0;
  let partialTurns = 0;
  let hitRateSum = 0;
  let totalWastedUsd = 0;
  let totalSavedUsd = 0;
  let totalCostUsd = 0;
  let totalTokens = 0;
  const causeCounts = new Map<CacheRootCause, number>();

  for (const trace of ordered) {
    totalCostUsd += trace.usage.costUsd;
    totalTokens += trace.usage.totalTokens;
    totalSavedUsd += trace.usage.cacheSavedUsd;

    // Skip synthetic error responses (429/500/529) from poisoning the prefix chain
    if (trace.status >= 400 && trace.status < 600) {
      continue;
    }

    const key = `${trace.sessionId}:${trace.provider}`;
    const prev = lastByKey.get(key) ?? null;
    const diag = diagnosePair(prev, trace);
    diagnoses[trace.id] = diag;
    lastByKey.set(key, trace);

    if (diag.rootCause !== 'FIRST_TURN') {
      comparableTurns += 1;
      hitRateSum += diag.reportedCacheHitRate > 0 ? diag.reportedCacheHitRate : diag.prefixMatchRatio;
      totalWastedUsd += diag.estimatedWastedUsd;
      if (diag.status === 'hit') cacheHitTurns += 1;
      else if (diag.status === 'partial') partialTurns += 1;
      else cacheBustTurns += 1;

      if (diag.rootCause !== 'CACHE_HIT') {
        causeCounts.set(diag.rootCause, (causeCounts.get(diag.rootCause) ?? 0) + 1);
      }
    }
  }

  const topCauses = Array.from(causeCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([cause, count]) => ({ cause, count }));

  return {
    diagnoses,
    summary: {
      totalTurns: ordered.length,
      comparableTurns,
      cacheHitTurns,
      cacheBustTurns,
      partialTurns,
      avgCacheHitRate: comparableTurns > 0 ? roundRatio(hitRateSum / comparableTurns) : 0,
      totalWastedUsd: roundUsd(totalWastedUsd),
      totalSavedUsd: roundUsd(totalSavedUsd),
      totalCostUsd: roundUsd(totalCostUsd),
      totalTokens,
      topCauses,
    },
  };
}
