import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CassetteEntry,
  CassetteMatchMode,
  CassetteV1,
  Provider,
  TraceRecord,
} from '../types.js';
import { parseRequestBody } from './protocols.js';
import { redactDeep, redactHeaders } from './redactor.js';

function stableSerialize(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableSerialize(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSerialize(obj[k])}`).join(',')}}`;
}

export function extractLastUserText(messages: Array<{ role: string; content: string }>): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return messages[i].content.trim();
  }
  return messages.length ? messages[messages.length - 1].content.trim() : '';
}

export function computeRequestFingerprint(provider: Provider, rawBody: string | unknown): string {
  const text = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? {});
  const parsed = parseRequestBody(provider, text);
  const canonical = stableSerialize({
    provider,
    model: parsed.model,
    system: parsed.systemPrompt,
    messages: parsed.messages.map((m) => ({ role: m.role, content: m.content })),
    tools: parsed.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      schema: t.schema,
    })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 24);
}

export function exportCassette(
  traces: TraceRecord[],
  metadata?: CassetteV1['metadata'],
): CassetteV1 {
  const ordered = [...traces].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const entries: CassetteEntry[] = ordered.map((trace) => {
    const rawReqStr =
      typeof trace.rawRequest === 'string' ? trace.rawRequest : JSON.stringify(trace.rawRequest ?? {});
    const fingerprint = computeRequestFingerprint(trace.provider, rawReqStr);
    const sseChunks =
      trace.stream && trace.rawSseEvents && trace.rawSseEvents.length > 0
        ? trace.rawSseEvents.map((data, idx) => {
            const pt = trace.chunks[idx];
            const prevPt = idx > 0 ? trace.chunks[idx - 1] : null;
            const delayMs = pt ? Math.max(0, pt.elapsedMs - (prevPt?.elapsedMs ?? 0)) : 0;
            return {
              delayMs: Math.min(delayMs, 2000),
              data: data.endsWith('\n') ? data : `${data}\n\n`,
            };
          })
        : undefined;

    return {
      id: trace.id,
      fingerprint,
      provider: trace.provider,
      method: trace.method,
      path: trace.path,
      model: trace.model,
      stream: trace.stream,
      status: trace.status,
      lastUserText: extractLastUserText(trace.messages),
      responseHeaders: redactHeaders(trace.responseHeaders),
      rawRequest: redactDeep(trace.rawRequest),
      rawResponse: redactDeep(trace.rawResponse),
      sseChunks,
      durationMs: trace.durationMs,
      ttftMs: trace.ttftMs,
      usage: trace.usage,
      timestamp: trace.timestamp,
    };
  });

  return {
    version: 1,
    createdAt: new Date().toISOString(),
    generator: 'oscillo@0.1.0',
    metadata: {
      ...metadata,
      traceCount: entries.length,
    },
    entries,
  };
}

