import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NormalizedTool, StreamChunkPoint, TraceRecord } from '../types.js';
import { buildUsageMetrics, parseRequestBody } from './protocols.js';
import { estimateTokens } from './tokenizer.js';

const DEMO_TOOLS_A: NormalizedTool[] = [
  {
    name: 'github_search',
    description: 'Search repositories, issues, and pull requests across GitHub.',
    schema: {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'number', default: 10 } },
      required: ['query'],
    },
  },
  {
    name: 'postgres_query',
    description: 'Execute a read-only SQL query against the analytics database.',
    schema: {
      type: 'object',
      properties: { sql: { type: 'string' }, timeoutMs: { type: 'number' } },
      required: ['sql'],
    },
  },
  {
    name: 'read_file',
    description: 'Read UTF-8 text contents from a local workspace file.',
    schema: {
      type: 'object',
      properties: { path: { type: 'string' }, startLine: { type: 'number' }, endLine: { type: 'number' } },
      required: ['path'],
    },
  },
  {
    name: 'run_tests',
    description: 'Run unit tests via Vitest and return structured pass/fail summary.',
    schema: {
      type: 'object',
      properties: { filter: { type: 'string' } },
    },
  },
  {
    name: 'search_docs',
    description: 'Query internal engineering design docs and RFCs.',
    schema: {
      type: 'object',
      properties: { keyword: { type: 'string' }, topK: { type: 'number' } },
      required: ['keyword'],
    },
  },
  {
    name: 'git_diff',
    description: 'Return unified diff for staged or working-tree changes.',
    schema: {
      type: 'object',
      properties: { ref: { type: 'string' } },
    },
  },
];

// Same set of tools, but `github_search` and `postgres_query` swapped order -> triggers TOOL_ORDER_DRIFT
const DEMO_TOOLS_SWAPPED: NormalizedTool[] = [
  DEMO_TOOLS_A[1],
  DEMO_TOOLS_A[0],
  ...DEMO_TOOLS_A.slice(2),
];

const BASE_SYSTEM_PROMPT = [
  'You are Oscillo Agent, a senior TypeScript systems engineer.',
  'Always preserve deterministic formatting and cite exact file paths and line numbers.',
  'Follow repository conventions: strict TypeScript, zero runtime dependencies, loopback-only local servers.',
  'When analyzing prompt cache invalidations, inspect tools -> system -> history in exact order.',
  'Never leak API keys, bearer tokens, or cookies in logs, traces, or exported cassettes.',
  'Prefer minimal, surgical patches backed by focused unit and integration tests.',
].join('\n');

const SYSTEM_PROMPT_WITH_TIMESTAMP = [
  'You are Oscillo Agent, a senior TypeScript systems engineer.',
  'Current server time: 2026-12-21T12:48:19Z',
  'Always preserve deterministic formatting and cite exact file paths and line numbers.',
  'Follow repository conventions: strict TypeScript, zero runtime dependencies, loopback-only local servers.',
  'When analyzing prompt cache invalidations, inspect tools -> system -> history in exact order.',
  'Never leak API keys, bearer tokens, or cookies in logs, traces, or exported cassettes.',
  'Prefer minimal, surgical patches backed by focused unit and integration tests.',
].join('\n');

function buildChunks(text: string, totalMs: number, ttftMs: number, kind: StreamChunkPoint['kind'] = 'text'): StreamChunkPoint[] {
  const step = Math.max(12, Math.floor(text.length / 8));
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += step) {
    parts.push(text.slice(i, i + step));
  }
  const chunks: StreamChunkPoint[] = [];
  let cumulative = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const delta = estimateTokens(parts[i]);
    cumulative += delta;
    const progress = parts.length <= 1 ? 1 : i / (parts.length - 1);
    const elapsedMs = Math.round(ttftMs + progress * Math.max(10, totalMs - ttftMs));
    chunks.push({ index: i, elapsedMs, deltaTokens: delta, cumulativeTokens: cumulative, kind });
  }
  return chunks;
}

