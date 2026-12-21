// Zero-server, zero-dependency browser playground engine for Oscillo.
// Runs identically in browsers (GitHub Pages static hosting) and Node/Vitest.

const BASE_TOOLS = [
  {
    name: 'github_search',
    description: 'Search repositories, issues, and pull requests across GitHub.',
    schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number', default: 10 } }, required: ['query'] },
  },
  {
    name: 'postgres_query',
    description: 'Execute a read-only SQL query against the analytics database.',
    schema: { type: 'object', properties: { sql: { type: 'string' }, timeoutMs: { type: 'number' } }, required: ['sql'] },
  },
  {
    name: 'read_file',
    description: 'Read UTF-8 text contents from a local workspace file.',
    schema: { type: 'object', properties: { path: { type: 'string' }, startLine: { type: 'number' }, endLine: { type: 'number' } }, required: ['path'] },
  },
  {
    name: 'run_tests',
    description: 'Run unit tests via Vitest and return structured pass/fail summary.',
    schema: { type: 'object', properties: { filter: { type: 'string' } } },
  },
  {
    name: 'search_docs',
    description: 'Query internal engineering design docs and RFCs.',
    schema: { type: 'object', properties: { keyword: { type: 'string' }, topK: { type: 'number' } }, required: ['keyword'] },
  },
  {
    name: 'git_diff',
    description: 'Return unified diff for staged or working-tree changes.',
    schema: { type: 'object', properties: { ref: { type: 'string' } } },
  },
];

const SWAPPED_TOOLS = [BASE_TOOLS[1], BASE_TOOLS[0], ...BASE_TOOLS.slice(2)];

const BASE_SYSTEM = [
  'You are Oscillo Agent, a senior TypeScript systems engineer.',
  'Always preserve deterministic formatting and cite exact file paths and line numbers.',
  'Follow repository conventions: strict TypeScript, zero runtime dependencies, loopback-only local servers.',
  'When analyzing prompt cache invalidations, inspect tools -> system -> history in exact order.',
  'Never leak API keys, bearer tokens, or cookies in logs, traces, or exported cassettes.',
  'Prefer minimal, surgical patches backed by focused unit and integration tests.',
].join('\n');

const TS_SYSTEM = [
  'You are Oscillo Agent, a senior TypeScript systems engineer.',
  'Current server time: 2026-12-21T12:48:19Z',
  'Always preserve deterministic formatting and cite exact file paths and line numbers.',
  'Follow repository conventions: strict TypeScript, zero runtime dependencies, loopback-only local servers.',
  'When analyzing prompt cache invalidations, inspect tools -> system -> history in exact order.',
  'Never leak API keys, bearer tokens, or cookies in logs, traces, or exported cassettes.',
  'Prefer minimal, surgical patches backed by focused unit and integration tests.',
].join('\n');

const TIMESTAMP_REGEX =
  /\b(?:\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?|1[6-9]\d{8,11})\b/i;

const VOLATILE_ID_REGEX =
  /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:req|trace|nonce|session|span|corr)[_-][a-zA-Z0-9]{6,})\b/i;

function roundUsd(v) {
  return Math.round(v * 1_000_000) / 1_000_000;
}

function stableJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 4));
}

function calcCost(model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens) {
  const m = String(model || '').toLowerCase();
  const isGpt = m.includes('gpt-4.1');
  const pIn = isGpt ? 2.0 : 3.0;
  const pOut = isGpt ? 8.0 : 15.0;
  const pRead = isGpt ? 0.5 : 0.3;
  const pWrite = isGpt ? 2.0 : 3.75;
  const inputUsd = roundUsd((inputTokens * pIn) / 1_000_000);
  const outputUsd = roundUsd((outputTokens * pOut) / 1_000_000);
  const cacheReadUsd = roundUsd((cacheReadTokens * pRead) / 1_000_000);
  const cacheWriteUsd = roundUsd((cacheWriteTokens * pWrite) / 1_000_000);
  const cacheSavedUsd = roundUsd(Math.max(0, (cacheReadTokens * (pIn - pRead)) / 1_000_000));
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    cacheReadTokens,
    cacheWriteTokens,
    estimatedInput: false,
    estimatedOutput: false,
    costUsd: roundUsd(inputUsd + outputUsd + cacheReadUsd + cacheWriteUsd),
    inputUsd,
    outputUsd,
    cacheReadUsd,
    cacheWriteUsd,
    cacheSavedUsd,
  };
}

function findFirstDiff(a, b) {
  const min = Math.min(a.length, b.length);
  for (let i = 0; i < min; i += 1) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) return i;
  }
  return a.length === b.length ? -1 : min;
}