export async function saveCassette(filePath: string, cassette: CassetteV1): Promise<void> {
  await fs.mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(cassette, null, 2)}\n`, 'utf8');
}

export async function loadCassette(filePath: string): Promise<CassetteV1> {
  const raw = await fs.readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw) as CassetteV1;
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error(`Invalid Oscillo cassette format in ${filePath}`);
  }
  return parsed;
}

export interface MatchResult {
  matched: boolean;
  entry?: CassetteEntry;
  drift?: {
    status: 599;
    reason: string;
    requestFingerprint: string;
    matchMode: CassetteMatchMode;
    lastUserText: string;
    availableCount: number;
  };
}

export class CassetteReplayer {
  private readonly cassette: CassetteV1;
  private readonly mode: CassetteMatchMode;
  private readonly strict: boolean;
  private sequentialIndex = 0;

  constructor(
    cassette: CassetteV1,
    options?: { mode?: CassetteMatchMode; strict?: boolean },
  ) {
    this.cassette = cassette;
    this.mode = options?.mode ?? 'hash';
    this.strict = options?.strict ?? true;
  }

  public reset(): void {
    this.sequentialIndex = 0;
  }

  public match(provider: Provider, rawBody: string): MatchResult {
    const fingerprint = computeRequestFingerprint(provider, rawBody);
    const parsed = parseRequestBody(provider, rawBody);
    const lastUserText = extractLastUserText(parsed.messages);

    let entry: CassetteEntry | undefined;

    if (this.mode === 'sequential') {
      entry = this.cassette.entries[this.sequentialIndex];
      if (entry) this.sequentialIndex += 1;
    } else if (this.mode === 'last-user') {
      const normalized = lastUserText.toLowerCase();
      entry = this.cassette.entries.find(
        (e) => e.lastUserText.trim().toLowerCase() === normalized,
      );
      if (!entry && !this.strict) {
        entry = this.cassette.entries[this.cassette.entries.length - 1];
      }
    } else {
      // 'hash' mode
      entry = this.cassette.entries.find((e) => e.fingerprint === fingerprint);
      if (!entry && !this.strict) {
        entry = this.cassette.entries.find(
          (e) => e.lastUserText && e.lastUserText === lastUserText,
        );
      }
    }

    if (entry) {
      return { matched: true, entry };
    }

    return {
      matched: false,
      drift: {
        status: 599,
        reason: `No cassette entry matched request (mode=${this.mode}, fingerprint=${fingerprint})`,
        requestFingerprint: fingerprint,
        matchMode: this.mode,
        lastUserText: lastUserText.slice(0, 120),
        availableCount: this.cassette.entries.length,
      },
    };
  }

  public buildSseChunks(entry: CassetteEntry): Array<{ delayMs: number; data: string }> {
    if (entry.sseChunks && entry.sseChunks.length > 0) {
      return entry.sseChunks.map((c) => {
        if (c.data.endsWith('\n\n')) return c;
        if (c.data.endsWith('\n')) return { ...c, data: `${c.data}\n` };
        return { ...c, data: `${c.data}\n\n` };
      });
    }

    // Synthesize SSE chunks from a recorded JSON response if stream is requested
    const obj = (entry.rawResponse && typeof entry.rawResponse === 'object'
      ? entry.rawResponse
      : {}) as Record<string, unknown>;

    if (entry.provider === 'anthropic') {
      const blocks = Array.isArray(obj.content) ? obj.content : [];
      const text = blocks
        .filter((b): b is { type: string; text?: string } => Boolean(b && typeof b === 'object' && (b as { type?: string }).type === 'text'))
        .map((b) => b.text ?? '')
        .join('');
      const parts = splitIntoChunks(text || '(empty)');
      const events = [
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_mock', model: entry.model, role: 'assistant', usage: { input_tokens: entry.usage?.inputTokens ?? 0, cache_read_input_tokens: entry.usage?.cacheReadTokens ?? 0 } } })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
        ...parts.map((p) => `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p } })}\n\n`),
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: entry.usage?.outputTokens ?? parts.length } })}\n\n`,
        `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
      ];
      return events.map((data) => ({ delayMs: 8, data }));
    }

    // OpenAI-compatible synthesized stream
    const choices = Array.isArray(obj.choices) ? obj.choices : [];
    const first = (choices[0] ?? {}) as { message?: { content?: string } };
    const text = first.message?.content ?? '';
    const parts = splitIntoChunks(text || '(empty)');
    const events = [
      ...parts.map((p) => `data: ${JSON.stringify({ id: 'chatcmpl_mock', model: entry.model, choices: [{ index: 0, delta: { content: p }, finish_reason: null }] })}\n\n`),
      `data: ${JSON.stringify({ id: 'chatcmpl_mock', model: entry.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: entry.usage?.inputTokens ?? 0, completion_tokens: entry.usage?.outputTokens ?? parts.length } })}\n\n`,
      'data: [DONE]\n\n',
    ];
    return events.map((data) => ({ delayMs: 8, data }));
  }
}

function splitIntoChunks(text: string, size = 18): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    out.push(text.slice(i, i + size));
  }
  return out.length ? out : [''];
}
