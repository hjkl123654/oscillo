export type Provider = 'anthropic' | 'openai' | 'gemini' | 'ollama' | 'custom';

export interface NormalizedMessage {
  role: string;
  content: string;
  toolCallId?: string;
  name?: string;
  hasCacheControl?: boolean;
}

export interface NormalizedTool {
  name: string;
  description?: string;
  schema: unknown;
  raw?: unknown;
  hasCacheControl?: boolean;
}

export interface NormalizedToolCall {
  id?: string;
  name: string;
  arguments: string;
}

export interface TokenBreakdown {
  system: number;
  tools: number;
  history: number;
  lastUser: number;
  output: number;
  thinking: number;
  cachedRead: number;
  cachedWrite: number;
}

export interface UsageMetrics {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens?: number;
  estimatedInput: boolean;
  estimatedOutput: boolean;
  costUsd: number;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
  cacheSavedUsd: number;
}

export interface StreamChunkPoint {
  index: number;
  elapsedMs: number;
  deltaTokens: number;
  cumulativeTokens: number;
  kind: 'text' | 'thinking' | 'tool' | 'meta';
  raw?: string;
}

export interface TraceRecord {
  id: string;
  sessionId: string;
  timestamp: string;
  provider: Provider;
  method: string;
  path: string;
  upstreamUrl: string;
  model: string;
  stream: boolean;
  status: number;
  ttftMs: number | null;
  durationMs: number;
  tokensPerSec: number | null;
  systemPrompt: string;
  messages: NormalizedMessage[];
  tools: NormalizedTool[];
  hasCacheControl: boolean;
  assistantText: string;
  thinkingText: string;
  toolCalls: NormalizedToolCall[];
  finishReason: string | null;
  usage: UsageMetrics;
  tokenBreakdown: TokenBreakdown;
  chunks: StreamChunkPoint[];
  chaosApplied: string[];
  stabilizationsApplied?: string[];
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  rawRequest: unknown;
  rawResponse: unknown;
  rawSseEvents?: string[];
  error: string | null;
  isMock?: boolean;
  isReplay?: boolean;
  replayOf?: string;
}

export type CacheRootCause =
  | 'CACHE_HIT'
  | 'FIRST_TURN'
  | 'VOLATILE_TIMESTAMP'
  | 'NON_DETERMINISTIC_ID'
  | 'TOOL_ORDER_DRIFT'
  | 'TOOL_SCHEMA_MUTATION'
  | 'MISSING_CACHE_BREAKPOINT'
  | 'SYSTEM_PROMPT_EDIT'
  | 'HISTORY_REWRITE'
  | 'MODEL_CHANGED'
  | 'UNKNOWN_DIVERGENCE';

export interface CacheDivergence {
  section: 'tools' | 'system' | 'messages' | 'model';
  line: number;
  charOffset: number;
  beforeSnippet: string;
  afterSnippet: string;
}

export interface CacheDiagnosis {
  traceId: string;
  previousTraceId: string | null;
  status: 'hit' | 'partial' | 'miss' | 'first';
  reportedCacheHitRate: number;
  prefixMatchRatio: number;
  prefixMatchChars: number;
  totalComparableChars: number;
  rootCause: CacheRootCause;
  summary: string;
  advice: string;
  estimatedWastedUsd: number;
  estimatedSavedUsd: number;
  divergence: CacheDivergence | null;
}

export interface SessionCacheSummary {
  totalTurns: number;
  comparableTurns: number;
  cacheHitTurns: number;
  cacheBustTurns: number;
  partialTurns: number;
  avgCacheHitRate: number;
  totalWastedUsd: number;
  totalSavedUsd: number;
  totalCostUsd: number;
  totalTokens: number;
  topCauses: Array<{ cause: CacheRootCause; count: number }>;
}

export interface ChaosConfig {
  enabled: boolean;
  rateLimit429Rate: number;
  serverError500Rate: number;
  overloaded529Rate: number;
  latencyMs: number;
  chunkDelayMs: number;
  truncateStreamAtChunk: number | null;
  corruptToolJson: boolean;
  modelPattern: string;
  pathPattern: string;
}

export interface StabilizerConfig {
  enabled: boolean;
  sortTools: boolean;
  injectAnthropicCacheControl: boolean;
  minTokensForBreakpoint: number;
}

export type CassetteMatchMode = 'hash' | 'sequential' | 'last-user';

export interface CassetteEntry {
  id: string;
  fingerprint: string;
  provider: Provider;
  method: string;
  path: string;
  model: string;
  stream: boolean;
  status: number;
  lastUserText: string;
  responseHeaders: Record<string, string>;
  rawRequest: unknown;
  rawResponse: unknown;
  sseChunks?: Array<{ delayMs: number; data: string }>;
  durationMs: number;
  ttftMs: number | null;
  usage?: UsageMetrics;
  timestamp: string;
}

export interface CassetteV1 {
  version: 1;
  createdAt: string;
  generator: string;
  metadata?: {
    name?: string;
    description?: string;
    sessionId?: string;
    traceCount?: number;
  };
  entries: CassetteEntry[];
}

export interface ReplayOverrides {
  model?: string;
  temperature?: number;
  systemPrompt?: string;
  maxTokens?: number;
  stream?: boolean;
}

export interface ReplayResult {
  originalTraceId: string;
  replayedTrace: TraceRecord;
  textDiff: Array<{ type: 'same' | 'removed' | 'added'; text: string }>;
  latencyDeltaMs: number;
  tokenDelta: number;
  costDeltaUsd: number;
}

export interface CostBreakdown {
  totalUsd: number;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
  cacheSavedUsd: number;
}

export interface ModelPricing {
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
}