function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < Math.min(offset, text.length); i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function snippetAt(text, offset) {
  const ls = text.lastIndexOf('\n', Math.max(0, offset - 1));
  const le = text.indexOf('\n', offset);
  const start = ls === -1 ? 0 : ls + 1;
  const end = le === -1 ? text.length : le;
  return text.slice(start, Math.min(end, start + 200));
}

function canonicalize(tr) {
  const toolsText = (tr.tools || []).map((t) => `tool:${t.name} | ${t.description || ''} | ${stableJson(t.schema)}`).join('\n');
  const systemText = tr.systemPrompt || '';
  return { toolsText, systemText };
}

function adviceFor(cause) {
  switch (cause) {
    case 'CACHE_HIT': return 'Prefix stayed byte-stable. Keep static tools and system prompts at the top.';
    case 'FIRST_TURN': return 'Baseline turn recorded. Send a second turn to measure cache hit rate.';
    case 'VOLATILE_TIMESTAMP': return 'Move dynamic timestamps/dates out of system prompts into the final user message.';
    case 'NON_DETERMINISTIC_ID': return 'Remove random UUIDs or nonces from the cached prefix; pass them via headers or the latest user turn.';
    case 'TOOL_ORDER_DRIFT': return 'Sort your tools array deterministically by tool name before every API call (or enable Auto-Stabilizer).';
    case 'TOOL_SCHEMA_MUTATION': return 'Avoid mutating tool descriptions or schemas mid-session.';
    case 'MISSING_CACHE_BREAKPOINT': return 'Add cache_control: { type: "ephemeral" } on the last static system block or tool definition.';
    case 'SYSTEM_PROMPT_EDIT': return 'Keep the core system prompt immutable across turns; append dynamic context at the end of messages.';
    case 'HISTORY_REWRITE': return 'Use append-only conversation history to preserve prefix caches.';
    case 'MODEL_CHANGED': return 'Prompt caches are scoped per model. Switching models resets the cache prefix.';
    default: return 'Inspect the diff between Turn A and Turn B to stabilize the request prefix.';
  }
}

function diagnosePair(prev, curr) {
  const totalPrompt = (curr.usage?.inputTokens || 0) + (curr.usage?.cacheReadTokens || 0) + (curr.usage?.cacheWriteTokens || 0);
  const reportedCacheHitRate = totalPrompt > 0 ? Math.min(1, (curr.usage?.cacheReadTokens || 0) / totalPrompt) : 0;

  if (!prev) {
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
      advice: adviceFor('FIRST_TURN'),
      estimatedWastedUsd: 0,
      estimatedSavedUsd: curr.usage?.cacheSavedUsd || 0,
      divergence: null,
    };
  }

  const p = canonicalize(prev);
  const c = canonicalize(curr);
  const sharedCount = Math.min((prev.messages || []).length, (curr.messages || []).length);
  const prevMsg = (prev.messages || []).slice(0, sharedCount).map((m) => `[${m.role}] ${m.content}`).join('\n---\n');
  const currMsg = (curr.messages || []).slice(0, sharedCount).map((m) => `[${m.role}] ${m.content}`).join('\n---\n');
  const cmpA = [p.toolsText, p.systemText, prevMsg].join('\n\n');
  const cmpB = [c.toolsText, c.systemText, currMsg].join('\n\n');
  const totalComparableChars = Math.max(1, Math.max(cmpA.length, cmpB.length));
  const rawIdx = findFirstDiff(cmpA, cmpB);
  const prefixMatchChars = rawIdx === -1 ? totalComparableChars : rawIdx;
  const prefixMatchRatio = Math.round(Math.min(1, Math.max(0, prefixMatchChars / totalComparableChars)) * 10000) / 10000;

  let rootCause = 'CACHE_HIT';
  let divergence = null;
  let summary = `Stable prefix (${Math.round((reportedCacheHitRate || prefixMatchRatio) * 100)}% cached)`;

  if (prev.model !== curr.model) {
    rootCause = 'MODEL_CHANGED';
    divergence = { section: 'model', line: 1, charOffset: 0, beforeSnippet: prev.model, afterSnippet: curr.model };
    summary = `Model changed from ${prev.model} to ${curr.model}`;
  } else if (p.toolsText !== c.toolsText) {
    const idx = findFirstDiff(p.toolsText, c.toolsText);
    divergence = { section: 'tools', line: lineAt(c.toolsText, idx), charOffset: idx, beforeSnippet: snippetAt(p.toolsText, idx), afterSnippet: snippetAt(c.toolsText, idx) };
    const pn = (prev.tools || []).map((t) => t.name);
    const cn = (curr.tools || []).map((t) => t.name);
    const orderChanged = pn.join('\0') !== cn.join('\0');
    const sameSet = pn.length === cn.length && [...pn].sort().join('\0') === [...cn].sort().join('\0');
    if (sameSet && orderChanged) {
      rootCause = 'TOOL_ORDER_DRIFT';
      summary = `Tool array order changed (${pn.slice(0, 3).join(', ')} → ${cn.slice(0, 3).join(', ')})`;
    } else {
      rootCause = 'TOOL_SCHEMA_MUTATION';
      summary = `Tool definitions changed at line ${divergence.line}`;
    }
  } else if (p.systemText !== c.systemText) {
    const idx = findFirstDiff(p.systemText, c.systemText);
    divergence = { section: 'system', line: lineAt(c.systemText, idx), charOffset: idx, beforeSnippet: snippetAt(p.systemText, idx), afterSnippet: snippetAt(c.systemText, idx) };
    const win = `${divergence.beforeSnippet}\n${divergence.afterSnippet}`;
    if (TIMESTAMP_REGEX.test(win)) {
      rootCause = 'VOLATILE_TIMESTAMP';
      summary = `Volatile timestamp broke system prompt cache at line ${divergence.line}`;
    } else if (VOLATILE_ID_REGEX.test(win)) {
      rootCause = 'NON_DETERMINISTIC_ID';
      summary = `Random ID/nonce broke system prompt cache at line ${divergence.line}`;
    } else {
      rootCause = 'SYSTEM_PROMPT_EDIT';
      summary = `System prompt edited at line ${divergence.line}`;
    }
  } else if (prevMsg !== currMsg) {
    const idx = findFirstDiff(prevMsg, currMsg);
    divergence = { section: 'messages', line: lineAt(currMsg, idx), charOffset: idx, beforeSnippet: snippetAt(prevMsg, idx), afterSnippet: snippetAt(currMsg, idx) };
    rootCause = 'HISTORY_REWRITE';
    summary = `Earlier conversation history was rewritten at line ${divergence.line}`;
  }

  const isHit = rootCause === 'CACHE_HIT';
  const wastedUsd = isHit ? 0 : roundUsd(((curr.usage?.inputTokens || 0) * 2.7) / 1_000_000);
  return {
    traceId: curr.id,
    previousTraceId: prev.id,
    status: isHit ? 'hit' : prefixMatchRatio >= 0.8 ? 'partial' : 'miss',
    reportedCacheHitRate: Math.round(reportedCacheHitRate * 10000) / 10000,
    prefixMatchRatio,
    prefixMatchChars,
    totalComparableChars,
    rootCause,
    summary,
    advice: adviceFor(rootCause),
    estimatedWastedUsd: wastedUsd,
    estimatedSavedUsd: curr.usage?.cacheSavedUsd || 0,
    divergence,
  };
}

