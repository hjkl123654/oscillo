import type {
  NormalizedMessage,
  NormalizedTool,
  NormalizedToolCall,
  Provider,
  StreamChunkPoint,
  TokenBreakdown,
  UsageMetrics,
} from '../types.js';
import { estimateCost } from './pricing.js';
import { estimateJsonTokens, estimateTokens } from './tokenizer.js';

export interface RouteResolution {
  provider: Provider;
  upstreamBase: string;
  upstreamUrl: string;
  forwardPath: string;
}

export const DEFAULT_UPSTREAMS: Record<Provider, string> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  gemini: 'https://generativelanguage.googleapis.com',
  ollama: 'http://127.0.0.1:11434',
  custom: 'https://api.openai.com',
};

export function detectRoute(
  reqUrl: string,
  headers: Record<string, string | string[] | undefined>,
  defaultUpstream?: string,
  selfBaseUrl?: string,
): RouteResolution {
  const parsed = new URL(reqUrl, 'http://localhost');
  const pathname = parsed.pathname;
  const search = parsed.search;

  const prefixMap: Array<{ prefix: string; provider: Provider }> = [
    { prefix: '/anthropic/', provider: 'anthropic' },
    { prefix: '/openai/', provider: 'openai' },
    { prefix: '/gemini/', provider: 'gemini' },
    { prefix: '/ollama/', provider: 'ollama' },
  ];

  for (const { prefix, provider } of prefixMap) {
    if (pathname.startsWith(prefix)) {
      const stripped = pathname.slice(prefix.length - 1);
      const base = trimSlash(
        provider === 'ollama' && defaultUpstream?.includes('11434')
          ? defaultUpstream
          : DEFAULT_UPSTREAMS[provider],
      );
      const forwardPath = `${stripped}${search}`;
      return {
        provider,
        upstreamBase: base,
        upstreamUrl: `${base}${forwardPath}`,
        forwardPath,
      };
    }
  }

  if (pathname.startsWith('/demo-upstream/') && selfBaseUrl) {
    const stripped = pathname.slice('/demo-upstream'.length);
    const provider = inferProviderFromPathAndHeaders(stripped, headers);
    const base = `${trimSlash(selfBaseUrl)}/_oscillo/sim`;
    const forwardPath = `${stripped}${search}`;
    return {
      provider,
      upstreamBase: base,
      upstreamUrl: `${base}${forwardPath}`,
      forwardPath,
    };
  }

  const provider = inferProviderFromPathAndHeaders(pathname, headers);
  const base = trimSlash(defaultUpstream || DEFAULT_UPSTREAMS[provider]);
  const forwardPath = `${pathname}${search}`;
  return {
    provider,
    upstreamBase: base,
    upstreamUrl: `${base}${forwardPath}`,
    forwardPath,
  };
}

function inferProviderFromPathAndHeaders(
  pathname: string,
  headers: Record<string, string | string[] | undefined>,
): Provider {
  const lowerPath = pathname.toLowerCase();
  if (lowerPath.startsWith('/v1/messages') || headers['anthropic-version'] || headers['x-api-key']) {
    if (!lowerPath.startsWith('/v1/chat/completions') && !lowerPath.startsWith('/v1/responses')) {
      return 'anthropic';
    }
  }
  if (lowerPath.startsWith('/v1beta/') || lowerPath.includes(':generatecontent') || lowerPath.includes(':streamgeneratecontent')) {
    return 'gemini';
  }
  if (lowerPath.startsWith('/api/chat') || lowerPath.startsWith('/api/generate')) {
    return 'ollama';
  }
  if (
    lowerPath.startsWith('/v1/chat/completions') ||
    lowerPath.startsWith('/v1/responses') ||
    lowerPath.startsWith('/v1/embeddings') ||
    lowerPath.startsWith('/v1/models')
  ) {
    return 'openai';
  }
  return 'custom';
}

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

export interface ParsedRequest {
  model: string;
  stream: boolean;
  systemPrompt: string;
  messages: NormalizedMessage[];
  tools: NormalizedTool[];
  hasCacheControl: boolean;
  tokenBreakdown: TokenBreakdown;
  rawJson: unknown;
}

