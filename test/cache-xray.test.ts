import { describe, expect, it } from 'vitest';
import { analyzeSessionCache, diagnosePair } from '../src/core/cache-xray.js';
import { createDemoTraces } from '../src/core/demo-fixtures.js';
import { buildUsageMetrics } from '../src/core/protocols.js';
import type { TraceRecord } from '../src/types.js';

function makeTrace(overrides: Partial<TraceRecord>): TraceRecord {
  const model = overrides.model ?? 'claude-sonnet-4-20250514';
  return {
    id: overrides.id ?? 't1',
    sessionId: overrides.sessionId ?? 's1',
    timestamp: overrides.timestamp ?? '2026-12-21T00:00:00Z',
    provider: overrides.provider ?? 'anthropic',
    method: 'POST',
    path: '/v1/messages',
    upstreamUrl: 'https://api.anthropic.com/v1/messages',
    model,
    stream: true,
    status: 200,
    ttftMs: 250,
    durationMs: 900,
    tokensPerSec: 80,
    systemPrompt: 'Static system instructions for coding agent.',
    messages: [{ role: 'user', content: 'Hello' }],
    tools: [
      { name: 'alpha', description: 'Alpha tool', schema: { type: 'object' } },
      { name: 'beta', description: 'Beta tool', schema: { type: 'object' } },
    ],
    hasCacheControl: true,
    assistantText: 'Hi',
    thinkingText: '',
    toolCalls: [],
    finishReason: 'end_turn',
    usage:
      overrides.usage ??
      buildUsageMetrics(model, {
        inputTokens: 200,
        outputTokens: 50,
        cacheReadTokens: 4000,
      }),
    tokenBreakdown: {
      system: 500,
      tools: 3500,
      history: 0,
      lastUser: 200,
      output: 50,
      thinking: 0,
      cachedRead: 4000,
      cachedWrite: 0,
    },
    chunks: [],
    chaosApplied: [],
    requestHeaders: {},
    responseHeaders: {},
    rawRequest: {},
    rawResponse: {},
    error: null,
    ...overrides,
  };
}

describe('cache-xray', () => {
  it('recognizes healthy cache hits with appended turns', () => {
    const t1 = makeTrace({ id: 't1' });
    const t2 = makeTrace({
      id: 't2',
      messages: [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi' },
        { role: 'user', content: 'Follow up' },
      ],
    });
    const diag = diagnosePair(t1, t2);
    expect(diag.rootCause).toBe('CACHE_HIT');
    expect(diag.status).toBe('hit');
    expect(diag.prefixMatchRatio).toBe(1);
    expect(diag.estimatedWastedUsd).toBe(0);
  });

  it('detects VOLATILE_TIMESTAMP in system prompt', () => {
    const t1 = makeTrace({
      id: 't1',
      systemPrompt: 'Agent rules.\nNow: 2026-12-21T10:00:00Z\nAlways be concise.',
    });
    const t2 = makeTrace({
      id: 't2',
      systemPrompt: 'Agent rules.\nNow: 2026-12-21T10:01:23Z\nAlways be concise.',
      usage: buildUsageMetrics('claude-sonnet-4-20250514', { inputTokens: 8000, outputTokens: 50 }),
    });
    const diag = diagnosePair(t1, t2);
    expect(diag.rootCause).toBe('VOLATILE_TIMESTAMP');
    expect(diag.divergence?.section).toBe('system');
    expect(diag.divergence?.line).toBe(2);
    expect(diag.estimatedWastedUsd).toBeGreaterThan(0);
  });

  it('detects TOOL_ORDER_DRIFT when tool set is identical but order swapped', () => {
    const t1 = makeTrace({ id: 't1' });
    const t2 = makeTrace({
      id: 't2',
      tools: [
        { name: 'beta', description: 'Beta tool', schema: { type: 'object' } },
        { name: 'alpha', description: 'Alpha tool', schema: { type: 'object' } },
      ],
      usage: buildUsageMetrics('claude-sonnet-4-20250514', { inputTokens: 6000, outputTokens: 40 }),
    });
    const diag = diagnosePair(t1, t2);
    expect(diag.rootCause).toBe('TOOL_ORDER_DRIFT');
    expect(diag.divergence?.section).toBe('tools');
  });

  it('detects TOOL_SCHEMA_MUTATION, HISTORY_REWRITE, SYSTEM_PROMPT_EDIT, and MISSING_CACHE_BREAKPOINT', () => {
    const base = makeTrace({ id: 'base' });
    const mutatedSchema = makeTrace({
      id: 'm1',
      tools: [
        { name: 'alpha', description: 'Alpha tool v2', schema: { type: 'object' } },
        { name: 'beta', description: 'Beta tool', schema: { type: 'object' } },
      ],
    });
    expect(diagnosePair(base, mutatedSchema).rootCause).toBe('TOOL_SCHEMA_MUTATION');

    const editedSys = makeTrace({ id: 'm2', systemPrompt: 'Completely different static prompt.' });
    expect(diagnosePair(base, editedSys).rootCause).toBe('SYSTEM_PROMPT_EDIT');

    const rewrittenHistory = makeTrace({
      id: 'm3',
      messages: [{ role: 'user', content: 'Rewritten turn 1' }],
    });
    expect(diagnosePair(base, rewrittenHistory).rootCause).toBe('HISTORY_REWRITE');

    const noBreakpoint = makeTrace({
      id: 'm4',
      hasCacheControl: false,
      usage: buildUsageMetrics('claude-sonnet-4-20250514', { inputTokens: 2048, outputTokens: 50 }),
    });
    expect(diagnosePair(null, noBreakpoint).rootCause).toBe('MISSING_CACHE_BREAKPOINT');
  });

  it('produces rich diagnoses across built-in demo traces', () => {
    const { diagnoses, summary } = analyzeSessionCache(createDemoTraces());
    expect(diagnoses.demo_tr_02.rootCause).toBe('CACHE_HIT');
    expect(diagnoses.demo_tr_03.rootCause).toBe('VOLATILE_TIMESTAMP');
    expect(diagnoses.demo_tr_04.rootCause).toBe('TOOL_ORDER_DRIFT');
    expect(summary.cacheBustTurns).toBe(2);
    expect(summary.totalWastedUsd).toBeGreaterThan(0);
  });
});