function analyzeSession(traces) {
  const ordered = [...traces].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const diagnoses = {};
  const lastByKey = new Map();
  let comparableTurns = 0;
  let cacheHitTurns = 0;
  let cacheBustTurns = 0;
  let partialTurns = 0;
  let hitSum = 0;
  let totalWastedUsd = 0;
  let totalSavedUsd = 0;
  let totalCostUsd = 0;
  let totalTokens = 0;
  const causeCounts = new Map();

  for (const tr of ordered) {
    totalCostUsd += tr.usage?.costUsd || 0;
    totalTokens += tr.usage?.totalTokens || 0;
    totalSavedUsd += tr.usage?.cacheSavedUsd || 0;
    if (tr.status >= 400 && tr.status < 600) continue;

    const key = `${tr.sessionId}:${tr.provider}`;
    const prev = lastByKey.get(key) || null;
    const d = diagnosePair(prev, tr);
    diagnoses[tr.id] = d;
    lastByKey.set(key, tr);

    if (d.rootCause !== 'FIRST_TURN') {
      comparableTurns += 1;
      hitSum += d.reportedCacheHitRate > 0 ? d.reportedCacheHitRate : d.prefixMatchRatio;
      totalWastedUsd += d.estimatedWastedUsd;
      if (d.status === 'hit') cacheHitTurns += 1;
      else if (d.status === 'partial') partialTurns += 1;
      else cacheBustTurns += 1;
      if (d.rootCause !== 'CACHE_HIT') {
        causeCounts.set(d.rootCause, (causeCounts.get(d.rootCause) || 0) + 1);
      }
    }
  }

  return {
    diagnoses,
    summary: {
      totalTurns: ordered.length,
      comparableTurns,
      cacheHitTurns,
      cacheBustTurns,
      partialTurns,
      avgCacheHitRate: comparableTurns > 0 ? Math.round((hitSum / comparableTurns) * 10000) / 10000 : 0,
      totalWastedUsd: roundUsd(totalWastedUsd),
      totalSavedUsd: roundUsd(totalSavedUsd),
      totalCostUsd: roundUsd(totalCostUsd),
      totalTokens,
      topCauses: Array.from(causeCounts.entries()).sort((a, b) => b[1] - a[1]).map(([cause, count]) => ({ cause, count })),
    },
  };
}