function extractTextContent(content: unknown): { text: string; hasCacheControl: boolean } {
  if (typeof content === 'string') {
    return { text: content, hasCacheControl: false };
  }
  if (Array.isArray(content)) {
    let hasCacheControl = false;
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block);
      } else if (block && typeof block === 'object') {
        const b = block as Record<string, unknown>;
        if (b.cache_control) hasCacheControl = true;
        if (typeof b.text === 'string') {
          parts.push(b.text);
        } else if (b.type === 'tool_use') {
          parts.push(`[tool_use:${String(b.name ?? '')}] ${safeStringify(b.input)}`);
        } else if (b.type === 'tool_result') {
          const inner = extractTextContent(b.content);
          if (inner.hasCacheControl) hasCacheControl = true;
          parts.push(`[tool_result:${String(b.tool_use_id ?? '')}] ${inner.text}`);
        } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
          parts.push(`[thinking] ${b.thinking}`);
        } else if (b.type === 'image' || b.type === 'image_url') {
          parts.push('[image]');
        } else {
          parts.push(safeStringify(b));
        }
      }
    }
    return { text: parts.join('\n'), hasCacheControl };
  }
  if (content && typeof content === 'object') {
    return { text: safeStringify(content), hasCacheControl: false };
  }
  return { text: '', hasCacheControl: false };
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function parseRequestBody(provider: Provider, rawBody: string, path = ''): ParsedRequest {
  let rawJson: unknown = null;
  try {
    rawJson = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    rawJson = rawBody || null;
  }

  const obj = (rawJson && typeof rawJson === 'object' ? rawJson : {}) as Record<string, unknown>;
  let model = typeof obj.model === 'string' ? obj.model : '';
  let stream = Boolean(obj.stream);
  let systemPrompt = '';
  let hasCacheControl = false;
  const messages: NormalizedMessage[] = [];
  const tools: NormalizedTool[] = [];

  if (provider === 'gemini') {
    if (!model) {
      const m = /\/models\/([^/:?]+)/.exec(path);
      if (m) model = m[1];
    }
    if (path.toLowerCase().includes(':streamgeneratecontent')) {
      stream = true;
    }
    const sysInst = obj.systemInstruction ?? obj.system_instruction;
    if (sysInst && typeof sysInst === 'object') {
      const parts = (sysInst as { parts?: unknown[] }).parts;
      if (Array.isArray(parts)) {
        systemPrompt = parts
          .map((p) => (p && typeof p === 'object' && typeof (p as { text?: string }).text === 'string' ? (p as { text: string }).text : ''))
          .filter(Boolean)
          .join('\n');
      }
    }
    if (Array.isArray(obj.contents)) {
      for (const item of obj.contents) {
        if (!item || typeof item !== 'object') continue;
        const c = item as { role?: string; parts?: Array<Record<string, unknown>> };
        const textParts = Array.isArray(c.parts)
          ? c.parts.map((p) => (typeof p.text === 'string' ? p.text : safeStringify(p)))
          : [];
        messages.push({ role: c.role || 'user', content: textParts.join('\n') });
      }
    }
    if (Array.isArray(obj.tools)) {
      for (const tGroup of obj.tools) {
        if (!tGroup || typeof tGroup !== 'object') continue;
        const decls = (tGroup as { functionDeclarations?: Array<Record<string, unknown>> }).functionDeclarations;
        if (Array.isArray(decls)) {
          for (const d of decls) {
            tools.push({
              name: String(d.name ?? 'unnamed'),
              description: typeof d.description === 'string' ? d.description : undefined,
              schema: d.parameters ?? {},
              raw: d,
            });
          }
        }
      }
    }
  } else if (provider === 'anthropic') {
    if (obj.system !== undefined) {
      const extracted = extractTextContent(obj.system);
      systemPrompt = extracted.text;
      if (extracted.hasCacheControl) hasCacheControl = true;
    }
    if (Array.isArray(obj.messages)) {
      for (const msg of obj.messages) {
        if (!msg || typeof msg !== 'object') continue;
        const m = msg as Record<string, unknown>;
        const extracted = extractTextContent(m.content);
        if (extracted.hasCacheControl) hasCacheControl = true;
        messages.push({
          role: String(m.role ?? 'user'),
          content: extracted.text,
          hasCacheControl: extracted.hasCacheControl,
        });
      }
    }
    if (Array.isArray(obj.tools)) {
      for (const tool of obj.tools) {
        if (!tool || typeof tool !== 'object') continue;
        const t = tool as Record<string, unknown>;
        const cc = Boolean(t.cache_control);
        if (cc) hasCacheControl = true;
        tools.push({
          name: String(t.name ?? 'unnamed'),
          description: typeof t.description === 'string' ? t.description : undefined,
          schema: t.input_schema ?? t.parameters ?? {},
          raw: t,
          hasCacheControl: cc,
        });
      }
    }
  } else {
    // OpenAI Chat Completions, OpenAI Responses API, Ollama, or custom
    if (typeof obj.instructions === 'string') {
      systemPrompt = obj.instructions;
    }
    if (typeof obj.prompt === 'string' && !Array.isArray(obj.messages)) {
      if (typeof obj.system === 'string') systemPrompt = obj.system;
      messages.push({ role: 'user', content: obj.prompt });
    }
    if (typeof obj.system === 'string' && !systemPrompt) {
      systemPrompt = obj.system;
    }
    if (Array.isArray(obj.messages)) {
      const sysParts: string[] = systemPrompt ? [systemPrompt] : [];
      for (const msg of obj.messages) {
        if (!msg || typeof msg !== 'object') continue;
        const m = msg as Record<string, unknown>;
        const role = String(m.role ?? 'user');
        const extracted = extractTextContent(m.content);
        if (extracted.hasCacheControl) hasCacheControl = true;
        if (role === 'system' || role === 'developer') {
          sysParts.push(extracted.text);
        } else {
          let content = extracted.text;
          if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
            const callSummary = m.tool_calls
              .map((tc) => {
                const fn = (tc as { function?: { name?: string; arguments?: string } })?.function;
                return `[tool_call:${fn?.name ?? ''}] ${fn?.arguments ?? ''}`;
              })
              .join('\n');
            content = content ? `${content}\n${callSummary}` : callSummary;
          }
          messages.push({
            role,
            content,
            toolCallId: typeof m.tool_call_id === 'string' ? m.tool_call_id : undefined,
            name: typeof m.name === 'string' ? m.name : undefined,
            hasCacheControl: extracted.hasCacheControl,
          });
        }
      }
      systemPrompt = sysParts.join('\n\n');
    } else if (obj.input !== undefined) {
      // OpenAI Responses API
      if (typeof obj.input === 'string') {
        messages.push({ role: 'user', content: obj.input });
      } else if (Array.isArray(obj.input)) {
        for (const item of obj.input) {
          if (typeof item === 'string') {
            messages.push({ role: 'user', content: item });
          } else if (item && typeof item === 'object') {
            const it = item as Record<string, unknown>;
            const extracted = extractTextContent(it.content ?? it.output ?? it);
            messages.push({ role: String(it.role ?? it.type ?? 'user'), content: extracted.text });
          }
        }
      }
    }
    if (Array.isArray(obj.tools)) {
      for (const tool of obj.tools) {
        if (!tool || typeof tool !== 'object') continue;
        const t = tool as Record<string, unknown>;
        const fn = t.function && typeof t.function === 'object' ? (t.function as Record<string, unknown>) : t;
        tools.push({
          name: String(fn.name ?? t.type ?? 'unnamed'),
          description: typeof fn.description === 'string' ? fn.description : undefined,
          schema: fn.parameters ?? fn.input_schema ?? {},
          raw: t,
        });
      }
    }
  }

  const systemTokens = estimateTokens(systemPrompt);
  const toolsTokens = estimateJsonTokens(tools.length ? tools.map((t) => ({ name: t.name, description: t.description, schema: t.schema })) : null);
  let lastUser = 0;
  let history = 0;
  if (messages.length > 0) {
    const last = messages[messages.length - 1];
    lastUser = estimateTokens(last.content);
    for (let i = 0; i < messages.length - 1; i += 1) {
      history += estimateTokens(messages[i].content);
    }
  }

  return {
    model: model || 'unknown',
    stream,
    systemPrompt,
    messages,
    tools,
    hasCacheControl,
    tokenBreakdown: {
      system: systemTokens,
      tools: toolsTokens,
      history,
      lastUser,
      output: 0,
      thinking: 0,
      cachedRead: 0,
      cachedWrite: 0,
    },
    rawJson,
  };
}

