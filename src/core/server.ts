import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import type {
  CassetteMatchMode,
  CassetteV1,
  ChaosConfig,
  StabilizerConfig,
  TraceRecord,
} from '../types.js';
import { diagnosePair } from './cache-xray.js';
import { CassetteReplayer, exportCassette, loadCassette } from './cassette.js';
import {
  defaultChaosConfig,
  evaluateChaos,
  maybeCorruptToolJson,
  sanitizeChaosConfig,
} from './chaos.js';
import {
  buildDemoSimulationPayload,
  createDemoTraces,
  handleSimulatedUpstream,
} from './demo-fixtures.js';
import {
  buildUsageMetrics,
  createSseAssembler,
  detectRoute,
  parseNonStreamResponse,
  parseRequestBody,
} from './protocols.js';
import { redactDeep, redactHeaders, redactUrl } from './redactor.js';
import { replayTrace } from './replay.js';
import {
  defaultStabilizerConfig,
  sanitizeStabilizerConfig,
  stabilizeRequestBody,
} from './stabilizer.js';
import { TraceStore } from './store.js';
import { estimateTokens } from './tokenizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..', '..', 'web');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  let hostname = hostHeader.trim().toLowerCase();
  if (hostname.startsWith('[')) {
    const end = hostname.indexOf(']');
    if (end !== -1) hostname = hostname.slice(0, end + 1);
  } else if (hostname.includes(':')) {
    hostname = hostname.split(':')[0];
  }
  return LOOPBACK_HOSTS.has(hostname);
}

function isAllowedOrigin(origin: string | undefined, expectedPort: number): boolean {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    if (!LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return false;
    const originPort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    return originPort === expectedPort;
  } catch {
    return false;
  }
}

