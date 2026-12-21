const SENSITIVE_HEADERS = new Set([
  'authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'cookie',
  'set-cookie',
  'proxy-authorization',
  'x-auth-token',
]);

const SENSITIVE_QUERY_KEYS = new Set([
  'key',
  'api_key',
  'apikey',
  'token',
  'access_token',
  'auth',
]);

const INLINE_SECRET_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bsk-ant-[a-zA-Z0-9_-]{12,}\b/g, label: 'sk-ant-***REDACTED***' },
  { pattern: /\bsk-proj-[a-zA-Z0-9_-]{12,}\b/g, label: 'sk-proj-***REDACTED***' },
  { pattern: /\bsk-[a-zA-Z0-9_-]{16,}\b/g, label: 'sk-***REDACTED***' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, label: 'ghp_***REDACTED***' },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, label: 'AIza***REDACTED***' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, label: 'AKIA***REDACTED***' },
  { pattern: /\bBearer\s+[A-Za-z0-9._\-+/=]{16,}\b/gi, label: 'Bearer ***REDACTED***' },
  { pattern: /\b(xox[baprs]-[A-Za-z0-9-]{16,})\b/g, label: 'xox-***REDACTED***' },
];

export function redactSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';

  const bearerMatch = /^Bearer\s+(.+)$/i.exec(trimmed);
  if (bearerMatch) {
    return `Bearer ${redactTokenBody(bearerMatch[1].trim())}`;
  }

  return redactTokenBody(trimmed);
}

function redactTokenBody(token: string): string {
  if (token.length <= 10) {
    return '***REDACTED***';
  }
  const prefixLen = token.startsWith('sk-ant-') ? 7 : token.startsWith('sk-proj-') ? 8 : 4;
  const suffixLen = 4;
  if (token.length <= prefixLen + suffixLen + 4) {
    return '***REDACTED***';
  }
  return `${token.slice(0, prefixLen)}...${token.slice(-suffixLen)}`;
}

export function redactHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    if (rawVal === undefined) continue;
    const key = rawKey.toLowerCase();
    const joined = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal);
    if (SENSITIVE_HEADERS.has(key)) {
      out[key] = redactSecret(joined);
    } else {
      out[key] = joined;
    }
  }
  return out;
}

export function redactUrl(rawUrl: string): string {
  try {
    const isAbsolute = /^https?:\/\//i.test(rawUrl);
    const parsed = new URL(rawUrl, isAbsolute ? undefined : 'http://localhost');
    let changed = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, '***REDACTED***');
        changed = true;
      }
    }
    if (!changed) return rawUrl;
    if (isAbsolute) return parsed.toString();
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return rawUrl.replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&]+/gi, '$1***REDACTED***');
  }
}

export function redactInlineSecrets(text: string): string {
  let result = text;
  for (const { pattern, label } of INLINE_SECRET_PATTERNS) {
    result = result.replace(pattern, label);
  }
  return result;
}

export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return redactInlineSecrets(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item)) as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_HEADERS.has(k.toLowerCase()) && typeof v === 'string') {
        out[k] = redactSecret(v);
      } else {
        out[k] = redactDeep(v);
      }
    }
    return out as T;
  }
  return value;
}