export interface ParsedResponse {
  assistantText: string;
  thinkingText: string;
  toolCalls: NormalizedToolCall[];
  finishReason: string | null;
  model?: string;
  usage: UsageMetrics;
  rawJson: unknown;
}

export function buildUsageMetrics(
  model: string,
  raw: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
    estimatedInput?: boolean;
    estimatedOutput?: boolean;
  },
): UsageMetrics {
  const inputTokens = Math.max(0, Math.round(raw.inputTokens ?? 0));
  const outputTokens = Math.max(0, Math.round(raw.outputTokens ?? 0));
  const cacheReadTokens = Math.max(0, Math.round(raw.cacheReadTokens ?? 0));
  const cacheWriteTokens = Math.max(0, Math.round(raw.cacheWriteTokens ?? 0));
  const cost = estimateCost(model, {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  });

  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens: raw.reasoningTokens,
    estimatedInput: Boolean(raw.estimatedInput),
    estimatedOutput: Boolean(raw.estimatedOutput),
    costUsd: cost.totalUsd,
    inputUsd: cost.inputUsd,
    outputUsd: cost.outputUsd,
    cacheReadUsd: cost.cacheReadUsd,
    cacheWriteUsd: cost.cacheWriteUsd,
    cacheSavedUsd: cost.cacheSavedUsd,
  };
}

