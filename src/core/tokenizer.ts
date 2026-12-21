const CJK_REGEX = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/g;
const JSON_PUNCT_REGEX = /[{}[\]:,"]/g;

/**
 * Fast deterministic zero-dependency token estimator.
 * Approximates ASCII text at ~4 chars/token, CJK characters at ~1.5 chars/token,
 * and adds modest overhead for JSON structural punctuation.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_REGEX);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const punctMatches = text.match(JSON_PUNCT_REGEX);
  const punctCount = punctMatches ? punctMatches.length : 0;
  const remainingChars = Math.max(0, text.length - cjkCount - punctCount);

  const tokens = remainingChars / 4 + cjkCount / 1.5 + punctCount * 0.45;
  return Math.max(1, Math.ceil(tokens));
}

export function estimateJsonTokens(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'string') return estimateTokens(value);
  try {
    return estimateTokens(JSON.stringify(value));
  } catch {
    return 0;
  }
}
