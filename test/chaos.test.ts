import { describe, expect, it } from 'vitest';
import {
  buildProviderErrorPayload,
  defaultChaosConfig,
  evaluateChaos,
  maybeCorruptToolJson,
  sanitizeChaosConfig,
} from '../src/core/chaos.js';

describe('chaos engine', () => {
  it('injects provider-specific 429/529/500 error payloads', () => {
    const anth = buildProviderErrorPayload('anthropic', 529, 'Overloaded');
    expect(JSON.parse(anth.body).error.type).toBe('overloaded_error');

    const oai = buildProviderErrorPayload('openai', 429, 'Too many requests');
    expect(oai.headers['retry-after']).toBe('2');
    expect(JSON.parse(oai.body).error.code).toBe('rate_limit_exceeded');

    const gem = buildProviderErrorPayload('gemini', 429, 'Quota');
    expect(JSON.parse(gem.body).error.status).toBe('RESOURCE_EXHAUSTED');
  });

  it('respects model/path scoping and deterministic RNG', () => {
    const cfg = sanitizeChaosConfig({
      enabled: true,
      rateLimit429Rate: 0.5,
      modelPattern: 'claude',
      latencyMs: 120,
    }, defaultChaosConfig());

    const hit = evaluateChaos(cfg, {
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      path: '/v1/messages',
      requestIndex: 1,
      rng: () => 0.1,
    });
    expect(hit.shortCircuit?.status).toBe(429);
    expect(hit.latencyMs).toBe(120);

    const skipped = evaluateChaos(cfg, {
      provider: 'openai',
      model: 'gpt-4.1',
      path: '/v1/chat/completions',
      requestIndex: 2,
      rng: () => 0.01,
    });
    expect(skipped.shortCircuit).toBeNull();
    expect(skipped.applied).toHaveLength(0);
  });

  it('corrupts tool JSON arguments for resilience testing', () => {
    const oaiBody = JSON.stringify({
      choices: [{ message: { tool_calls: [{ function: { name: 'calc', arguments: '{"x":1}' } }] } }],
    });
    const brokenOai = JSON.parse(maybeCorruptToolJson(oaiBody, 'openai'));
    expect(() => JSON.parse(brokenOai.choices[0].message.tool_calls[0].function.arguments)).toThrow();

    const anthBody = JSON.stringify({
      content: [{ type: 'tool_use', id: '1', name: 'calc', input: { x: 1 } }],
    });
    const brokenAnth = JSON.parse(maybeCorruptToolJson(anthBody, 'anthropic'));
    expect(String(brokenAnth.content[0].input)).toContain('broken');
  });
});