function readRawBody(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Request body exceeded ${maxBytes} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function decodeBuffer(buf: Buffer, encoding: string | undefined): Buffer {
  const enc = (encoding || '').toLowerCase().trim();
  try {
    if (enc === 'gzip') return zlib.gunzipSync(buf);
    if (enc === 'deflate') return zlib.inflateSync(buf);
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
  } catch {
    return buf;
  }
  return buf;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface OscilloServerOptions {
  host?: string;
  port?: number;
  defaultUpstream?: string;
  recordFile?: string;
  demoMode?: boolean;
  maxTraces?: number;
  initialChaos?: Partial<ChaosConfig>;
  initialStabilizer?: Partial<StabilizerConfig>;
  mockCassette?: CassetteV1 | string;
  mockMatchMode?: CassetteMatchMode;
  mockStrict?: boolean;
  mockSpeed?: 'fast' | 'realtime';
}

export interface OscilloServerInstance {
  server: http.Server;
  store: TraceStore;
  host: string;
  port: number;
  url: string;
  getChaos(): ChaosConfig;
  setChaos(patch: Partial<ChaosConfig>): ChaosConfig;
  getStabilizer(): StabilizerConfig;
  setStabilizer(patch: Partial<StabilizerConfig>): StabilizerConfig;
  close(): Promise<void>;
}

export async function createOscilloServer(
  options: OscilloServerOptions = {},
): Promise<OscilloServerInstance> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 4310;
  const demoMode = Boolean(options.demoMode);
  const store = new TraceStore({
    maxTraces: options.maxTraces ?? 500,
    recordFile: options.recordFile,
  });

  if (demoMode) {
    store.seed(createDemoTraces());
  }

  let chaosConfig: ChaosConfig = options.initialChaos
    ? sanitizeChaosConfig(options.initialChaos, defaultChaosConfig())
    : defaultChaosConfig();

  let stabilizerConfig: StabilizerConfig = options.initialStabilizer
    ? sanitizeStabilizerConfig(options.initialStabilizer, defaultStabilizerConfig())
    : defaultStabilizerConfig();

  let mockCassette: CassetteV1 | null = null;
  let replayer: CassetteReplayer | null = null;
  const mockMatchMode: CassetteMatchMode = options.mockMatchMode ?? 'hash';
  const mockStrict = options.mockStrict ?? true;
  const mockSpeed = options.mockSpeed ?? 'fast';

  if (options.mockCassette) {
    mockCassette =
      typeof options.mockCassette === 'string'
        ? await loadCassette(options.mockCassette)
        : options.mockCassette;
    replayer = new CassetteReplayer(mockCassette, { mode: mockMatchMode, strict: mockStrict });
  }

  const sseClients = new Set<http.ServerResponse>();
  let requestCounter = 0;
  let boundPort = requestedPort;
  let selfUrl = `http://${host === '::1' ? '[::1]' : host}:${requestedPort}`;

  function broadcast(event: string, payload: unknown): void {
    if (sseClients.size === 0) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(msg);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  store.on('trace:complete', (trace: TraceRecord) => {
    const analysis = store.analyze();
    broadcast('trace:complete', {
      trace,
      diagnosis: analysis.diagnoses[trace.id] ?? null,
      summary: analysis.summary,
    });
  });

  store.on('traces:clear', () => {
    broadcast('traces:clear', {});
  });

  async function serveStatic(res: http.ServerResponse, pathname: string): Promise<boolean> {
    const rel = pathname === '/' || pathname === '/index.html' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.normalize(path.join(WEB_DIR, rel));
    if (!safePath.startsWith(WEB_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return true;
    }
    try {
      const data = await fs.readFile(safePath);
      const ext = path.extname(safePath).toLowerCase();
      res.writeHead(200, {
        'content-type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
      });
      res.end(data);
      return true;
    } catch {
      return false;
    }
  }

  async function handleControlRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedUrl: URL,
  ): Promise<void> {
    const pathname = parsedUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // Built-in deterministic streaming simulator (internal loopback)
    if (pathname.startsWith('/_oscillo/sim/')) {
      const bodyBuf = await readRawBody(req);
      const fakeReq = Object.create(req) as http.IncomingMessage;
      fakeReq.url = pathname.slice('/_oscillo/sim'.length) + parsedUrl.search;
      await handleSimulatedUpstream(fakeReq, res, bodyBuf.toString('utf8'));
      return;
    }

    // Security guard for Web UI & Control API
    if (!isLoopbackHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: 'Rejected non-loopback Host header' });
      return;
    }
    if (method !== 'GET' && method !== 'HEAD' && pathname.startsWith('/_oscillo/api/')) {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedOrigin(origin, boundPort)) {
        sendJson(res, 403, { error: 'Rejected cross-origin mutating request' });
        return;
      }
    }

    // Live SSE event stream
    if (pathname === '/_oscillo/events' && method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, demoMode, mockMode: Boolean(mockCassette) })}\n\n`);
      sseClients.add(res);
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(heartbeat);
          sseClients.delete(res);
        }
      }, 25000);
      req.on('close', () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }

    // Static assets under /_oscillo/assets/ or root
    if (
      pathname === '/' ||
      pathname === '/index.html' ||
      pathname === '/app.js' ||
      pathname === '/static-engine.js' ||
      pathname === '/style.css' ||
      pathname === '/favicon.svg'
    ) {
      const served = await serveStatic(res, pathname);
      if (served) return;
    }

    // REST API
    if (pathname === '/_oscillo/api/status' && method === 'GET') {
      const analysis = store.analyze();
      sendJson(res, 200, {
        ok: true,
        version: '0.1.0',
        host,
        port: boundPort,
        url: selfUrl,
        demoMode,
        mockMode: Boolean(mockCassette),
        mockEntries: mockCassette?.entries.length ?? 0,
        mockMatchMode,
        mockStrict,
        defaultUpstream: options.defaultUpstream ?? null,
        chaos: chaosConfig,
        stabilizer: stabilizerConfig,
        summary: analysis.summary,
      });
      return;
    }

    if (pathname === '/_oscillo/api/traces' && method === 'GET') {
      const analysis = store.analyze();
      sendJson(res, 200, {
        traces: store.list(),
        diagnoses: analysis.diagnoses,
        summary: analysis.summary,
      });
      return;
    }

    if (pathname === '/_oscillo/api/traces' && method === 'DELETE') {
      store.clear();
      if (replayer) replayer.reset();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname.startsWith('/_oscillo/api/traces/') && method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/_oscillo/api/traces/'.length));
      const trace = store.get(id);
      if (!trace) {
        sendJson(res, 404, { error: 'Trace not found' });
        return;
      }
      const analysis = store.analyze();
      sendJson(res, 200, { trace, diagnosis: analysis.diagnoses[id] ?? null });
      return;
    }

    if (pathname === '/_oscillo/api/xray' && method === 'GET') {
      sendJson(res, 200, store.analyze());
      return;
    }

    if (pathname === '/_oscillo/api/xray/compare' && method === 'GET') {
      const aId = parsedUrl.searchParams.get('a') || '';
      const bId = parsedUrl.searchParams.get('b') || '';
      const a = store.get(aId);
      const b = store.get(bId);
      if (!b) {
        sendJson(res, 404, { error: 'Target trace b not found' });
        return;
      }
      sendJson(res, 200, { diagnosis: diagnosePair(a ?? null, b) });
      return;
    }

    if (pathname === '/_oscillo/api/chaos' && method === 'GET') {
      sendJson(res, 200, { chaos: chaosConfig });
      return;
    }

    if (pathname === '/_oscillo/api/chaos' && method === 'POST') {
      const buf = await readRawBody(req);
      let patch: Partial<ChaosConfig> = {};
      try {
        patch = JSON.parse(buf.toString('utf8')) as Partial<ChaosConfig>;
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' });
        return;
      }
      chaosConfig = sanitizeChaosConfig(patch, chaosConfig);
      broadcast('chaos:update', { chaos: chaosConfig });
      sendJson(res, 200, { chaos: chaosConfig });
      return;
    }

    if (pathname === '/_oscillo/api/stabilizer' && method === 'GET') {
      sendJson(res, 200, { stabilizer: stabilizerConfig });
      return;
    }

    if (pathname === '/_oscillo/api/stabilizer' && method === 'POST') {
      const buf = await readRawBody(req);
      let patch: Partial<StabilizerConfig> = {};
      try {
        patch = JSON.parse(buf.toString('utf8')) as Partial<StabilizerConfig>;
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' });
        return;
      }
      stabilizerConfig = sanitizeStabilizerConfig(patch, stabilizerConfig);
      broadcast('stabilizer:update', { stabilizer: stabilizerConfig });
      sendJson(res, 200, { stabilizer: stabilizerConfig });
      return;
    }

    if (pathname.startsWith('/_oscillo/api/replay/') && method === 'POST') {
      const id = decodeURIComponent(pathname.slice('/_oscillo/api/replay/'.length));
      const trace = store.get(id);
      if (!trace) {
        sendJson(res, 404, { error: 'Trace not found' });
        return;
      }
      const buf = await readRawBody(req);
      let body: { model?: string; temperature?: number; systemPrompt?: string; maxTokens?: number; stream?: boolean; apiKey?: string } = {};
      if (buf.length > 0) {
        try {
          body = JSON.parse(buf.toString('utf8')) as typeof body;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body' });
          return;
        }
      }
      const result = await replayTrace(
        trace,
        {
          model: body.model,
          temperature: body.temperature,
          systemPrompt: body.systemPrompt,
          maxTokens: body.maxTokens,
          stream: body.stream,
        },
        {
          proxyBaseUrl: selfUrl,
          demoMode: demoMode || trace.id.startsWith('demo_'),
          apiKey: body.apiKey,
        },
      );
      store.add(result.replayedTrace);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/_oscillo/api/cassette/export' && method === 'POST') {
      const buf = await readRawBody(req);
      let meta: { name?: string; description?: string } = {};
      if (buf.length > 0) {
        try {
          meta = JSON.parse(buf.toString('utf8')) as typeof meta;
        } catch {
          // ignore empty/invalid metadata
        }
      }
      const cassette = exportCassette(store.list(), {
        name: meta.name || 'oscillo-session',
        description: meta.description || 'Exported from Oscillo DevTools (secrets redacted)',
      });
      sendJson(res, 200, cassette);
      return;
    }

    if (pathname === '/_oscillo/api/cassette/import' && method === 'POST') {
      const buf = await readRawBody(req);
      let cassette: CassetteV1;
      try {
        cassette = JSON.parse(buf.toString('utf8')) as CassetteV1;
      } catch {
        sendJson(res, 400, { error: 'Invalid cassette JSON' });
        return;
      }
      if (!cassette || cassette.version !== 1 || !Array.isArray(cassette.entries)) {
        sendJson(res, 400, { error: 'Expected Oscillo Cassette v1 JSON' });
        return;
      }
      mockCassette = cassette;
      replayer = new CassetteReplayer(cassette, { mode: mockMatchMode, strict: mockStrict });
      sendJson(res, 200, { ok: true, entries: cassette.entries.length });
      return;
    }

    if (pathname === '/_oscillo/api/demo/simulate' && method === 'POST') {
      const buf = await readRawBody(req);
      let scenario: 'cache-hit' | 'timestamp-bust' | 'tool-order-bust' | 'openai-tool' = 'cache-hit';
      if (buf.length > 0) {
        try {
          const parsed = JSON.parse(buf.toString('utf8')) as { scenario?: typeof scenario };
          if (parsed.scenario) scenario = parsed.scenario;
        } catch {
          // default scenario
        }
      }
      const prevAgent = [...store.list()]
        .reverse()
        .find((tr) => tr.sessionId === 'demo-agent-session' && tr.status < 400);
      const sim = buildDemoSimulationPayload(scenario, prevAgent);
      const resp = await fetch(`${selfUrl}${sim.path}`, {
        method: 'POST',
        headers: sim.headers,
        body: JSON.stringify(sim.body),
      });
      // Drain stream so proxy completes and records the trace
      await resp.text();
      const latest = store.list().slice(-1)[0] ?? null;
      sendJson(res, 200, { ok: true, scenario, status: resp.status, trace: latest });
      return;
    }

    sendJson(res, 404, { error: `Unknown Oscillo endpoint: ${pathname}` });
  }

  async function handleProxyRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    requestCounter += 1;
    const reqIdx = requestCounter;
    const reqUrl = req.url || '/';
    const method = (req.method || 'POST').toUpperCase();
    const start = Date.now();
    const traceId = `tr_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const route = detectRoute(reqUrl, req.headers, options.defaultUpstream, selfUrl);
    const bodyBuf = await readRawBody(req);
    const rawBodyText = bodyBuf.toString('utf8');
    const stabilized = stabilizeRequestBody(route.provider, rawBodyText, stabilizerConfig);
    const outboundBodyText = stabilized.changed ? stabilized.body : rawBodyText;
    const outboundBodyBuf = stabilized.changed ? Buffer.from(outboundBodyText, 'utf8') : bodyBuf;
    const parsedReq = parseRequestBody(route.provider, outboundBodyText, route.forwardPath);
    const estInputTokens =
      parsedReq.tokenBreakdown.system +
      parsedReq.tokenBreakdown.tools +
      parsedReq.tokenBreakdown.history +
      parsedReq.tokenBreakdown.lastUser;

    const safeReqHeaders = redactHeaders(req.headers);
    const safeUpstreamUrl = redactUrl(route.upstreamUrl);

    const sessionIdHeader = req.headers['x-oscillo-session'];
    const sessionId =
      typeof sessionIdHeader === 'string' && sessionIdHeader.trim()
        ? sessionIdHeader.trim()
        : `session-${route.provider}`;

    // 1. Mock Cassette Mode
    if (replayer && method !== 'OPTIONS') {
      const matchResult = replayer.match(route.provider, rawBodyText);
      if (!matchResult.matched || !matchResult.entry) {
        const drift = matchResult.drift!;
        res.writeHead(599, {
          'content-type': 'application/json; charset=utf-8',
          'x-oscillo-mock': 'miss',
        });
        res.end(JSON.stringify(drift, null, 2));

        const missTrace: TraceRecord = {
          id: traceId,
          sessionId,
          timestamp: new Date(start).toISOString(),
          provider: route.provider,
          method,
          path: route.forwardPath,
          upstreamUrl: 'mock://cassette',
          model: parsedReq.model,
          stream: parsedReq.stream,
          status: 599,
          ttftMs: null,
          durationMs: Math.max(1, Date.now() - start),
          tokensPerSec: null,
          systemPrompt: parsedReq.systemPrompt,
          messages: parsedReq.messages,
          tools: parsedReq.tools,
          hasCacheControl: parsedReq.hasCacheControl,
          assistantText: '',
          thinkingText: '',
          toolCalls: [],
          finishReason: null,
          usage: buildUsageMetrics(parsedReq.model, { inputTokens: 0, outputTokens: 0 }),
          tokenBreakdown: parsedReq.tokenBreakdown,
          chunks: [],
          chaosApplied: [],
          requestHeaders: safeReqHeaders,
          responseHeaders: { 'x-oscillo-mock': 'miss' },
          rawRequest: redactDeep(parsedReq.rawJson),
          rawResponse: drift,
          error: drift.reason,
          isMock: true,
        };
        store.add(missTrace);
        return;
      }

      const entry = matchResult.entry;
      const wantStream = parsedReq.stream && entry.status < 400;
      if (wantStream) {
        const sseChunks = replayer.buildSseChunks(entry);
        const assembler = createSseAssembler(route.provider, entry.model, estInputTokens);
        res.writeHead(entry.status, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          'x-oscillo-mock': 'hit',
        });
        for (const chunk of sseChunks) {
          if (mockSpeed === 'realtime' && chunk.delayMs > 0) {
            await sleep(Math.min(chunk.delayMs, 250));
          }
          res.write(chunk.data);
          assembler.push(chunk.data, Date.now() - start);
        }
        res.end();
        const fin = assembler.finalize();
        const durationMs = Math.max(1, Date.now() - start);
        store.add({
          id: traceId,
          sessionId,
          timestamp: new Date(start).toISOString(),
          provider: route.provider,
          method,
          path: route.forwardPath,
          upstreamUrl: 'mock://cassette',
          model: entry.model,
          stream: true,
          status: entry.status,
          ttftMs: fin.ttftMs,
          durationMs,
          tokensPerSec: fin.usage.outputTokens > 0 ? Math.round((fin.usage.outputTokens / (durationMs / 1000)) * 10) / 10 : null,
          systemPrompt: parsedReq.systemPrompt,
          messages: parsedReq.messages,
          tools: parsedReq.tools,
          hasCacheControl: parsedReq.hasCacheControl,
          assistantText: fin.assistantText,
          thinkingText: fin.thinkingText,
          toolCalls: fin.toolCalls,
          finishReason: fin.finishReason,
          usage: entry.usage ?? fin.usage,
          tokenBreakdown: {
            ...parsedReq.tokenBreakdown,
            output: (entry.usage ?? fin.usage).outputTokens,
            thinking: estimateTokens(fin.thinkingText),
            cachedRead: (entry.usage ?? fin.usage).cacheReadTokens,
            cachedWrite: (entry.usage ?? fin.usage).cacheWriteTokens,
          },
          chunks: fin.chunks,
          chaosApplied: [],
          requestHeaders: safeReqHeaders,
          responseHeaders: { ...entry.responseHeaders, 'x-oscillo-mock': 'hit' },
          rawRequest: redactDeep(parsedReq.rawJson),
          rawResponse: entry.rawResponse,
          rawSseEvents: fin.rawSseEvents,
          error: entry.status >= 400 ? `HTTP ${entry.status}` : null,
          isMock: true,
        });
        return;
      }

      const bodyOut =
        typeof entry.rawResponse === 'string'
          ? entry.rawResponse
          : JSON.stringify(entry.rawResponse ?? {});
      res.writeHead(entry.status, {
        'content-type': 'application/json; charset=utf-8',
        'x-oscillo-mock': 'hit',
      });
      res.end(bodyOut);
      const parsedResp = parseNonStreamResponse(route.provider, bodyOut, entry.model, estInputTokens);
      store.add({
        id: traceId,
        sessionId,
        timestamp: new Date(start).toISOString(),
        provider: route.provider,
        method,
        path: route.forwardPath,
        upstreamUrl: 'mock://cassette',
        model: entry.model,
        stream: false,
        status: entry.status,
        ttftMs: null,
        durationMs: Math.max(1, Date.now() - start),
        tokensPerSec: null,
        systemPrompt: parsedReq.systemPrompt,
        messages: parsedReq.messages,
        tools: parsedReq.tools,
        hasCacheControl: parsedReq.hasCacheControl,
        assistantText: parsedResp.assistantText,
        thinkingText: parsedResp.thinkingText,
        toolCalls: parsedResp.toolCalls,
        finishReason: parsedResp.finishReason,
        usage: entry.usage ?? parsedResp.usage,
        tokenBreakdown: {
          ...parsedReq.tokenBreakdown,
          output: (entry.usage ?? parsedResp.usage).outputTokens,
          thinking: estimateTokens(parsedResp.thinkingText),
          cachedRead: (entry.usage ?? parsedResp.usage).cacheReadTokens,
          cachedWrite: (entry.usage ?? parsedResp.usage).cacheWriteTokens,
        },
        chunks: [],
        chaosApplied: [],
        requestHeaders: safeReqHeaders,
        responseHeaders: { ...entry.responseHeaders, 'x-oscillo-mock': 'hit' },
        rawRequest: redactDeep(parsedReq.rawJson),
        rawResponse: parsedResp.rawJson,
        error: entry.status >= 400 ? `HTTP ${entry.status}` : null,
        isMock: true,
      });
      return;
    }

    // 2. Chaos Lab Evaluation
    const chaos = evaluateChaos(chaosConfig, {
      provider: route.provider,
      model: parsedReq.model,
      path: route.forwardPath,
      requestIndex: reqIdx,
    });

    if (chaos.latencyMs > 0) {
      await sleep(chaos.latencyMs);
    }

    if (chaos.shortCircuit) {
      const sc = chaos.shortCircuit;
      res.writeHead(sc.status, sc.headers);
      res.end(sc.body);
      let rawErr: unknown = sc.body;
      try {
        rawErr = JSON.parse(sc.body);
      } catch {
        // keep string
      }
      store.add({
        id: traceId,
        sessionId,
        timestamp: new Date(start).toISOString(),
        provider: route.provider,
        method,
        path: route.forwardPath,
        upstreamUrl: safeUpstreamUrl,
        model: parsedReq.model,
        stream: parsedReq.stream,
        status: sc.status,
        ttftMs: null,
        durationMs: Math.max(1, Date.now() - start),
        tokensPerSec: null,
        systemPrompt: parsedReq.systemPrompt,
        messages: parsedReq.messages,
        tools: parsedReq.tools,
        hasCacheControl: parsedReq.hasCacheControl,
        assistantText: '',
        thinkingText: '',
        toolCalls: [],
        finishReason: null,
        usage: buildUsageMetrics(parsedReq.model, { inputTokens: 0, outputTokens: 0 }),
        tokenBreakdown: parsedReq.tokenBreakdown,
        chunks: [],
        chaosApplied: chaos.applied,
        requestHeaders: safeReqHeaders,
        responseHeaders: sc.headers,
        rawRequest: redactDeep(parsedReq.rawJson),
        rawResponse: rawErr,
        error: `HTTP ${sc.status}: ${sc.label}`,
      });
      return;
    }

    // 3. Forward to Upstream
    let target: URL;
    try {
      target = new URL(route.upstreamUrl);
    } catch {
      sendJson(res, 400, { error: `Invalid upstream URL: ${safeUpstreamUrl}` });
      return;
    }

    const forwardHeaders: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (
        lower === 'host' ||
        lower === 'content-length' ||
        lower === 'connection' ||
        lower === 'accept-encoding' ||
        lower === 'x-oscillo-session'
      ) {
        continue;
      }
      forwardHeaders[lower] = v;
    }
    forwardHeaders.host = target.host;
    forwardHeaders['accept-encoding'] = 'identity';
    if (outboundBodyBuf.length > 0) {
      forwardHeaders['content-length'] = String(outboundBodyBuf.length);
    }

    const transport = target.protocol === 'https:' ? https : http;

    await new Promise<void>((resolve) => {
      const upstreamReq = transport.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (target.protocol === 'https:' ? 443 : 80),
          path: `${target.pathname}${target.search}`,
          method,
          headers: forwardHeaders,
        },
        (upstreamRes) => {
          const status = upstreamRes.statusCode ?? 502;
          const respHeadersRaw: Record<string, string> = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v === undefined) continue;
            const lower = k.toLowerCase();
            if (lower === 'transfer-encoding' || lower === 'connection') continue;
            respHeadersRaw[lower] = Array.isArray(v) ? v.join(', ') : String(v);
          }

          const contentType = (respHeadersRaw['content-type'] || '').toLowerCase();
          const contentEncoding = respHeadersRaw['content-encoding'];
          const isStreaming =
            (contentType.includes('text/event-stream') ||
              (route.provider === 'ollama' && parsedReq.stream && contentType.includes('ndjson'))) &&
            !contentEncoding;

          if (isStreaming) {
            const clientHeaders: Record<string, string> = { ...respHeadersRaw };
            delete clientHeaders['content-length'];
            if (stabilized.applied.length > 0) {
              clientHeaders['x-oscillo-stabilized'] = stabilized.applied.join(',');
            }
            res.writeHead(status, clientHeaders);

            const assembler = createSseAssembler(route.provider, parsedReq.model, estInputTokens);
            let chunkCount = 0;
            let truncated = false;
            const queue: Buffer[] = [];
            let draining = false;
            let upstreamEnded = false;

            const finishStream = (errText: string | null) => {
              const fin = assembler.finalize();
              const durationMs = Math.max(1, Date.now() - start);
              const tokensPerSec =
                fin.usage.outputTokens > 0
                  ? Math.round((fin.usage.outputTokens / (durationMs / 1000)) * 10) / 10
                  : null;
              store.add({
                id: traceId,
                sessionId,
                timestamp: new Date(start).toISOString(),
                provider: route.provider,
                method,
                path: route.forwardPath,
                upstreamUrl: safeUpstreamUrl,
                model: fin.model || parsedReq.model,
                stream: true,
                status,
                ttftMs: fin.ttftMs,
                durationMs,
                tokensPerSec,
                systemPrompt: parsedReq.systemPrompt,
                messages: parsedReq.messages,
                tools: parsedReq.tools,
                hasCacheControl: parsedReq.hasCacheControl,
                assistantText: fin.assistantText,
                thinkingText: fin.thinkingText,
                toolCalls: fin.toolCalls,
                finishReason: fin.finishReason,
                usage: fin.usage,
                tokenBreakdown: {
                  ...parsedReq.tokenBreakdown,
                  output: fin.usage.outputTokens,
                  thinking: estimateTokens(fin.thinkingText),
                  cachedRead: fin.usage.cacheReadTokens,
                  cachedWrite: fin.usage.cacheWriteTokens,
                },
                chunks: fin.chunks,
                chaosApplied: chaos.applied,
                stabilizationsApplied: stabilized.applied,
                requestHeaders: safeReqHeaders,
                responseHeaders: redactHeaders(respHeadersRaw),
                rawRequest: redactDeep(parsedReq.rawJson),
                rawResponse: { streamed: true, text: fin.assistantText },
                rawSseEvents: fin.rawSseEvents,
                error: errText ?? (status >= 400 ? `HTTP ${status}` : null),
              });
              resolve();
            };

            const drain = async () => {
              if (draining) return;
              draining = true;
              while (queue.length > 0 && !truncated) {
                const buf = queue.shift()!;
                chunkCount += 1;
                if (chaos.chunkDelayMs > 0) {
                  await sleep(chaos.chunkDelayMs);
                }
                const text = buf.toString('utf8');
                assembler.push(text, Date.now() - start);
                res.write(buf);

                if (
                  chaos.truncateStreamAtChunk !== null &&
                  chaos.truncateStreamAtChunk > 0 &&
                  chunkCount >= chaos.truncateStreamAtChunk
                ) {
                  truncated = true;
                  upstreamReq.destroy();
                  res.destroy(new Error('[Oscillo Chaos] Stream truncated'));
                  finishStream(`Stream truncated by chaos at chunk ${chunkCount}`);
                  return;
                }
              }
              draining = false;
              if (upstreamEnded && !truncated) {
                res.end();
                finishStream(null);
              }
            };

            upstreamRes.on('data', (chunk: Buffer) => {
              if (truncated) return;
              queue.push(chunk);
              void drain();
            });
            upstreamRes.on('end', () => {
              upstreamEnded = true;
              if (!draining && queue.length === 0 && !truncated) {
                res.end();
                finishStream(null);
              }
            });
            upstreamRes.on('error', (err) => {
              if (!truncated) {
                res.end();
                finishStream(err.message);
              }
            });
            return;
          }

          // Non-streaming response
          const chunks: Buffer[] = [];
          upstreamRes.on('data', (c: Buffer) => chunks.push(c));
          upstreamRes.on('end', () => {
            const rawBuf = Buffer.concat(chunks);
            const decodedBuf = decodeBuffer(rawBuf, contentEncoding);
            let bodyText = decodedBuf.toString('utf8');

            if (chaos.corruptToolJson) {
              bodyText = maybeCorruptToolJson(bodyText, route.provider);
            }

            const outHeaders: Record<string, string> = { ...respHeadersRaw };
            delete outHeaders['content-encoding'];
            if (stabilized.applied.length > 0) {
              outHeaders['x-oscillo-stabilized'] = stabilized.applied.join(',');
            }
            outHeaders['content-length'] = String(Buffer.byteLength(bodyText, 'utf8'));
            res.writeHead(status, outHeaders);
            res.end(bodyText);

            const parsedResp = parseNonStreamResponse(
              route.provider,
              bodyText,
              parsedReq.model,
              estInputTokens,
            );
            const durationMs = Math.max(1, Date.now() - start);
            const tokensPerSec =
              parsedResp.usage.outputTokens > 0
                ? Math.round((parsedResp.usage.outputTokens / (durationMs / 1000)) * 10) / 10
                : null;

            store.add({
              id: traceId,
              sessionId,
              timestamp: new Date(start).toISOString(),
              provider: route.provider,
              method,
              path: route.forwardPath,
              upstreamUrl: safeUpstreamUrl,
              model: parsedResp.model || parsedReq.model,
              stream: false,
              status,
              ttftMs: null,
              durationMs,
              tokensPerSec,
              systemPrompt: parsedReq.systemPrompt,
              messages: parsedReq.messages,
              tools: parsedReq.tools,
              hasCacheControl: parsedReq.hasCacheControl,
              assistantText: parsedResp.assistantText,
              thinkingText: parsedResp.thinkingText,
              toolCalls: parsedResp.toolCalls,
              finishReason: parsedResp.finishReason,
              usage: parsedResp.usage,
              tokenBreakdown: {
                ...parsedReq.tokenBreakdown,
                output: parsedResp.usage.outputTokens,
                thinking: estimateTokens(parsedResp.thinkingText),
                cachedRead: parsedResp.usage.cacheReadTokens,
                cachedWrite: parsedResp.usage.cacheWriteTokens,
              },
              chunks: [],
              chaosApplied: chaos.applied,
              stabilizationsApplied: stabilized.applied,
              requestHeaders: safeReqHeaders,
              responseHeaders: redactHeaders(respHeadersRaw),
              rawRequest: redactDeep(parsedReq.rawJson),
              rawResponse: parsedResp.rawJson,
              error: status >= 400 ? `HTTP ${status}` : null,
            });
            resolve();
          });
        },
      );

      upstreamReq.on('error', (err) => {
        if (!res.headersSent) {
          sendJson(res, 502, {
            error: {
              message: `[Oscillo Proxy] Upstream error: ${err.message}`,
              type: 'proxy_error',
            },
          });
        }
        store.add({
          id: traceId,
          sessionId,
          timestamp: new Date(start).toISOString(),
          provider: route.provider,
          method,
          path: route.forwardPath,
          upstreamUrl: safeUpstreamUrl,
          model: parsedReq.model,
          stream: parsedReq.stream,
          status: 502,
          ttftMs: null,
          durationMs: Math.max(1, Date.now() - start),
          tokensPerSec: null,
          systemPrompt: parsedReq.systemPrompt,
          messages: parsedReq.messages,
          tools: parsedReq.tools,
          hasCacheControl: parsedReq.hasCacheControl,
          assistantText: '',
          thinkingText: '',
          toolCalls: [],
          finishReason: null,
          usage: buildUsageMetrics(parsedReq.model, { inputTokens: 0, outputTokens: 0 }),
          tokenBreakdown: parsedReq.tokenBreakdown,
          chunks: [],
          chaosApplied: chaos.applied,
          stabilizationsApplied: stabilized.applied,
          requestHeaders: safeReqHeaders,
          responseHeaders: {},
          rawRequest: redactDeep(parsedReq.rawJson),
          rawResponse: { error: err.message },
          error: err.message,
        });
        resolve();
      });

      if (outboundBodyBuf.length > 0) {
        upstreamReq.write(outboundBodyBuf);
      }
      upstreamReq.end();
    });
  }

  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${boundPort || 80}`);
    const p = parsedUrl.pathname;

    const isControl =
      p.startsWith('/_oscillo/') ||
      p === '/' ||
      p === '/index.html' ||
      p === '/app.js' ||
      p === '/static-engine.js' ||
      p === '/style.css' ||
      p === '/favicon.svg';

    const task = isControl
      ? handleControlRequest(req, res, parsedUrl)
      : handleProxyRequest(req, res);

    task.catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  selfUrl = `http://${formattedHost}:${boundPort}`;

  return {
    server,
    store,
    host,
    port: boundPort,
    url: selfUrl,
    getChaos() {
      return { ...chaosConfig };
    },
    setChaos(patch: Partial<ChaosConfig>) {
      chaosConfig = sanitizeChaosConfig(patch, chaosConfig);
      broadcast('chaos:update', { chaos: chaosConfig });
      return { ...chaosConfig };
    },
    getStabilizer() {
      return { ...stabilizerConfig };
    },
    setStabilizer(patch: Partial<StabilizerConfig>) {
      stabilizerConfig = sanitizeStabilizerConfig(patch, stabilizerConfig);
      broadcast('stabilizer:update', { stabilizer: stabilizerConfig });
      return { ...stabilizerConfig };
    },
    async close() {
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
