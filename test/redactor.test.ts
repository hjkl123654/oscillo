import { describe, expect, it } from 'vitest';
import {
  redactDeep,
  redactHeaders,
  redactInlineSecrets,
  redactSecret,
  redactUrl,
} from '../src/core/redactor.js';

describe('redactor', () => {
  it('masks authorization and API key headers while preserving safe headers', () => {
    const out = redactHeaders({
      Authorization: 'Bearer sk-proj-1234567890abcdef1234',
      'X-API-Key': 'sk-ant-api03-abcdefghijklmnop9999',
      'x-goog-api-key': 'AIzaSyDummyKeyValue1234567890',
      'Content-Type': 'application/json',
      'Anthropic-Version': '2023-06-01',
    });

    expect(out.authorization).toContain('Bearer sk-proj-');
    expect(out.authorization).not.toContain('1234567890abcdef');
    expect(out['x-api-key']).toContain('sk-ant-...');
    expect(out['x-api-key']).not.toContain('abcdefghijklmnop');
    expect(out['x-goog-api-key']).not.toContain('DummyKeyValue');
    expect(out['content-type']).toBe('application/json');
    expect(out['anthropic-version']).toBe('2023-06-01');
  });

  it('redacts short secrets completely', () => {
    expect(redactSecret('short')).toBe('***REDACTED***');
    expect(redactSecret('')).toBe('');
  });

  it('redacts sensitive URL query parameters', () => {
    const clean = redactUrl(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=AIzaSecret123456&alt=sse',
    );
    expect(clean).toContain('key=***REDACTED***');
    expect(clean).toContain('alt=sse');
    expect(clean).not.toContain('AIzaSecret123456');
  });

  it('redacts inline secrets in strings and nested objects', () => {
    const text = 'token=ghp_1234567890abcdefghij key=sk-ant-1234567890abcdef aws=AKIAIOSFODNN7EXAMPLE';
    const masked = redactInlineSecrets(text);
    expect(masked).not.toContain('ghp_1234567890abcdefghij');
    expect(masked).not.toContain('sk-ant-1234567890abcdef');
    expect(masked).not.toContain('AKIAIOSFODNN7EXAMPLE');

    const obj = redactDeep({
      nested: {
        authorization: 'Bearer sk-proj-verysecretvalue123456789',
        note: 'Found sk-1234567890abcdefghijkl in log',
      },
    });
    expect(obj.nested.authorization).not.toContain('verysecretvalue');
    expect(obj.nested.note).not.toContain('1234567890abcdefghijkl');
  });
});
