import crypto from 'node:crypto';
import type { ReplayOverrides, ReplayResult, TraceRecord } from '../types.js';
import { buildUsageMetrics, createSseAssembler, parseNonStreamResponse, parseRequestBody } from './protocols.js';
import { roundUsd } from './pricing.js';
import { redactHeaders } from './redactor.js';
import { estimateTokens } from './tokenizer.js';

export function buildLineDiff(
  original: string,
  modified: string,
): Array<{ type: 'same' | 'removed' | 'added'; text: string }> {
  const aLines = (original || '').split(/\r?\n/);
  const bLines = (modified || '').split(/\r?\n/);
  const maxLen = Math.max(aLines.length, bLines.length);
  const diff: Array<{ type: 'same' | 'removed' | 'added'; text: string }> = [];

  for (let i = 0; i < maxLen; i += 1) {
    const a = aLines[i];
    const b = bLines[i];
    if (a === b) {
      diff.push({ type: 'same', text: a ?? '' });
    } else {
      if (a !== undefined) diff.push({ type: 'removed', text: a });
      if (b !== undefined) diff.push({ type: 'added', text: b });
    }
  }
  return diff;
}

function applyOverrides(trace: TraceRecord, overrides: ReplayOverrides): { body: Record<string, unknown>; model: string; stream: boolean } {
  const base =
    trace.rawRequest && typeof trace.rawRequest === 'object' && !Array.isArray(trace.rawRequest)
      ? structuredClone(trace.rawRequest as Record<string, unknown>)
      : {};

  const model = overrides.model?.trim() || trace.model;
  base.model = model;

  const stream = overrides.stream !== undefined ? overrides.stream : trace.stream;
  base.stream = stream;

  if (overrides.temperature !== undefined && Number.isFinite(overrides.temperature)) {
    base.temperature = overrides.temperature;
  }
  if (overrides.maxTokens !== undefined && Number.isFinite(overrides.maxTokens) && overrides.maxTokens > 0) {
    base.max_tokens = Math.round(overrides.maxTokens);
  }
  if (overrides.systemPrompt !== undefined) {
    if (trace.provider === 'anthropic') {
      base.system = [{ type: 'text', text: overrides.systemPrompt, cache_control: { type: 'ephemeral' } }];
    } else if (trace.provider === 'gemini') {
      base.systemInstruction = { parts: [{ text: overrides.systemPrompt }] };
    } else if (Array.isArray(base.messages)) {
      const msgs = base.messages as Array<{ role?: string; content?: unknown }>;
      const sysIdx = msgs.findIndex((m) => m.role === 'system' || m.role === 'developer');
      if (sysIdx >= 0) {
        msgs[sysIdx] = { ...msgs[sysIdx], content: overrides.systemPrompt };
      } else {
        msgs.unshift({ role: 'system', content: overrides.systemPrompt });
      }
    } else {
      base.system = overrides.systemPrompt;
    }
  }
  return { body: base, model, stream };
}

export interface ReplayOptions {
  proxyBaseUrl: string;
  demoMode?: boolean;
  apiKey?: string;
}

