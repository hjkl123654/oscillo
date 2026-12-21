#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { CassetteMatchMode, CassetteV1, TraceRecord } from './types.js';
import { analyzeSessionCache } from './core/cache-xray.js';
import { exportCassette, loadCassette, saveCassette } from './core/cassette.js';
import { renderXRayHtmlReport } from './core/html-report.js';
import { formatUsd } from './core/pricing.js';
import { buildUsageMetrics, parseNonStreamResponse, parseRequestBody } from './core/protocols.js';
import { createOscilloServer } from './core/server.js';

const VERSION = '0.1.0';

function printHelp(): void {
  console.log(`
Oscillo v${VERSION} — Local-first oscilloscope & DevTools for LLM APIs & AI agents

Usage:
  oscillo start [options]                 Start live proxy + Web DevTools UI
  oscillo demo [options]                  Launch interactive demo (zero API keys needed)
  oscillo wrap [options] -- <cmd> [args]  Wrap any CLI/agent with auto-injected proxy env
  oscillo mock <cassette.json> [options]  Serve deterministic $0 offline mock API for CI
  oscillo xray <file> [options]           Diagnose prompt cache misses in cassette/JSONL
  oscillo doctor [options]                Check Node, port, env vars & local Ollama
  oscillo env [options]                   Print shell exports to point SDKs at Oscillo

Options:
  --port <n>            Port to listen on (default: 4310, wrap defaults to 0)
  --host <addr>         Loopback bind address (default: 127.0.0.1)
  --upstream <url>      Default upstream base URL override
  --record <file>       Persist captured traces to JSONL (or cassette on wrap exit)
  --stabilize-cache     Auto-sort tools & inject Anthropic cache_control breakpoints
  --demo                Seed demo traces and enable built-in streaming simulator
  --open                Open Web DevTools UI in default browser
  --match <mode>        Mock match mode: hash | sequential | last-user (default: hash)
  --strict              Fail unmatched mock requests with HTTP 599 (default: true)
  --no-strict           Allow best-effort fallback matching in mock mode
  --speed <mode>        Mock SSE speed: fast | realtime (default: fast)
  --min-hit-rate <0..1> Exit 1 in xray if average cache hit rate is below threshold
  --json                Output machine-readable JSON (xray)
  --html <out.html>     Write self-contained dark-mode HTML X-Ray report
  --shell <type>        Shell syntax for env: bash | pwsh (default: auto)
  -h, --help            Show help
  -v, --version         Show version
`);
}

function getFlag(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function openBrowser(url: string): void {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
  } catch {
    // non-fatal
  }
}

async function loadTracesFromFile(filePath: string): Promise<TraceRecord[]> {
  const abs = path.resolve(filePath);
  const raw = await fs.readFile(abs, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as Partial<CassetteV1>;
    if (parsed.version === 1 && Array.isArray(parsed.entries)) {
      return parsed.entries.map((e) => {
        const reqText = typeof e.rawRequest === 'string' ? e.rawRequest : JSON.stringify(e.rawRequest ?? {});
        const respText = typeof e.rawResponse === 'string' ? e.rawResponse : JSON.stringify(e.rawResponse ?? {});
        const parsedReq = parseRequestBody(e.provider, reqText, e.path);
        const estIn =
          parsedReq.tokenBreakdown.system +
          parsedReq.tokenBreakdown.tools +
          parsedReq.tokenBreakdown.history +
          parsedReq.tokenBreakdown.lastUser;
        const parsedResp = parseNonStreamResponse(e.provider, respText, e.model, estIn);
        return {
          id: e.id,
          sessionId: parsed.metadata?.sessionId || 'cassette',
          timestamp: e.timestamp,
          provider: e.provider,
          method: e.method,
          path: e.path,
          upstreamUrl: 'cassette://local',
          model: e.model,
          stream: e.stream,
          status: e.status,
          ttftMs: e.ttftMs,
          durationMs: e.durationMs,
          tokensPerSec: null,
          systemPrompt: parsedReq.systemPrompt,
          messages: parsedReq.messages,
          tools: parsedReq.tools,
          hasCacheControl: parsedReq.hasCacheControl,
          assistantText: parsedResp.assistantText,
          thinkingText: parsedResp.thinkingText,
          toolCalls: parsedResp.toolCalls,
          finishReason: parsedResp.finishReason,
          usage: e.usage ?? parsedResp.usage ?? buildUsageMetrics(e.model, { inputTokens: estIn, outputTokens: 0 }),
          tokenBreakdown: parsedReq.tokenBreakdown,
          chunks: [],
          chaosApplied: [],
          requestHeaders: {},
          responseHeaders: e.responseHeaders ?? {},
          rawRequest: e.rawRequest,
          rawResponse: e.rawResponse,
          error: e.status >= 400 ? `HTTP ${e.status}` : null,
        };
      });
    }
  }

  // Otherwise parse JSONL trace log
  return trimmed
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TraceRecord);
}