function makeInitialTraces() {
  const base = Date.UTC(2026, 11, 21, 12, 40, 0);
  const ts = (s) => new Date(base + s * 1000).toISOString();
  const t1Text = 'Audited 6 MCP tools and system prompt (14.2k prompt tokens). Turn 2 will confirm whether cache_control hits.';
  const t2Text = 'Prompt cache hit confirmed: 13,840 tokens served from cache read (96% hit rate), TTFT 285ms.';
  const t3Text = 'Warning: dynamic timestamp on line 2 of the system prompt invalidated the entire prefix cache.';
  const t4Text = 'Cache bust detected: github_search and postgres_query swapped positions in tools[]. Sort tools alphabetically.';
  const t5Text = 'Running unit tests via run_tests and checking git_diff before release.';

  const t1Msgs = [{ role: 'user', content: 'Audit our prompt prefix and explain how tool schemas impact token caching.' }];
  const t2Msgs = [...t1Msgs, { role: 'assistant', content: t1Text }, { role: 'user', content: 'Run Turn 2 with the exact same tools and system prompt.' }];
  const t3Msgs = [...t2Msgs, { role: 'assistant', content: t2Text }, { role: 'user', content: 'Why did my input bill jump 8x on this request?' }];
  const t4Msgs = [...t1Msgs, { role: 'assistant', content: t1Text }, { role: 'user', content: 'Did caching recover after removing the timestamp?' }];

  return [
    {
      id: 'demo_tr_01', sessionId: 'demo-agent-session', timestamp: ts(0), provider: 'anthropic', method: 'POST', path: '/v1/messages',
      upstreamUrl: 'https://api.anthropic.com/v1/messages', model: 'claude-sonnet-4-20250514', stream: true, status: 200, ttftMs: 540, durationMs: 1420, tokensPerSec: 88.4,
      systemPrompt: BASE_SYSTEM, messages: t1Msgs, tools: BASE_TOOLS, hasCacheControl: true, assistantText: t1Text, thinkingText: 'Inspect tool schema ordering and cache_control breakpoints.', toolCalls: [], finishReason: 'end_turn',
      usage: calcCost('claude-sonnet-4-20250514', 420, 126, 0, 13840),
      tokenBreakdown: { system: 2450, tools: 11390, history: 0, lastUser: 420, output: 126, thinking: 44, cachedRead: 0, cachedWrite: 13840 },
      chunks: [{ index: 0, elapsedMs: 540, deltaTokens: 18, cumulativeTokens: 18, kind: 'text' }, { index: 1, elapsedMs: 1420, deltaTokens: 108, cumulativeTokens: 126, kind: 'text' }],
      chaosApplied: [], stabilizationsApplied: [], requestHeaders: { 'x-api-key': 'sk-ant-...demo' }, responseHeaders: { 'content-type': 'text/event-stream' },
      rawRequest: { model: 'claude-sonnet-4-20250514', system: BASE_SYSTEM, tools: BASE_TOOLS, messages: t1Msgs },
      rawResponse: { id: 'msg_demo_01', content: [{ type: 'text', text: t1Text }] }, error: null,
    },
    {
      id: 'demo_tr_02', sessionId: 'demo-agent-session', timestamp: ts(18), provider: 'anthropic', method: 'POST', path: '/v1/messages',
      upstreamUrl: 'https://api.anthropic.com/v1/messages', model: 'claude-sonnet-4-20250514', stream: true, status: 200, ttftMs: 285, durationMs: 890, tokensPerSec: 112.1,
      systemPrompt: BASE_SYSTEM, messages: t2Msgs, tools: BASE_TOOLS, hasCacheControl: true, assistantText: t2Text, thinkingText: '', toolCalls: [], finishReason: 'end_turn',
      usage: calcCost('claude-sonnet-4-20250514', 580, 98, 13840, 0),
      tokenBreakdown: { system: 2450, tools: 11390, history: 480, lastUser: 100, output: 98, thinking: 0, cachedRead: 13840, cachedWrite: 0 },
      chunks: [{ index: 0, elapsedMs: 285, deltaTokens: 20, cumulativeTokens: 20, kind: 'text' }, { index: 1, elapsedMs: 890, deltaTokens: 78, cumulativeTokens: 98, kind: 'text' }],
      chaosApplied: [], stabilizationsApplied: [], requestHeaders: { 'x-api-key': 'sk-ant-...demo' }, responseHeaders: { 'content-type': 'text/event-stream' },
      rawRequest: { model: 'claude-sonnet-4-20250514', system: BASE_SYSTEM, tools: BASE_TOOLS, messages: t2Msgs },
      rawResponse: { id: 'msg_demo_02', content: [{ type: 'text', text: t2Text }] }, error: null,
    },
    {
      id: 'demo_tr_03', sessionId: 'demo-agent-session', timestamp: ts(41), provider: 'anthropic', method: 'POST', path: '/v1/messages',
      upstreamUrl: 'https://api.anthropic.com/v1/messages', model: 'claude-sonnet-4-20250514', stream: true, status: 200, ttftMs: 810, durationMs: 1840, tokensPerSec: 79.3,
      systemPrompt: TS_SYSTEM, messages: t3Msgs, tools: BASE_TOOLS, hasCacheControl: true, assistantText: t3Text, thinkingText: '', toolCalls: [], finishReason: 'end_turn',
      usage: calcCost('claude-sonnet-4-20250514', 14560, 146, 0, 0),
      tokenBreakdown: { system: 2462, tools: 11390, history: 640, lastUser: 68, output: 146, thinking: 0, cachedRead: 0, cachedWrite: 0 },
      chunks: [{ index: 0, elapsedMs: 810, deltaTokens: 24, cumulativeTokens: 24, kind: 'text' }, { index: 1, elapsedMs: 1840, deltaTokens: 122, cumulativeTokens: 146, kind: 'text' }],
      chaosApplied: [], stabilizationsApplied: [], requestHeaders: { 'x-api-key': 'sk-ant-...demo' }, responseHeaders: { 'content-type': 'text/event-stream' },
      rawRequest: { model: 'claude-sonnet-4-20250514', system: TS_SYSTEM, tools: BASE_TOOLS, messages: t3Msgs },
      rawResponse: { id: 'msg_demo_03', content: [{ type: 'text', text: t3Text }] }, error: null,
    },
    {
      id: 'demo_tr_04', sessionId: 'demo-agent-session', timestamp: ts(67), provider: 'anthropic', method: 'POST', path: '/v1/messages',
      upstreamUrl: 'https://api.anthropic.com/v1/messages', model: 'claude-sonnet-4-20250514', stream: true, status: 200, ttftMs: 745, durationMs: 1590, tokensPerSec: 84.5,
      systemPrompt: BASE_SYSTEM, messages: t4Msgs, tools: SWAPPED_TOOLS, hasCacheControl: true, assistantText: t4Text, thinkingText: '', toolCalls: [], finishReason: 'end_turn',
      usage: calcCost('claude-sonnet-4-20250514', 14410, 134, 0, 0),
      tokenBreakdown: { system: 2450, tools: 11390, history: 480, lastUser: 90, output: 134, thinking: 0, cachedRead: 0, cachedWrite: 0 },
      chunks: [{ index: 0, elapsedMs: 745, deltaTokens: 22, cumulativeTokens: 22, kind: 'text' }, { index: 1, elapsedMs: 1590, deltaTokens: 112, cumulativeTokens: 134, kind: 'text' }],
      chaosApplied: [], stabilizationsApplied: [], requestHeaders: { 'x-api-key': 'sk-ant-...demo' }, responseHeaders: { 'content-type': 'text/event-stream' },
      rawRequest: { model: 'claude-sonnet-4-20250514', system: BASE_SYSTEM, tools: SWAPPED_TOOLS, messages: t4Msgs },
      rawResponse: { id: 'msg_demo_04', content: [{ type: 'text', text: t4Text }] }, error: null,
    },
    {
      id: 'demo_tr_05', sessionId: 'demo-openai-worker', timestamp: ts(94), provider: 'openai', method: 'POST', path: '/v1/chat/completions',
      upstreamUrl: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4.1', stream: true, status: 200, ttftMs: 360, durationMs: 1120, tokensPerSec: 96.2,
      systemPrompt: 'You are a CI verification agent. Run tests and verify diff safety.',
      messages: [{ role: 'user', content: 'Verify the latest branch before creating a release.' }],
      tools: [BASE_TOOLS[3], BASE_TOOLS[5]], hasCacheControl: false, assistantText: t5Text, thinkingText: 'Run Vitest suite then inspect git diff.',
      toolCalls: [{ id: 'call_demo_01', name: 'run_tests', arguments: '{"filter":"cache-xray"}' }], finishReason: 'tool_calls',
      usage: calcCost('gpt-4.1', 1240, 108, 1024, 0),
      tokenBreakdown: { system: 180, tools: 844, history: 0, lastUser: 216, output: 108, thinking: 42, cachedRead: 1024, cachedWrite: 0 },
      chunks: [{ index: 0, elapsedMs: 360, deltaTokens: 20, cumulativeTokens: 20, kind: 'text' }, { index: 1, elapsedMs: 1120, deltaTokens: 88, cumulativeTokens: 108, kind: 'text' }],
      chaosApplied: [], stabilizationsApplied: [], requestHeaders: { authorization: 'Bearer sk-...demo' }, responseHeaders: { 'content-type': 'text/event-stream' },
      rawRequest: { model: 'gpt-4.1', stream: true, messages: [{ role: 'user', content: 'Verify the latest branch before creating a release.' }] },
      rawResponse: { id: 'chatcmpl_demo_05', choices: [{ message: { role: 'assistant', content: t5Text } }] }, error: null,
    },
    {
      id: 'demo_tr_06', sessionId: 'demo-agent-session', timestamp: ts(118), provider: 'anthropic', method: 'POST', path: '/v1/messages',
      upstreamUrl: 'https://api.anthropic.com/v1/messages', model: 'claude-sonnet-4-20250514', stream: true, status: 429, ttftMs: null, durationMs: 120, tokensPerSec: null,
      systemPrompt: BASE_SYSTEM, messages: t2Msgs, tools: BASE_TOOLS, hasCacheControl: true, assistantText: '', thinkingText: '', toolCalls: [], finishReason: null,
      usage: calcCost('claude-sonnet-4-20250514', 0, 0, 0, 0),
      tokenBreakdown: { system: 2450, tools: 11390, history: 480, lastUser: 100, output: 0, thinking: 0, cachedRead: 0, cachedWrite: 0 },
      chunks: [], chaosApplied: ['chaos:429', 'latency:120ms'], stabilizationsApplied: [],
      requestHeaders: { 'x-api-key': 'sk-ant-...demo' }, responseHeaders: { 'content-type': 'application/json', 'retry-after': '2' },
      rawRequest: { model: 'claude-sonnet-4-20250514', messages: t2Msgs },
      rawResponse: { type: 'error', error: { type: 'rate_limit_error', message: '[Oscillo Chaos] Simulated 429 rate limit exceeded' } },
      error: 'HTTP 429: Simulated 429 rate limit exceeded',
    },
  ];
}