export function parseNonStreamResponse(
  provider: Provider,
  rawBody: string,
  requestModel: string,
  estimatedInputTokens: number,
): ParsedResponse {
  let rawJson: unknown = null;
  try {
    rawJson = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    rawJson = rawBody || null;
  }

  const obj = (rawJson && typeof rawJson === 'object' ? rawJson : {}) as Record<string, unknown>;
  let assistantText = '';
  let thinkingText = '';
  const toolCalls: NormalizedToolCall[] = [];
  let finishReason: string | null = null;
  let model = typeof obj.model === 'string' ? obj.model : requestModel;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens: number | undefined;

  if (provider === 'anthropic') {
    if (Array.isArray(obj.content)) {
      for (const block of obj.content) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'text' && typeof b.text === 'string') {
          assistantText += b.text;
        } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
          thinkingText += b.thinking;
        } else if (b.type === 'tool_use') {
          toolCalls.push({
            id: typeof b.id === 'string' ? b.id : undefined,
            name: String(b.name ?? ''),
            arguments: safeStringify(b.input ?? {}),
          });
        }
      }
    }
    finishReason = typeof obj.stop_reason === 'string' ? obj.stop_reason : null;
    const u = obj.usage as Record<string, unknown> | undefined;
    if (u) {
      inputTokens = num(u.input_tokens);
      outputTokens = num(u.output_tokens);
      cacheReadTokens = num(u.cache_read_input_tokens) ?? 0;
      cacheWriteTokens = num(u.cache_creation_input_tokens) ?? 0;
    }
  } else if (provider === 'gemini') {
    const candidates = Array.isArray(obj.candidates) ? obj.candidates : [];
    const first = (candidates[0] && typeof candidates[0] === 'object' ? candidates[0] : {}) as Record<string, unknown>;
    finishReason = typeof first.finishReason === 'string' ? first.finishReason : null;
    const content = first.content as { parts?: Array<Record<string, unknown>> } | undefined;
    if (Array.isArray(content?.parts)) {
      for (const p of content.parts) {
        if (p.thought && typeof p.text === 'string') {
          thinkingText += p.text;
        } else if (typeof p.text === 'string') {
          assistantText += p.text;
        } else if (p.functionCall && typeof p.functionCall === 'object') {
          const fc = p.functionCall as Record<string, unknown>;
          toolCalls.push({
            name: String(fc.name ?? ''),
            arguments: safeStringify(fc.args ?? {}),
          });
        }
      }
    }
    const u = obj.usageMetadata as Record<string, unknown> | undefined;
    if (u) {
      const prompt = num(u.promptTokenCount) ?? 0;
      cacheReadTokens = num(u.cachedContentTokenCount) ?? 0;
      inputTokens = Math.max(0, prompt - cacheReadTokens);
      outputTokens = num(u.candidatesTokenCount);
      reasoningTokens = num(u.thoughtsTokenCount);
    }
  } else if (provider === 'ollama') {
    const msg = obj.message as Record<string, unknown> | undefined;
    if (msg && typeof msg.content === 'string') {
      assistantText = msg.content;
    } else if (typeof obj.response === 'string') {
      assistantText = obj.response;
    }
    if (msg && typeof msg.thinking === 'string') thinkingText = msg.thinking;
    finishReason = typeof obj.done_reason === 'string' ? obj.done_reason : obj.done ? 'stop' : null;
    inputTokens = num(obj.prompt_eval_count);
    outputTokens = num(obj.eval_count);
  } else {
    // OpenAI Chat Completions & Responses API
    if (Array.isArray(obj.choices)) {
      const first = (obj.choices[0] && typeof obj.choices[0] === 'object' ? obj.choices[0] : {}) as Record<string, unknown>;
      finishReason = typeof first.finish_reason === 'string' ? first.finish_reason : null;
      const msg = first.message as Record<string, unknown> | undefined;
      if (msg) {
        if (typeof msg.content === 'string') assistantText = msg.content;
        if (typeof msg.reasoning_content === 'string') thinkingText = msg.reasoning_content;
        if (Array.isArray(msg.tool_calls)) {
          for (const tc of msg.tool_calls) {
            if (!tc || typeof tc !== 'object') continue;
            const t = tc as Record<string, unknown>;
            const fn = (t.function && typeof t.function === 'object' ? t.function : {}) as Record<string, unknown>;
            toolCalls.push({
              id: typeof t.id === 'string' ? t.id : undefined,
              name: String(fn.name ?? ''),
              arguments: typeof fn.arguments === 'string' ? fn.arguments : safeStringify(fn.arguments ?? {}),
            });
          }
        }
      }
    } else if (Array.isArray(obj.output)) {
      // OpenAI Responses API
      for (const outItem of obj.output) {
        if (!outItem || typeof outItem !== 'object') continue;
        const item = outItem as Record<string, unknown>;
        if (item.type === 'message' && Array.isArray(item.content)) {
          for (const part of item.content) {
            if (part && typeof part === 'object' && typeof (part as { text?: string }).text === 'string') {
              assistantText += (part as { text: string }).text;
            }
          }
        } else if (item.type === 'function_call') {
          toolCalls.push({
            id: typeof item.call_id === 'string' ? item.call_id : typeof item.id === 'string' ? item.id : undefined,
            name: String(item.name ?? ''),
            arguments: typeof item.arguments === 'string' ? item.arguments : safeStringify(item.arguments ?? {}),
          });
        }
      }
      finishReason = typeof obj.status === 'string' ? obj.status : null;
    }

    const u = obj.usage as Record<string, unknown> | undefined;
    if (u) {
      const promptTokens = num(u.prompt_tokens) ?? num(u.input_tokens);
      const promptDetails = (u.prompt_tokens_details ?? u.input_tokens_details) as Record<string, unknown> | undefined;
      cacheReadTokens = num(promptDetails?.cached_tokens) ?? 0;
      if (promptTokens !== undefined) {
        inputTokens = Math.max(0, promptTokens - cacheReadTokens);
      }
      outputTokens = num(u.completion_tokens) ?? num(u.output_tokens);
      const compDetails = (u.completion_tokens_details ?? u.output_tokens_details) as Record<string, unknown> | undefined;
      reasoningTokens = num(compDetails?.reasoning_tokens);
    }
  }

  const estimatedInput = inputTokens === undefined && cacheReadTokens === 0;
  const estimatedOutput = outputTokens === undefined;

  return {
    assistantText,
    thinkingText,
    toolCalls,
    finishReason,
    model,
    usage: buildUsageMetrics(model, {
      inputTokens: inputTokens ?? estimatedInputTokens,
      outputTokens: outputTokens ?? estimateTokens(assistantText + thinkingText),
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      estimatedInput,
      estimatedOutput,
    }),
    rawJson,
  };
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export interface SseAssembler {
  push(chunkText: string, elapsedMs: number): StreamChunkPoint[];
  finalize(): {
    assistantText: string;
    thinkingText: string;
    toolCalls: NormalizedToolCall[];
    finishReason: string | null;
    model: string;
    usage: UsageMetrics;
    chunks: StreamChunkPoint[];
    rawSseEvents: string[];
    ttftMs: number | null;
  };
}

