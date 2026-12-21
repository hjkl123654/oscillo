import { describe, expect, it } from 'vitest';
import {
  defaultStabilizerConfig,
  sanitizeStabilizerConfig,
  stabilizeRequestBody,
} from '../src/core/stabilizer.js';

describe('prompt cache stabilizer', () => {
  it('passes through unchanged when disabled', () => {
    const raw = JSON.stringify({ tools: [{ name: 'z' }, { name: 'a' }] });
    const res = stabilizeRequestBody('anthropic', raw, defaultStabilizerConfig());
    expect(res.changed).toBe(false);
    expect(res.applied).toHaveLength(0);
    expect(res.body).toBe(raw);
  });

  it('sorts tools alphabetically for OpenAI, Anthropic, and Gemini', () => {
    const cfg = sanitizeStabilizerConfig({ enabled: true, sortTools: true, injectAnthropicCacheControl: false });

    const oai = stabilizeRequestBody(
      'openai',
      JSON.stringify({
        model: 'gpt-4.1',
        tools: [
          { type: 'function', function: { name: 'zeta' } },
          { type: 'function', function: { name: 'alpha' } },
        ],
      }),
      cfg,
    );
    expect(oai.changed).toBe(true);
    expect(oai.applied).toEqual(['sort_tools']);
    expect(JSON.parse(oai.body).tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(['alpha', 'zeta']);

    const anth = stabilizeRequestBody(
      'anthropic',
      JSON.stringify({
        model: 'claude-sonnet-4',
        tools: [{ name: 'postgres_query' }, { name: 'github_search' }],
      }),
      cfg,
    );
    expect(anth.changed).toBe(true);
    expect(JSON.parse(anth.body).tools.map((t: { name: string }) => t.name)).toEqual(['github_search', 'postgres_query']);

    const gem = stabilizeRequestBody(
      'gemini',
      JSON.stringify({
        tools: [{ functionDeclarations: [{ name: 'z_fn' }, { name: 'a_fn' }] }],
      }),
      cfg,
    );
    expect(gem.changed).toBe(true);
    expect(JSON.parse(gem.body).tools[0].functionDeclarations.map((d: { name: string }) => d.name)).toEqual(['a_fn', 'z_fn']);
  });

  it('injects Anthropic cache_control breakpoint only when missing and above min token threshold', () => {
    const cfg = sanitizeStabilizerConfig({
      enabled: true,
      sortTools: false,
      injectAnthropicCacheControl: true,
      minTokensForBreakpoint: 100,
    });

    const shortSys = stabilizeRequestBody(
      'anthropic',
      JSON.stringify({ model: 'claude-sonnet-4', system: 'Short prompt', messages: [] }),
      cfg,
    );
    expect(shortSys.changed).toBe(false);

    const longPrompt = 'deterministic engineering instruction '.repeat(30);
    const injected = stabilizeRequestBody(
      'anthropic',
      JSON.stringify({ model: 'claude-sonnet-4', system: longPrompt, messages: [] }),
      cfg,
    );
    expect(injected.changed).toBe(true);
    expect(injected.applied).toContain('inject_anthropic_cache_control');
    const parsed = JSON.parse(injected.body);
    expect(Array.isArray(parsed.system)).toBe(true);
    expect(parsed.system[0].cache_control).toEqual({ type: 'ephemeral' });

    const alreadyCached = stabilizeRequestBody(
      'anthropic',
      JSON.stringify({
        model: 'claude-sonnet-4',
        system: [{ type: 'text', text: longPrompt, cache_control: { type: 'ephemeral' } }],
        messages: [],
      }),
      cfg,
    );
    expect(alreadyCached.changed).toBe(false);
  });
});