export function createDemoTraces(): TraceRecord[] {
  const baseTime = Date.UTC(2026, 11, 21, 12, 40, 0);
  const ts = (offsetSec: number) => new Date(baseTime + offsetSec * 1000).toISOString();

  const t1Text =
    'I traced `src/core/protocols.ts` and `src/core/cache-xray.ts`. Your baseline Anthropic request uses 14.2k prompt tokens across 6 MCP tools and system instructions. Turn 2 will confirm whether `cache_control` hits as expected.';
  const t2Text =
    'Prompt cache hit confirmed: 13,840 tokens served from Anthropic cache read (96% hit rate), cutting input latency to 285ms TTFT and saving $0.0374 on this single turn.';
  const t3Text =
    'Warning: injecting `Current server time: 2026-12-21T12:48:19Z` into line 2 of the system prompt invalidated the entire prefix cache. Move timestamps to the final user turn to recover the 96% hit rate.';
  const t4Text =
    'Cache bust detected in tool definitions: `github_search` and `postgres_query` swapped positions in the `tools` array. Providers hash tool definitions byte-for-byte before the system prompt — sort tools alphabetically before every request.';
  const t5Text =
    'Checking test suite health via `run_tests` and inspecting `git_diff` for any unredacted credentials before opening the PR.';

  const makeReqBody = (model: string, system: string, tools: NormalizedTool[], messages: Array<{ role: string; content: string }>, stream = true) => ({
    model,
    stream,
    max_tokens: 1024,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
    messages,
  });

  const t1Msgs = [
    { role: 'user', content: 'Audit our prompt prefix and explain how tool schemas impact token caching.' },
  ];
  const t2Msgs = [
    ...t1Msgs,
    { role: 'assistant', content: t1Text },
    { role: 'user', content: 'Great — now run Turn 2 with the exact same tools and system prompt.' },
  ];
  const t3Msgs = [
    ...t2Msgs,
    { role: 'assistant', content: t2Text },
    { role: 'user', content: 'Why did my input bill jump 8x on this request?' },
  ];
  const t4Msgs = [
    ...t1Msgs,
    { role: 'assistant', content: t1Text },
    { role: 'user', content: 'I removed the timestamp from the system prompt. Did caching recover?' },
  ];

  const t1: TraceRecord = {
    id: 'demo_tr_01',
    sessionId: 'demo-agent-session',
    timestamp: ts(0),
    provider: 'anthropic',
    method: 'POST',
    path: '/v1/messages',
    upstreamUrl: 'https://api.anthropic.com/v1/messages',
    model: 'claude-sonnet-4-20250514',
    stream: true,
    status: 200,
    ttftMs: 540,
    durationMs: 1420,
    tokensPerSec: 88.4,
    systemPrompt: BASE_SYSTEM_PROMPT,
    messages: t1Msgs,
    tools: DEMO_TOOLS_A,
    hasCacheControl: true,
    assistantText: t1Text,
    thinkingText: 'Baseline turn: inspect tool schema ordering and cache_control breakpoints.',
    toolCalls: [],
    finishReason: 'end_turn',
    usage: buildUsageMetrics('claude-sonnet-4-20250514', {
      inputTokens: 420,
      outputTokens: 126,
      cacheReadTokens: 0,
      cacheWriteTokens: 13840,
    }),
    tokenBreakdown: {
      system: 2450,
      tools: 11390,
      history: 0,
      lastUser: 420,
      output: 126,
      thinking: 44,
      cachedRead: 0,
      cachedWrite: 13840,
    },
    chunks: buildChunks(t1Text, 1420, 540),
    chaosApplied: [],
    requestHeaders: { 'content-type': 'application/json', 'x-api-key': 'sk-ant-...demo', 'anthropic-version': '2023-06-01' },
    responseHeaders: { 'content-type': 'text/event-stream', 'request-id': 'req_demo_01' },
    rawRequest: makeReqBody('claude-sonnet-4-20250514', BASE_SYSTEM_PROMPT, DEMO_TOOLS_A, t1Msgs),
    rawResponse: { id: 'msg_demo_01', type: 'message', role: 'assistant', model: 'claude-sonnet-4-20250514', content: [{ type: 'text', text: t1Text }] },
    error: null,
  };

  const t2: TraceRecord = {
    ...t1,
    id: 'demo_tr_02',
    timestamp: ts(18),
    ttftMs: 285,
    durationMs: 890,
    tokensPerSec: 112.1,
    messages: t2Msgs,
    assistantText: t2Text,
    thinkingText: '',
    usage: buildUsageMetrics('claude-sonnet-4-20250514', {
      inputTokens: 580,
      outputTokens: 98,
      cacheReadTokens: 13840,
      cacheWriteTokens: 0,
    }),
    tokenBreakdown: {
      system: 2450,
      tools: 11390,
      history: 480,
      lastUser: 100,
      output: 98,
      thinking: 0,
      cachedRead: 13840,
      cachedWrite: 0,
    },
    chunks: buildChunks(t2Text, 890, 285),
    responseHeaders: { 'content-type': 'text/event-stream', 'request-id': 'req_demo_02' },
    rawRequest: makeReqBody('claude-sonnet-4-20250514', BASE_SYSTEM_PROMPT, DEMO_TOOLS_A, t2Msgs),
    rawResponse: { id: 'msg_demo_02', type: 'message', role: 'assistant', model: 'claude-sonnet-4-20250514', content: [{ type: 'text', text: t2Text }] },
  };

  const t3: TraceRecord = {
    ...t1,
    id: 'demo_tr_03',
    timestamp: ts(41),
    ttftMs: 810,
    durationMs: 1840,
    tokensPerSec: 79.3,
    systemPrompt: SYSTEM_PROMPT_WITH_TIMESTAMP,
    messages: t3Msgs,
    assistantText: t3Text,
    thinkingText: '',
    usage: buildUsageMetrics('claude-sonnet-4-20250514', {
      inputTokens: 14560,
      outputTokens: 146,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }),
    tokenBreakdown: {
      system: 2462,
      tools: 11390,
      history: 640,
      lastUser: 68,
      output: 146,
      thinking: 0,
      cachedRead: 0,
      cachedWrite: 0,
    },
    chunks: buildChunks(t3Text, 1840, 810),
    responseHeaders: { 'content-type': 'text/event-stream', 'request-id': 'req_demo_03' },
    rawRequest: makeReqBody('claude-sonnet-4-20250514', SYSTEM_PROMPT_WITH_TIMESTAMP, DEMO_TOOLS_A, t3Msgs),
    rawResponse: { id: 'msg_demo_03', type: 'message', role: 'assistant', model: 'claude-sonnet-4-20250514', content: [{ type: 'text', text: t3Text }] },
  };

  const t4: TraceRecord = {
    ...t1,
    id: 'demo_tr_04',
    timestamp: ts(67),
    ttftMs: 745,
    durationMs: 1590,
    tokensPerSec: 84.5,
    systemPrompt: BASE_SYSTEM_PROMPT,
    tools: DEMO_TOOLS_SWAPPED,
    messages: t4Msgs,
    assistantText: t4Text,
    thinkingText: '',
    usage: buildUsageMetrics('claude-sonnet-4-20250514', {
      inputTokens: 14410,
      outputTokens: 134,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }),
    tokenBreakdown: {
      system: 2450,
      tools: 11390,
      history: 480,
      lastUser: 90,
      output: 134,
      thinking: 0,
      cachedRead: 0,
      cachedWrite: 0,
    },
    chunks: buildChunks(t4Text, 1590, 745),
    responseHeaders: { 'content-type': 'text/event-stream', 'request-id': 'req_demo_04' },
    rawRequest: makeReqBody('claude-sonnet-4-20250514', BASE_SYSTEM_PROMPT, DEMO_TOOLS_SWAPPED, t4Msgs),
    rawResponse: { id: 'msg_demo_04', type: 'message', role: 'assistant', model: 'claude-sonnet-4-20250514', content: [{ type: 'text', text: t4Text }] },
  };

  const t5: TraceRecord = {
    id: 'demo_tr_05',
    sessionId: 'demo-openai-worker',
    timestamp: ts(94),
    provider: 'openai',
    method: 'POST',
    path: '/v1/chat/completions',
    upstreamUrl: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4.1',
    stream: true,
    status: 200,
    ttftMs: 360,
    durationMs: 1120,
    tokensPerSec: 96.2,
    systemPrompt: 'You are a CI verification agent. Run tests and verify diff safety.',
    messages: [{ role: 'user', content: 'Verify the latest branch before creating a release.' }],
    tools: [DEMO_TOOLS_A[3], DEMO_TOOLS_A[5]],
    hasCacheControl: false,
    assistantText: t5Text,
    thinkingText: 'First execute Vitest suite, then check git diff for stray secrets.',
    toolCalls: [
      { id: 'call_demo_01', name: 'run_tests', arguments: '{"filter":"cache-xray"}' },
      { id: 'call_demo_02', name: 'git_diff', arguments: '{"ref":"origin/main"}' },
    ],
    finishReason: 'tool_calls',
    usage: buildUsageMetrics('gpt-4.1', {
      inputTokens: 1240,
      outputTokens: 108,
      cacheReadTokens: 1024,
      cacheWriteTokens: 0,
      reasoningTokens: 42,
    }),
    tokenBreakdown: {
      system: 180,
      tools: 844,
      history: 0,
      lastUser: 216,
      output: 108,
      thinking: 42,
      cachedRead: 1024,
      cachedWrite: 0,
    },
    chunks: buildChunks(t5Text, 1120, 360),
    chaosApplied: [],
    requestHeaders: { 'content-type': 'application/json', authorization: 'Bearer sk-...demo' },
    responseHeaders: { 'content-type': 'text/event-stream', 'x-request-id': 'req_oai_demo_05' },
    rawRequest: {
      model: 'gpt-4.1',
      stream: true,
      messages: [
        { role: 'system', content: 'You are a CI verification agent. Run tests and verify diff safety.' },
        { role: 'user', content: 'Verify the latest branch before creating a release.' },
      ],
      tools: [DEMO_TOOLS_A[3], DEMO_TOOLS_A[5]].map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
    },
    rawResponse: {
      id: 'chatcmpl_demo_05',
      model: 'gpt-4.1',
      choices: [{ index: 0, message: { role: 'assistant', content: t5Text }, finish_reason: 'tool_calls' }],
    },
    error: null,
  };

  const t6: TraceRecord = {
    id: 'demo_tr_06',
    sessionId: 'demo-agent-session',
    timestamp: ts(118),
    provider: 'anthropic',
    method: 'POST',
    path: '/v1/messages',
    upstreamUrl: 'https://api.anthropic.com/v1/messages',
    model: 'claude-sonnet-4-20250514',
    stream: true,
    status: 429,
    ttftMs: null,
    durationMs: 120,
    tokensPerSec: null,
    systemPrompt: BASE_SYSTEM_PROMPT,
    messages: t2Msgs,
    tools: DEMO_TOOLS_A,
    hasCacheControl: true,
    assistantText: '',
    thinkingText: '',
    toolCalls: [],
    finishReason: null,
    usage: buildUsageMetrics('claude-sonnet-4-20250514', {
      inputTokens: 0,
      outputTokens: 0,
    }),
    tokenBreakdown: {
      system: 2450,
      tools: 11390,
      history: 480,
      lastUser: 100,
      output: 0,
      thinking: 0,
      cachedRead: 0,
      cachedWrite: 0,
    },
    chunks: [],
    chaosApplied: ['chaos:429', 'latency:120ms'],
    requestHeaders: { 'content-type': 'application/json', 'x-api-key': 'sk-ant-...demo' },
    responseHeaders: { 'content-type': 'application/json', 'retry-after': '2', 'x-oscillo-chaos': 'http-429' },
    rawRequest: makeReqBody('claude-sonnet-4-20250514', BASE_SYSTEM_PROMPT, DEMO_TOOLS_A, t2Msgs),
    rawResponse: {
      type: 'error',
      error: { type: 'rate_limit_error', message: '[Oscillo Chaos] Simulated 429 rate limit exceeded' },
    },
    error: 'HTTP 429: Simulated 429 rate limit exceeded',
  };

  return [t1, t2, t3, t4, t5, t6];
}