function buildLineDiff(a, b) {
  const al = String(a || '').split(/\r?\n/);
  const bl = String(b || '').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < Math.max(al.length, bl.length); i += 1) {
    if (al[i] === bl[i]) out.push({ type: 'same', text: al[i] || '' });
    else {
      if (al[i] !== undefined) out.push({ type: 'removed', text: al[i] });
      if (bl[i] !== undefined) out.push({ type: 'added', text: bl[i] });
    }
  }
  return out;
}

export function createStaticPlayground() {
  let traces = makeInitialTraces();
  let chaos = {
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
  let stabilizer = {
    enabled: false,
    sortTools: true,
    injectAnthropicCacheControl: true,
    minTokensForBreakpoint: 1024,
  };
  let seq = 100;

  async function request(rawUrl, opts = {}) {
    const parsed = new URL(rawUrl, 'http://oscillo.local');
    const path = parsed.pathname;
    const method = String(opts.method || 'GET').toUpperCase();
    const body = opts.body ? JSON.parse(opts.body) : {};

    if (path === '/_oscillo/api/status' && method === 'GET') {
      const { summary } = analyzeSession(traces);
      return {
        ok: true,
        version: '0.1.0',
        host: 'browser',
        port: 0,
        url: 'https://hjkl123654.github.io/oscillo',
        demoMode: true,
        playgroundMode: true,
        mockMode: false,
        mockEntries: 0,
        chaos: { ...chaos },
        stabilizer: { ...stabilizer },
        summary,
      };
    }

    if (path === '/_oscillo/api/traces' && method === 'GET') {
      return { traces: [...traces], ...analyzeSession(traces) };
    }

    if (path === '/_oscillo/api/traces' && method === 'DELETE') {
      traces = [];
      return { ok: true };
    }

    if (path === '/_oscillo/api/xray' && method === 'GET') {
      return analyzeSession(traces);
    }

    if (path === '/_oscillo/api/xray/compare' && method === 'GET') {
      const a = traces.find((t) => t.id === parsed.searchParams.get('a')) || null;
      const b = traces.find((t) => t.id === parsed.searchParams.get('b'));
      if (!b) throw new Error('404: Trace b not found');
      return { diagnosis: diagnosePair(a, b) };
    }

    if (path === '/_oscillo/api/chaos' && method === 'GET') {
      return { chaos: { ...chaos } };
    }

    if (path === '/_oscillo/api/chaos' && method === 'POST') {
      chaos = { ...chaos, ...body };
      return { chaos: { ...chaos } };
    }

    if (path === '/_oscillo/api/stabilizer' && method === 'GET') {
      return { stabilizer: { ...stabilizer } };
    }

    if (path === '/_oscillo/api/stabilizer' && method === 'POST') {
      stabilizer = { ...stabilizer, ...body };
      return { stabilizer: { ...stabilizer } };
    }

    if (path === '/_oscillo/api/demo/simulate' && method === 'POST') {
      seq += 1;
      const scenario = body.scenario || 'cache-hit';
      const now = new Date().toISOString();
      const id = `pg_tr_${seq}`;

      // Honor Chaos short-circuit rules
      if (chaos.enabled) {
        const roll = Math.random();
        const status =
          chaos.rateLimit429Rate > 0 && roll < chaos.rateLimit429Rate
            ? 429
            : chaos.overloaded529Rate > 0 && roll < chaos.rateLimit429Rate + chaos.overloaded529Rate
              ? 529
              : chaos.serverError500Rate > 0 && roll < chaos.rateLimit429Rate + chaos.overloaded529Rate + chaos.serverError500Rate
                ? 500
                : 200;
        if (status >= 400) {
          const tr = {
            id, sessionId: 'demo-agent-session', timestamp: now, provider: 'anthropic', method: 'POST', path: '/v1/messages',
            upstreamUrl: 'playground://sim', model: 'claude-sonnet-4-20250514', stream: true, status, ttftMs: null,
            durationMs: Math.max(40, Number(chaos.latencyMs || 80)), tokensPerSec: null,
            systemPrompt: BASE_SYSTEM, messages: [{ role: 'user', content: `Simulated ${scenario}` }], tools: BASE_TOOLS,
            hasCacheControl: true, assistantText: '', thinkingText: '', toolCalls: [], finishReason: null,
            usage: calcCost('claude-sonnet-4-20250514', 0, 0, 0, 0),
            tokenBreakdown: { system: 2450, tools: 11390, history: 0, lastUser: 40, output: 0, thinking: 0, cachedRead: 0, cachedWrite: 0 },
            chunks: [], chaosApplied: [`chaos:${status}`], stabilizationsApplied: [],
            requestHeaders: { 'x-api-key': 'sk-ant-...demo' }, responseHeaders: { 'content-type': 'application/json' },
            rawRequest: { model: 'claude-sonnet-4-20250514', scenario },
            rawResponse: { error: { type: `http_${status}`, message: `[Oscillo Chaos] Simulated HTTP ${status}` } },
            error: `HTTP ${status}: Simulated HTTP ${status}`,
          };
          traces.push(tr);
          return { ok: true, scenario, status, trace: tr };
        }
      }

      const prevAgent = [...traces]
        .reverse()
        .find((tr) => tr.sessionId === 'demo-agent-session' && tr.status < 400);

      const prevTools = prevAgent?.tools?.length >= 2 ? prevAgent.tools : BASE_TOOLS;
      const prevSystem = prevAgent?.systemPrompt || BASE_SYSTEM;
      const prevMessages = prevAgent?.messages?.length
        ? prevAgent.messages
        : [{ role: 'user', content: 'Audit our prompt prefix and explain how tool schemas impact token caching.' }];

      let tools = prevTools;
      let stabilizationsApplied = [];
      let systemPrompt = prevSystem;

      if (scenario === 'timestamp-bust') {
        const lines = BASE_SYSTEM.split('\n');
        systemPrompt = [lines[0], `Current server time: ${now}`, ...lines.slice(1)].join('\n');
      } else if (scenario === 'tool-order-bust') {
        tools = [prevTools[1], prevTools[0], ...prevTools.slice(2)];
        if (stabilizer.enabled && stabilizer.sortTools) {
          tools = [...tools].sort((a, b) => a.name.localeCompare(b.name));
          stabilizationsApplied = ['sort_tools'];
        }
      }

      const isOpenai = scenario === 'openai-tool';
      const toolsChanged = tools.map((t) => t.name).join('\0') !== prevTools.map((t) => t.name).join('\0');
      const busted = !isOpenai && (scenario === 'timestamp-bust' || (scenario === 'tool-order-bust' && toolsChanged));
      const reply = isOpenai
        ? '[Playground] OpenAI-compatible stream simulated cleanly.'
        : stabilizationsApplied.length && !toolsChanged
          ? '[Playground] Auto-Stabilizer sorted tools alphabetically — cache hit preserved!'
          : busted
            ? `[Playground] Cache invalidated (${scenario}). Open Cache X-Ray tab for exact diff.`
            : '[Playground] Prompt prefix matched cleanly (13,840 cached tokens).';

      const nextMessages = isOpenai
        ? [{ role: 'user', content: `Simulated scenario: ${scenario}` }]
        : [
            ...prevMessages,
            ...(prevAgent?.assistantText ? [{ role: 'assistant', content: prevAgent.assistantText }] : []),
            { role: 'user', content: `Simulated scenario: ${scenario}` },
          ];

      const tr = {
        id,
        sessionId: isOpenai ? 'demo-openai-worker' : 'demo-agent-session',
        timestamp: now,
        provider: isOpenai ? 'openai' : 'anthropic',
        method: 'POST',
        path: isOpenai ? '/v1/chat/completions' : '/v1/messages',
        upstreamUrl: 'playground://sim',
        model: isOpenai ? 'gpt-4.1' : 'claude-sonnet-4-20250514',
        stream: true,
        status: 200,
        ttftMs: busted ? 780 : 290,
        durationMs: (busted ? 1520 : 880) + Number(chaos.latencyMs || 0),
        tokensPerSec: busted ? 82.5 : 108.4,
        systemPrompt: isOpenai ? 'You are Oscillo simulated CI agent.' : systemPrompt,
        messages: nextMessages,
        tools: isOpenai ? [BASE_TOOLS[3]] : tools,
        hasCacheControl: !isOpenai,
        assistantText: reply,
        thinkingText: '',
        toolCalls: [],
        finishReason: 'end_turn',
        usage: calcCost(isOpenai ? 'gpt-4.1' : 'claude-sonnet-4-20250514', busted ? 14320 : 540, estimateTokens(reply), isOpenai ? 1024 : busted ? 0 : 13840, 0),
        tokenBreakdown: { system: 2450, tools: 11390, history: 480, lastUser: 60, output: estimateTokens(reply), thinking: 0, cachedRead: busted ? 0 : 13840, cachedWrite: 0 },
        chunks: [{ index: 0, elapsedMs: busted ? 780 : 290, deltaTokens: 16, cumulativeTokens: 16, kind: 'text' }],
        chaosApplied: chaos.enabled && chaos.latencyMs ? [`latency:${chaos.latencyMs}ms`] : [],
        stabilizationsApplied,
        requestHeaders: { 'x-api-key': 'sk-ant-...demo' },
        responseHeaders: { 'content-type': 'text/event-stream' },
        rawRequest: { model: isOpenai ? 'gpt-4.1' : 'claude-sonnet-4-20250514', scenario, system: systemPrompt, tools, messages: nextMessages },
        rawResponse: { streamed: true, text: reply },
        error: null,
      };
      traces.push(tr);
      return { ok: true, scenario, status: 200, trace: tr };
    }

    if (path.startsWith('/_oscillo/api/replay/') && method === 'POST') {
      const id = decodeURIComponent(path.slice('/_oscillo/api/replay/'.length));
      const orig = traces.find((t) => t.id === id);
      if (!orig) throw new Error('404: Trace not found');
      seq += 1;
      const newModel = body.model || orig.model;
      const newSys = body.systemPrompt !== undefined ? body.systemPrompt : orig.systemPrompt;
      const newText = `[Replay · ${newModel}] Re-evaluated prompt (${newSys.length} system chars). Cache prefix stability verified.`;
      const replayedTrace = {
        ...orig,
        id: `replay_${seq}`,
        timestamp: new Date().toISOString(),
        model: newModel,
        systemPrompt: newSys,
        assistantText: newText,
        durationMs: Math.max(120, orig.durationMs - 140),
        isReplay: true,
        replayOf: orig.id,
      };
      traces.push(replayedTrace);
      return {
        originalTraceId: orig.id,
        replayedTrace,
        textDiff: buildLineDiff(orig.assistantText, newText),
        latencyDeltaMs: replayedTrace.durationMs - orig.durationMs,
        tokenDelta: replayedTrace.usage.totalTokens - orig.usage.totalTokens,
        costDeltaUsd: roundUsd(replayedTrace.usage.costUsd - orig.usage.costUsd),
      };
    }

    if (path === '/_oscillo/api/cassette/export' && method === 'POST') {
      return {
        version: 1,
        createdAt: new Date().toISOString(),
        generator: 'oscillo-playground@0.1.0',
        metadata: { name: 'oscillo-playground', traceCount: traces.length },
        entries: traces.map((t) => ({
          id: t.id,
          fingerprint: `pg_${t.id}`,
          provider: t.provider,
          method: t.method,
          path: t.path,
          model: t.model,
          stream: t.stream,
          status: t.status,
          lastUserText: t.messages?.[t.messages.length - 1]?.content || '',
          responseHeaders: t.responseHeaders,
          rawRequest: t.rawRequest,
          rawResponse: t.rawResponse,
          durationMs: t.durationMs,
          ttftMs: t.ttftMs,
          usage: t.usage,
          timestamp: t.timestamp,
        })),
      };
    }

    throw new Error(`404: Unsupported playground endpoint ${path}`);
  }

  return { request };
}