function printSummaryBanner(
  label: string,
  summary: ReturnType<typeof analyzeSessionCache>['summary'],
  write: (line: string) => void = console.log,
): void {
  const hitPct = `${(summary.avgCacheHitRate * 100).toFixed(1)}%`;
  write(`\n─── ${label} ───`);
  write(`  Turns: ${summary.totalTurns} (${summary.comparableTurns} comparable)`);
  write(`  Tokens: ${summary.totalTokens.toLocaleString()}   Cost: ${formatUsd(summary.totalCostUsd)}`);
  write(`  Cache Hit: ${hitPct}   Saved: ${formatUsd(summary.totalSavedUsd)}   Est. Wasted: ${formatUsd(summary.totalWastedUsd)}`);
  if (summary.topCauses.length > 0) {
    write(`  Top Causes: ${summary.topCauses.map((c) => `${c.cause} (${c.count})`).join(', ')}`);
  }
}

async function cmdStart(args: string[], forceDemo: boolean): Promise<void> {
  const port = Number(getFlag(args, '--port') ?? 4310);
  const host = getFlag(args, '--host') ?? '127.0.0.1';
  const defaultUpstream = getFlag(args, '--upstream');
  const recordFile = getFlag(args, '--record');
  const demoMode = forceDemo || hasFlag(args, '--demo');
  const stabilizeCache = hasFlag(args, '--stabilize-cache');
  const shouldOpen = hasFlag(args, '--open');

  const inst = await createOscilloServer({
    host,
    port,
    defaultUpstream,
    recordFile,
    demoMode,
    initialStabilizer: stabilizeCache ? { enabled: true } : undefined,
  });

  console.log(`\n  Oscillo v${VERSION} (${demoMode ? 'DEMO MODE — zero API keys required' : 'LIVE PROXY'})`);
  if (stabilizeCache) {
    console.log('  Stabilizer   : ENABLED (sortTools + injectAnthropicCacheControl)');
  }
  console.log(`  Web DevTools : ${inst.url}`);
  console.log(`  OpenAI Base  : ${inst.url}/v1`);
  console.log(`  Anthropic    : ${inst.url}`);
  console.log(`  Gemini       : ${inst.url}`);
  console.log(`  Ollama       : ${inst.url}\n`);
  console.log('  Press Ctrl+C to stop.\n');

  if (shouldOpen) openBrowser(inst.url);

  const shutdown = async () => {
    await inst.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function cmdMock(args: string[]): Promise<void> {
  const cassettePath = args.find((a) => !a.startsWith('-'));
  if (!cassettePath) {
    console.error('Error: missing cassette file path. Usage: oscillo mock <cassette.oscillo.json>');
    process.exit(1);
  }
  const port = Number(getFlag(args, '--port') ?? 4310);
  const host = getFlag(args, '--host') ?? '127.0.0.1';
  const match = (getFlag(args, '--match') ?? 'hash') as CassetteMatchMode;
  const strict = !hasFlag(args, '--no-strict');
  const speed = (getFlag(args, '--speed') ?? 'fast') as 'fast' | 'realtime';

  const cassette = await loadCassette(cassettePath);
  const inst = await createOscilloServer({
    host,
    port,
    mockCassette: cassette,
    mockMatchMode: match,
    mockStrict: strict,
    mockSpeed: speed,
  });

  console.log(`\n  Oscillo Mock Server v${VERSION}`);
  console.log(`  Cassette     : ${cassettePath} (${cassette.entries.length} entries)`);
  console.log(`  Mode         : ${match} · strict=${strict} · speed=${speed}`);
  console.log(`  Listening    : ${inst.url}\n`);

  const shutdown = async () => {
    await inst.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function cmdWrap(args: string[]): Promise<void> {
  const sepIdx = args.indexOf('--');
  if (sepIdx === -1 || sepIdx + 1 >= args.length) {
    console.error('Error: usage: oscillo wrap [options] -- <command> [args...]');
    process.exit(1);
  }
  const ownArgs = args.slice(0, sepIdx);
  const cmdArgs = args.slice(sepIdx + 1);
  const port = Number(getFlag(ownArgs, '--port') ?? 0);
  const host = getFlag(ownArgs, '--host') ?? '127.0.0.1';
  const defaultUpstream = getFlag(ownArgs, '--upstream');
  const recordFile = getFlag(ownArgs, '--record');
  const stabilizeCache = hasFlag(ownArgs, '--stabilize-cache');
  const isCassetteOut = Boolean(recordFile && recordFile.endsWith('.oscillo.json'));

  const inst = await createOscilloServer({
    host,
    port,
    defaultUpstream,
    recordFile: isCassetteOut ? undefined : recordFile,
    initialStabilizer: stabilizeCache ? { enabled: true } : undefined,
  });

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    OPENAI_BASE_URL: `${inst.url}/v1`,
    OPENAI_API_BASE: `${inst.url}/v1`,
    ANTHROPIC_BASE_URL: inst.url,
    GEMINI_BASE_URL: inst.url,
    OLLAMA_HOST: inst.url,
    OSCILLO_PROXY_URL: inst.url,
  };

  console.error(`[oscillo] Proxying "${cmdArgs.join(' ')}" via ${inst.url}`);

  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(cmdArgs[0], cmdArgs.slice(1), {
      env: childEnv,
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', (err) => {
      console.error(`[oscillo] Failed to launch "${cmdArgs[0]}": ${err.message}`);
      resolve(127);
    });
    child.on('exit', (code) => {
      resolve(code ?? 0);
    });
  });

  const analysis = inst.store.analyze();
  if (isCassetteOut && recordFile) {
    const cassette = exportCassette(inst.store.list(), { name: path.basename(recordFile) });
    await saveCassette(recordFile, cassette);
    console.error(`[oscillo] Saved ${cassette.entries.length} traces to ${recordFile}`);
  }
  printSummaryBanner('Oscillo Session Summary', analysis.summary, console.error);
  await inst.close();
  process.exit(exitCode);
}

async function cmdXray(args: string[]): Promise<void> {
  const filePath = args.find((a) => !a.startsWith('-'));
  if (!filePath) {
    console.error('Error: missing input file. Usage: oscillo xray <cassette.json|trace.jsonl>');
    process.exit(1);
  }
  const jsonOut = hasFlag(args, '--json');
  const htmlOut = getFlag(args, '--html');
  const minHitRateStr = getFlag(args, '--min-hit-rate');
  const minHitRate = minHitRateStr !== undefined ? Number(minHitRateStr) : undefined;

  const traces = await loadTracesFromFile(filePath);
  const { diagnoses, summary } = analyzeSessionCache(traces);

  if (htmlOut) {
    const html = renderXRayHtmlReport(traces, summary, diagnoses);
    await fs.mkdir(path.dirname(path.resolve(htmlOut)), { recursive: true });
    await fs.writeFile(htmlOut, html, 'utf8');
    if (!jsonOut) console.log(`Wrote HTML X-Ray report to ${htmlOut}`);
  }

  if (jsonOut) {
    console.log(JSON.stringify({ file: filePath, summary, diagnoses }, null, 2));
  } else {
    printSummaryBanner(`Oscillo Cache X-Ray: ${path.basename(filePath)}`, summary);
    console.log('');
    for (const tr of traces) {
      const d = diagnoses[tr.id];
      if (!d) continue;
      const tag =
        d.status === 'hit'
          ? `HIT ${(d.reportedCacheHitRate * 100 || d.prefixMatchRatio * 100).toFixed(0)}%`
          : d.status === 'first'
            ? 'BASE'
            : d.rootCause;
      console.log(`  [${tag}] ${tr.id} · ${tr.model} · ${d.summary}`);
      if (d.divergence) {
        console.log(`      ${d.divergence.section}:${d.divergence.line}  - ${d.divergence.beforeSnippet}`);
        console.log(`      ${' '.repeat(String(d.divergence.section).length + String(d.divergence.line).length + 1)}  + ${d.divergence.afterSnippet}`);
      }
      if (d.estimatedWastedUsd > 0) {
        console.log(`      wasted: ${formatUsd(d.estimatedWastedUsd)} · fix: ${d.advice}`);
      }
    }
    console.log('');
  }

  if (minHitRate !== undefined && Number.isFinite(minHitRate)) {
    if (summary.avgCacheHitRate < minHitRate) {
      console.error(
        `Cache X-Ray gate failed: avg hit rate ${(summary.avgCacheHitRate * 100).toFixed(1)}% < ${(minHitRate * 100).toFixed(1)}%`,
      );
      process.exit(1);
    }
  }
}

function checkPortAvailable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, host);
  });
}