export function buildDemoSimulationPayload(
  scenario: 'cache-hit' | 'timestamp-bust' | 'tool-order-bust' | 'openai-tool' = 'cache-hit',
  previousAgentTrace?: TraceRecord,
): { path: string; headers: Record<string, string>; body: unknown } {
  if (scenario === 'openai-tool') {
    return {
      path: '/demo-upstream/v1/chat/completions',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer sk-demo-local-only',
        'x-oscillo-session': 'demo-openai-worker',
      },
      body: {
        model: 'gpt-4.1',
        stream: true,
        messages: [
          { role: 'system', content: 'You are Oscillo simulated CI agent.' },
          { role: 'user', content: 'Check test coverage and report streaming waveform stats.' },
        ],
        tools: [
          { type: 'function', function: { name: 'run_tests', description: DEMO_TOOLS_A[3].description, parameters: DEMO_TOOLS_A[3].schema } },
        ],
      },
    };
  }

  const nowIso = new Date().toISOString();
  const prevTools = previousAgentTrace?.tools?.length && previousAgentTrace.tools.length >= 2
    ? previousAgentTrace.tools
    : DEMO_TOOLS_A;
  const prevSys = previousAgentTrace?.systemPrompt || BASE_SYSTEM_PROMPT;
  const prevMsgs = previousAgentTrace?.messages?.length
    ? previousAgentTrace.messages.map((m) => ({ role: m.role, content: m.content }))
    : [
        { role: 'user', content: 'Audit our prompt prefix and explain how tool schemas impact token caching.' },
        { role: 'assistant', content: 'Baseline prefix cached across 6 MCP tools and system prompt.' },
      ];

  const baseLines = BASE_SYSTEM_PROMPT.split('\n');
  const sys =
    scenario === 'timestamp-bust'
      ? [baseLines[0], `Current server time: ${nowIso}`, ...baseLines.slice(1)].join('\n')
      : prevSys;
  const tools =
    scenario === 'tool-order-bust'
      ? [prevTools[1], prevTools[0], ...prevTools.slice(2)]
      : prevTools;
  const userText =
    scenario === 'timestamp-bust'
      ? 'Re-run turn with an injected timestamp in the system prompt.'
      : scenario === 'tool-order-bust'
        ? 'Re-run turn with swapped tool order.'
        : 'Confirm cache hit with identical tools and system prompt.';

  const messages = [
    ...prevMsgs,
    ...(previousAgentTrace?.assistantText ? [{ role: 'assistant', content: previousAgentTrace.assistantText }] : []),
    { role: 'user', content: userText },
  ];

  return {
    path: '/demo-upstream/v1/messages',
    headers: {
      'content-type': 'application/json',
      'x-api-key': 'sk-ant-demo-local-only',
      'anthropic-version': '2023-06-01',
      'x-oscillo-session': 'demo-agent-session',
    },
    body: {
      model: 'claude-sonnet-4-20250514',
      stream: true,
      max_tokens: 512,
      system: [{ type: 'text', text: sys, cache_control: { type: 'ephemeral' } }],
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
      messages,
    },
  };
}