export function createSseAssembler(
  provider: Provider,
  requestModel: string,
  estimatedInputTokens: number,
): SseAssembler {
  let lineBuffer = '';
  let assistantText = '';
  let thinkingText = '';
  let finishReason: string | null = null;
  let model = requestModel;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens: number | undefined;
  let cumulativeTokens = 0;
  let ttftMs: number | null = null;

  const toolCallMap = new Map<number, NormalizedToolCall>();
  const chunks: StreamChunkPoint[] = [];
  const rawSseEvents: string[] = [];

  function recordPoint(elapsedMs: number, textDelta: string, kind: StreamChunkPoint['kind'], raw?: string): StreamChunkPoint {
    const deltaTokens = textDelta ? estimateTokens(textDelta) : 0;
    cumulativeTokens += deltaTokens;
    if (ttftMs === null && (kind === 'text' || kind === 'thinking' || kind === 'tool') && deltaTokens > 0) {
      ttftMs = elapsedMs;
    }
    const pt: StreamChunkPoint = {
      index: chunks.length,
      elapsedMs,
      deltaTokens,
      cumulativeTokens,
      kind,
      raw,
    };
    chunks.push(pt);
    return pt;
  }

  function handleJsonEvent(ev: Record<string, unknown>, elapsedMs: number, rawLine: string, emitted: StreamChunkPoint[]): void {
    if (typeof ev.model === 'string' && ev.model) model = ev.model;

    if (provider === 'anthropic') {
      const type = ev.type;
      if (type === 'message_start') {
        const msg = ev.message as Record<string, unknown> | undefined;
        if (msg && typeof msg.model === 'string') model = msg.model;
        const u = msg?.usage as Record<string, unknown> | undefined;
        if (u) {
          inputTokens = num(u.input_tokens) ?? inputTokens;
          cacheReadTokens = num(u.cache_read_input_tokens) ?? cacheReadTokens;
          cacheWriteTokens = num(u.cache_creation_input_tokens) ?? cacheWriteTokens;
        }
      } else if (type === 'content_block_start') {
        const idx = num(ev.index) ?? toolCallMap.size;
        const cb = ev.content_block as Record<string, unknown> | undefined;
        if (cb?.type === 'tool_use') {
          toolCallMap.set(idx, {
            id: typeof cb.id === 'string' ? cb.id : undefined,
            name: String(cb.name ?? ''),
            arguments: '',
          });
          emitted.push(recordPoint(elapsedMs, String(cb.name ?? ''), 'tool', rawLine));
        }
      } else if (type === 'content_block_delta') {
        const idx = num(ev.index) ?? 0;
        const delta = ev.delta as Record<string, unknown> | undefined;
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          assistantText += delta.text;
          emitted.push(recordPoint(elapsedMs, delta.text, 'text', rawLine));
        } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          thinkingText += delta.thinking;
          emitted.push(recordPoint(elapsedMs, delta.thinking, 'thinking', rawLine));
        } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          const existing = toolCallMap.get(idx) ?? { name: '', arguments: '' };
          existing.arguments += delta.partial_json;
          toolCallMap.set(idx, existing);
          emitted.push(recordPoint(elapsedMs, delta.partial_json, 'tool', rawLine));
        }
      } else if (type === 'message_delta') {
        const delta = ev.delta as Record<string, unknown> | undefined;
        if (typeof delta?.stop_reason === 'string') finishReason = delta.stop_reason;
        const u = ev.usage as Record<string, unknown> | undefined;
        if (u) {
          outputTokens = num(u.output_tokens) ?? outputTokens;
          cacheReadTokens = num(u.cache_read_input_tokens) ?? cacheReadTokens;
          cacheWriteTokens = num(u.cache_creation_input_tokens) ?? cacheWriteTokens;
        }
      }
      return;
    }

    if (provider === 'gemini') {
      const candidates = Array.isArray(ev.candidates) ? ev.candidates : [];
      const first = (candidates[0] && typeof candidates[0] === 'object' ? candidates[0] : {}) as Record<string, unknown>;
      if (typeof first.finishReason === 'string') finishReason = first.finishReason;
      const content = first.content as { parts?: Array<Record<string, unknown>> } | undefined;
      if (Array.isArray(content?.parts)) {
        for (const p of content.parts) {
          if (p.thought && typeof p.text === 'string') {
            thinkingText += p.text;
            emitted.push(recordPoint(elapsedMs, p.text, 'thinking', rawLine));
          } else if (typeof p.text === 'string') {
            assistantText += p.text;
            emitted.push(recordPoint(elapsedMs, p.text, 'text', rawLine));
          } else if (p.functionCall && typeof p.functionCall === 'object') {
            const fc = p.functionCall as Record<string, unknown>;
            const argsStr = safeStringify(fc.args ?? {});
            toolCallMap.set(toolCallMap.size, {
              name: String(fc.name ?? ''),
              arguments: argsStr,
            });
            emitted.push(recordPoint(elapsedMs, argsStr, 'tool', rawLine));
          }
        }
      }
      const u = ev.usageMetadata as Record<string, unknown> | undefined;
      if (u) {
        const prompt = num(u.promptTokenCount) ?? 0;
        cacheReadTokens = num(u.cachedContentTokenCount) ?? cacheReadTokens;
        inputTokens = Math.max(0, prompt - cacheReadTokens);
        outputTokens = num(u.candidatesTokenCount) ?? outputTokens;
        reasoningTokens = num(u.thoughtsTokenCount) ?? reasoningTokens;
      }
      return;
    }

    if (provider === 'ollama') {
      const msg = ev.message as Record<string, unknown> | undefined;
      if (msg && typeof msg.thinking === 'string' && msg.thinking) {
        thinkingText += msg.thinking;
        emitted.push(recordPoint(elapsedMs, msg.thinking, 'thinking', rawLine));
      }
      if (msg && typeof msg.content === 'string' && msg.content) {
        assistantText += msg.content;
        emitted.push(recordPoint(elapsedMs, msg.content, 'text', rawLine));
      } else if (typeof ev.response === 'string' && ev.response) {
        assistantText += ev.response;
        emitted.push(recordPoint(elapsedMs, ev.response, 'text', rawLine));
      }
      if (ev.done) {
        finishReason = typeof ev.done_reason === 'string' ? ev.done_reason : 'stop';
        inputTokens = num(ev.prompt_eval_count) ?? inputTokens;
        outputTokens = num(ev.eval_count) ?? outputTokens;
      }
      return;
    }

    // OpenAI Responses API events
    if (typeof ev.type === 'string' && ev.type.startsWith('response.')) {
      if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') {
        assistantText += ev.delta;
        emitted.push(recordPoint(elapsedMs, ev.delta, 'text', rawLine));
      } else if (ev.type === 'response.reasoning_summary_text.delta' && typeof ev.delta === 'string') {
        thinkingText += ev.delta;
        emitted.push(recordPoint(elapsedMs, ev.delta, 'thinking', rawLine));
      } else if (ev.type === 'response.function_call_arguments.delta' && typeof ev.delta === 'string') {
        const idx = num(ev.output_index) ?? 0;
        const existing = toolCallMap.get(idx) ?? { name: String(ev.name ?? ''), arguments: '' };
        existing.arguments += ev.delta;
        toolCallMap.set(idx, existing);
        emitted.push(recordPoint(elapsedMs, ev.delta, 'tool', rawLine));
      } else if (ev.type === 'response.completed') {
        const resp = ev.response as Record<string, unknown> | undefined;
        if (typeof resp?.model === 'string') model = resp.model;
        finishReason = typeof resp?.status === 'string' ? resp.status : 'completed';
        const u = resp?.usage as Record<string, unknown> | undefined;
        if (u) {
          const inp = num(u.input_tokens) ?? 0;
          const details = u.input_tokens_details as Record<string, unknown> | undefined;
          cacheReadTokens = num(details?.cached_tokens) ?? 0;
          inputTokens = Math.max(0, inp - cacheReadTokens);
          outputTokens = num(u.output_tokens) ?? outputTokens;
        }
      }
      return;
    }

    // OpenAI Chat Completions SSE
    const choices = Array.isArray(ev.choices) ? ev.choices : [];
    for (const cRaw of choices) {
      if (!cRaw || typeof cRaw !== 'object') continue;
      const c = cRaw as Record<string, unknown>;
      if (typeof c.finish_reason === 'string') finishReason = c.finish_reason;
      const delta = c.delta as Record<string, unknown> | undefined;
      if (!delta) continue;
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        thinkingText += delta.reasoning_content;
        emitted.push(recordPoint(elapsedMs, delta.reasoning_content, 'thinking', rawLine));
      }
      if (typeof delta.content === 'string' && delta.content) {
        assistantText += delta.content;
        emitted.push(recordPoint(elapsedMs, delta.content, 'text', rawLine));
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tcRaw of delta.tool_calls) {
          if (!tcRaw || typeof tcRaw !== 'object') continue;
          const tc = tcRaw as Record<string, unknown>;
          const idx = num(tc.index) ?? 0;
          const existing = toolCallMap.get(idx) ?? { id: undefined, name: '', arguments: '' };
          if (typeof tc.id === 'string') existing.id = tc.id;
          const fn = tc.function as Record<string, unknown> | undefined;
          if (typeof fn?.name === 'string') existing.name += fn.name;
          if (typeof fn?.arguments === 'string') {
            existing.arguments += fn.arguments;
            emitted.push(recordPoint(elapsedMs, fn.arguments, 'tool', rawLine));
          } else if (typeof fn?.name === 'string' && fn.name) {
            emitted.push(recordPoint(elapsedMs, fn.name, 'tool', rawLine));
          }
          toolCallMap.set(idx, existing);
        }
      }
    }

    const u = ev.usage as Record<string, unknown> | undefined;
    if (u) {
      const promptTokens = num(u.prompt_tokens) ?? num(u.input_tokens);
      const promptDetails = (u.prompt_tokens_details ?? u.input_tokens_details) as Record<string, unknown> | undefined;
      cacheReadTokens = num(promptDetails?.cached_tokens) ?? cacheReadTokens;
      if (promptTokens !== undefined) {
        inputTokens = Math.max(0, promptTokens - cacheReadTokens);
      }
      outputTokens = num(u.completion_tokens) ?? num(u.output_tokens) ?? outputTokens;
      const compDetails = (u.completion_tokens_details ?? u.output_tokens_details) as Record<string, unknown> | undefined;
      reasoningTokens = num(compDetails?.reasoning_tokens) ?? reasoningTokens;
    }
  }

  function processLine(line: string, elapsedMs: number, emitted: StreamChunkPoint[]): void {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) return;

    let payload = trimmed;
    if (provider === 'ollama' && !trimmed.startsWith('data:')) {
      rawSseEvents.push(trimmed);
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        handleJsonEvent(parsed, elapsedMs, trimmed, emitted);
      } catch {
        // ignore malformed NDJSON line
      }
      return;
    }

    if (trimmed.startsWith('event:')) {
      return;
    }
    if (!trimmed.startsWith('data:')) {
      return;
    }
    payload = trimmed.slice(5).trim();
    rawSseEvents.push(`data: ${payload}`);
    if (payload === '[DONE]') {
      emitted.push(recordPoint(elapsedMs, '', 'meta', 'data: [DONE]'));
      return;
    }
    try {
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      handleJsonEvent(parsed, elapsedMs, `data: ${payload}`, emitted);
    } catch {
      // ignore non-JSON SSE line
    }
  }

  return {
    push(chunkText: string, elapsedMs: number): StreamChunkPoint[] {
      const emitted: StreamChunkPoint[] = [];
      lineBuffer += chunkText;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line, elapsedMs, emitted);
      }
      return emitted;
    },
    finalize() {
      if (lineBuffer.trim()) {
        processLine(lineBuffer, chunks.length ? chunks[chunks.length - 1].elapsedMs : 0, []);
        lineBuffer = '';
      }
      const toolCalls = Array.from(toolCallMap.entries())
        .sort(([a], [b]) => a - b)
        .map(([, tc]) => tc);
      const estimatedInput = inputTokens === undefined && cacheReadTokens === 0;
      const estimatedOutput = outputTokens === undefined;
      const fallbackOutput = estimateTokens(
        assistantText + thinkingText + toolCalls.map((t) => `${t.name}${t.arguments}`).join(''),
      );

      return {
        assistantText,
        thinkingText,
        toolCalls,
        finishReason,
        model,
        usage: buildUsageMetrics(model, {
          inputTokens: inputTokens ?? estimatedInputTokens,
          outputTokens: outputTokens ?? fallbackOutput,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
          estimatedInput,
          estimatedOutput,
        }),
        chunks,
        rawSseEvents,
        ttftMs,
      };
    },
  };
}