async function checkOllama(): Promise<{ reachable: boolean; models: string[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300);
  try {
    const resp = await fetch('http://127.0.0.1:11434/api/tags', { signal: controller.signal });
    if (!resp.ok) return { reachable: false, models: [] };
    const data = (await resp.json()) as { models?: Array<{ name?: string }> };
    const models = Array.isArray(data.models)
      ? data.models.map((m) => String(m.name ?? '')).filter(Boolean).slice(0, 8)
      : [];
    return { reachable: true, models };
  } catch {
    return { reachable: false, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

async function cmdDoctor(args: string[]): Promise<void> {
  const port = Number(getFlag(args, '--port') ?? 4310);
  const host = getFlag(args, '--host') ?? '127.0.0.1';
  const jsonOut = hasFlag(args, '--json');

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeOk = Number.isFinite(nodeMajor) && nodeMajor >= 20;
  const portFree = await checkPortAvailable(host, port);
  const ollama = await checkOllama();

  const envVars = {
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL ?? null,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? null,
    GEMINI_BASE_URL: process.env.GEMINI_BASE_URL ?? null,
    OLLAMA_HOST: process.env.OLLAMA_HOST ?? null,
  };

  const report = {
    ok: nodeOk,
    version: VERSION,
    node: { version: process.version, ok: nodeOk, required: '>=20' },
    port: { host, port, free: portFree },
    env: envVars,
    ollama,
    nextSteps: [
      `oscillo demo --port ${port} --open`,
      `oscillo start --port ${port} --stabilize-cache`,
      `oscillo env --port ${port}`,
    ],
  };

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`\n─── Oscillo Doctor v${VERSION} ───`);
  console.log(`  [${nodeOk ? 'PASS' : 'FAIL'}] Node.js ${process.version} (requires >=20)`);
  console.log(`  [${portFree ? 'PASS' : 'WARN'}] Port ${host}:${port} ${portFree ? 'is available' : 'is already in use'}`);
  console.log(`  [${ollama.reachable ? 'PASS' : 'INFO'}] Local Ollama (127.0.0.1:11434) ${ollama.reachable ? `reachable (${ollama.models.length} models)` : 'not detected'}`);
  console.log('  [INFO] Proxy environment variables:');
  for (const [k, v] of Object.entries(envVars)) {
    console.log(`         ${k} = ${v ?? '(unset)'}`);
  }
  console.log('\n  Quick start:');
  for (const step of report.nextSteps) {
    console.log(`    ${step}`);
  }
  console.log('');
}

function cmdEnv(args: string[]): void {
  const port = Number(getFlag(args, '--port') ?? 4310);
  const host = getFlag(args, '--host') ?? '127.0.0.1';
  const shell = getFlag(args, '--shell') ?? (process.platform === 'win32' ? 'pwsh' : 'bash');
  const base = `http://${host}:${port}`;

  if (shell === 'pwsh' || shell === 'powershell') {
    console.log(`$env:OPENAI_BASE_URL="${base}/v1"`);
    console.log(`$env:ANTHROPIC_BASE_URL="${base}"`);
    console.log(`$env:GEMINI_BASE_URL="${base}"`);
    console.log(`$env:OLLAMA_HOST="${base}"`);
  } else {
    console.log(`export OPENAI_BASE_URL="${base}/v1"`);
    console.log(`export ANTHROPIC_BASE_URL="${base}"`);
    console.log(`export GEMINI_BASE_URL="${base}"`);
    console.log(`export OLLAMA_HOST="${base}"`);
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || hasFlag(argv, '-h') || hasFlag(argv, '--help')) {
    printHelp();
    return;
  }
  if (hasFlag(argv, '-v') || hasFlag(argv, '--version')) {
    console.log(VERSION);
    return;
  }

  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'start':
      await cmdStart(rest, false);
      break;
    case 'demo':
      await cmdStart(rest, true);
      break;
    case 'mock':
      await cmdMock(rest);
      break;
    case 'wrap':
      await cmdWrap(rest);
      break;
    case 'xray':
      await cmdXray(rest);
      break;
    case 'doctor':
      await cmdDoctor(rest);
      break;
    case 'env':
      cmdEnv(rest);
      break;
    default:
      console.error(`Unknown command: ${cmd}\nRun "oscillo --help" for usage.`);
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[oscillo] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