export async function replayTrace(
  trace: TraceRecord,
  overrides: ReplayOverrides,
  options: ReplayOptions,
): Promise<ReplayResult> {
  const { body, model, stream } = applyOverrides(trace, overrides);
  const rawBody = JSON.stringify(body);
  const parsedReq = parseRequestBody(trace.provider, rawBody, trace.path);

  const isLocalSim = options.demoMode || trace.upstreamUrl.includes('/_oscillo/sim');
  const targetUrl = isLocalSim
    ? `${options.proxyBaseUrl.replace(/\/$/, '')}/_oscillo/sim${trace.path}`
    : trace.upstreamUrl;

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'accept-encoding': 'identity',
  };

  if (trace.provider === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    const key = options.apiKey || process.env.ANTHROPIC_API_KEY || '';
    if (key) headers['x-api-key'] = key;
  } else if (trace.provider === 'gemini') {
    const key = options.apiKey || process.env.GEMINI_API_KEY || '';
    if (key) headers['x-goog-api-key'] = key;
  } else if (trace.provider !== 'ollama') {
    const key = options.apiKey || process.env.OPENAI_API_KEY || '';
    if (key) headers.authorization = `Bearer ${key}`;
  }

  const start = Date.now();
  const estInputTokens =
    parsedReq.tokenBreakdown.system +
    parsedReq.tokenBreakdown.tools +
    parsedReq.tokenBreakdown.history +
    parsedReq.tokenBreakdown.lastUser;

  let status = 0;
  let assistantText = '';
  let thinkingText = '';
  let toolCalls: TraceRecord['toolCalls'] = [];
  let finishReason: string | null = null;
  let usage = buildUsageMetrics(model, { inputTokens: estInputTokens, outputTokens: 0, estimatedInput: true, estimatedOutput: true });
  let chunks: TraceRecord['chunks'] = [];
  let rawSseEvents: string[] | undefined;
  let rawResponse: unknown = null;
  let ttftMs: number | null = null;
  let error: string | null = null;
  let responseHeaders: Record<string, string> = {};

  try {
    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: rawBody,
    });
    status = resp.status;
    resp.headers.forEach((v, k) => {
      responseHeaders[k] = v;
    });
    const contentType = resp.headers.get('content-type') || '';

    if (stream && contentType.includes('text/event-stream') && resp.body) {
      const assembler = createSseAssembler(trace.provider, model, estInputTokens);
      const decoder = new TextDecoder();
      const reader = resp.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        assembler.push(text, Date.now() - start);
      }
      const fin = assembler.finalize();
      assistantText = fin.assistantText;
      thinkingText = fin.thinkingText;
      toolCalls = fin.toolCalls;
      finishReason = fin.finishReason;
      usage = fin.usage;
      chunks = fin.chunks;
      rawSseEvents = fin.rawSseEvents;
      ttftMs = fin.ttftMs;
      rawResponse = { streamed: true, text: assistantText };
    } else {
      const text = await resp.text();
      const parsedResp = parseNonStreamResponse(trace.provider, text, model, estInputTokens);
      assistantText = parsedResp.assistantText;
      thinkingText = parsedResp.thinkingText;
      toolCalls = parsedResp.toolCalls;
      finishReason = parsedResp.finishReason;
      usage = parsedResp.usage;
      rawResponse = parsedResp.rawJson;
      if (status >= 400) error = `HTTP ${status}`;
    }
  } catch (err) {
    status = 502;
    error = err instanceof Error ? err.message : String(err);
    rawResponse = { error };
  }

  const durationMs = Math.max(1, Date.now() - start);
  const tokensPerSec =
    usage.outputTokens > 0 ? Math.round((usage.outputTokens / (durationMs / 1000)) * 10) / 10 : null;

  const replayedTrace: TraceRecord = {
    id: `replay_${crypto.randomBytes(4).toString('hex')}`,
    sessionId: trace.sessionId,
    timestamp: new Date().toISOString(),
    provider: trace.provider,
    method: 'POST',
    path: trace.path,
    upstreamUrl: targetUrl,
    model,
    stream,
    status,
    ttftMs,
    durationMs,
    tokensPerSec,
    systemPrompt: parsedReq.systemPrompt,
    messages: parsedReq.messages,
    tools: parsedReq.tools,
    hasCacheControl: parsedReq.hasCacheControl,
    assistantText,
    thinkingText,
    toolCalls,
    finishReason,
    usage,
    tokenBreakdown: {
      ...parsedReq.tokenBreakdown,
      output: usage.outputTokens || estimateTokens(assistantText),
      thinking: estimateTokens(thinkingText),
      cachedRead: usage.cacheReadTokens,
      cachedWrite: usage.cacheWriteTokens,
    },
    chunks,
    chaosApplied: [],
    requestHeaders: redactHeaders(headers),
    responseHeaders: redactHeaders(responseHeaders),
    rawRequest: body,
    rawResponse,
    rawSseEvents,
    error,
    isReplay: true,
    replayOf: trace.id,
  };

  return {
    originalTraceId: trace.id,
    replayedTrace,
    textDiff: buildLineDiff(trace.assistantText, replayedTrace.assistantText),
    latencyDeltaMs: replayedTrace.durationMs - trace.durationMs,
    tokenDelta: replayedTrace.usage.totalTokens - trace.usage.totalTokens,
    costDeltaUsd: roundUsd(replayedTrace.usage.costUsd - trace.usage.costUsd),
  };
}