/**
 * Built-in local deterministic streaming LLM upstream used by `oscillo demo`
 * and `/demo-upstream/*` routes so users can explore live streaming, Cache X-Ray,
 * Chaos Lab, and Replay with zero API keys.
 */
export async function handleSimulatedUpstream(
  req: IncomingMessage,
  res: ServerResponse,
  bodyText: string,
): Promise<void> {
  const url = req.url || '/';
  const isAnthropic = url.includes('/v1/messages');
  const parsed = parseRequestBody(isAnthropic ? 'anthropic' : 'openai', bodyText, url);
  const model = parsed.model || (isAnthropic ? 'claude-sonnet-4-20250514' : 'gpt-4.1');
  const lastUser = parsed.messages[parsed.messages.length - 1]?.content ?? 'hello';
  const hasTimestamp = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(parsed.systemPrompt);
  const firstTool = parsed.tools[0]?.name ?? '';
  const swapped = firstTool === 'postgres_query';

  const reply = isAnthropic
    ? hasTimestamp
      ? `[Sim] Cache invalidated: detected dynamic timestamp in system prompt while answering "${lastUser.slice(0, 60)}". Move it to the final user turn.`
      : swapped
        ? `[Sim] Cache invalidated: tool order drifted (first tool is now postgres_query). Sort tools by name before sending.`
        : `[Sim] Prompt prefix matched cleanly on ${model}. Served 13,840 cached tokens while answering "${lastUser.slice(0, 60)}".`
    : `[Sim] Live OpenAI-compatible stream from ${model}. Processed "${lastUser.slice(0, 60)}" with deterministic latency pulses.`;

  const cacheReadTokens = isAnthropic && !hasTimestamp && !swapped ? 13840 : !isAnthropic ? 1024 : 0;
  const inputTokens = isAnthropic && (hasTimestamp || swapped) ? 14320 : 540;
  const outputTokens = estimateTokens(reply);

  if (!parsed.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (isAnthropic) {
      res.end(
        JSON.stringify({
          id: `msg_sim_${Date.now()}`,
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: reply }],
          stop_reason: 'end_turn',
          usage: { input_tokens: inputTokens, output_tokens: outputTokens, cache_read_input_tokens: cacheReadTokens },
        }),
      );
    } else {
      res.end(
        JSON.stringify({
          id: `chatcmpl_sim_${Date.now()}`,
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: inputTokens + cacheReadTokens,
            completion_tokens: outputTokens,
            prompt_tokens_details: { cached_tokens: cacheReadTokens },
          },
        }),
      );
    }
    return;
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });

  const parts: string[] = [];
  for (let i = 0; i < reply.length; i += 20) {
    parts.push(reply.slice(i, i + 20));
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  if (isAnthropic) {
    res.write(
      `event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: {
          id: `msg_sim_${Date.now()}`,
          model,
          role: 'assistant',
          usage: { input_tokens: inputTokens, cache_read_input_tokens: cacheReadTokens, cache_creation_input_tokens: 0 },
        },
      })}\n\n`,
    );
    res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`);
    for (const part of parts) {
      await sleep(22);
      res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } })}\n\n`);
    }
    res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: outputTokens } })}\n\n`);
    res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
  } else {
    for (const part of parts) {
      await sleep(22);
      res.write(`data: ${JSON.stringify({ id: `chatcmpl_sim_${Date.now()}`, model, choices: [{ index: 0, delta: { content: part }, finish_reason: null }] })}\n\n`);
    }
    res.write(
      `data: ${JSON.stringify({
        id: `chatcmpl_sim_${Date.now()}`,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: inputTokens + cacheReadTokens,
          completion_tokens: outputTokens,
          prompt_tokens_details: { cached_tokens: cacheReadTokens },
        },
      })}\n\n`,
    );
    res.write('data: [DONE]\n\n');
  }
  res.end();
}
