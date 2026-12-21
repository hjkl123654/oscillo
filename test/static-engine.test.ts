import { describe, expect, it } from 'vitest';
// @ts-expect-error zero-build browser ESM module
import { createStaticPlayground } from '../web/static-engine.js';

describe('static browser playground engine', () => {
  it('serves initial status, 6 demo traces, and accurate X-Ray diagnoses', async () => {
    const pg = createStaticPlayground();
    const status = await pg.request('/_oscillo/api/status');
    expect(status.ok).toBe(true);
    expect(status.playgroundMode).toBe(true);

    const list = await pg.request('/_oscillo/api/traces');
    expect(list.traces).toHaveLength(6);
    expect(list.diagnoses.demo_tr_02.rootCause).toBe('CACHE_HIT');
    expect(list.diagnoses.demo_tr_03.rootCause).toBe('VOLATILE_TIMESTAMP');
    expect(list.diagnoses.demo_tr_04.rootCause).toBe('TOOL_ORDER_DRIFT');
  });

  it('simulates cache hits cleanly, busts on timestamp/tool drift, auto-stabilizes tool order, injects chaos 429, replays, and exports cassette', async () => {
    const pg = createStaticPlayground();

    // Cache-hit simulation right after demo_tr_04 must preserve prefix and report CACHE_HIT!
    const simHit = await pg.request('/_oscillo/api/demo/simulate', {
      method: 'POST',
      body: JSON.stringify({ scenario: 'cache-hit' }),
    });
    expect(simHit.status).toBe(200);
    const afterHit = await pg.request('/_oscillo/api/xray');
    expect(afterHit.diagnoses[simHit.trace.id].rootCause).toBe('CACHE_HIT');

    // Timestamp bust simulation
    const simTs = await pg.request('/_oscillo/api/demo/simulate', {
      method: 'POST',
      body: JSON.stringify({ scenario: 'timestamp-bust' }),
    });
    expect(simTs.status).toBe(200);
    expect(simTs.trace.usage.cacheReadTokens).toBe(0);

    // Enable Auto-Stabilizer -> tool-order-bust sorts tools alphabetically
    await pg.request('/_oscillo/api/stabilizer', {
      method: 'POST',
      body: JSON.stringify({ enabled: true, sortTools: true }),
    });
    const simStab = await pg.request('/_oscillo/api/demo/simulate', {
      method: 'POST',
      body: JSON.stringify({ scenario: 'tool-order-bust' }),
    });
    expect(simStab.trace.stabilizationsApplied).toContain('sort_tools');

    // Replay diff
    const replay = await pg.request('/_oscillo/api/replay/demo_tr_02', {
      method: 'POST',
      body: JSON.stringify({ model: 'claude-sonnet-4-20250514', systemPrompt: 'Updated' }),
    });
    expect(replay.originalTraceId).toBe('demo_tr_02');
    expect(replay.textDiff.length).toBeGreaterThan(0);

    // Chaos 429
    await pg.request('/_oscillo/api/chaos', {
      method: 'POST',
      body: JSON.stringify({ enabled: true, rateLimit429Rate: 1 }),
    });
    const chaosRes = await pg.request('/_oscillo/api/demo/simulate', {
      method: 'POST',
      body: JSON.stringify({ scenario: 'cache-hit' }),
    });
    expect(chaosRes.status).toBe(429);

    // Export cassette
    const cassette = await pg.request('/_oscillo/api/cassette/export', { method: 'POST', body: '{}' });
    expect(cassette.version).toBe(1);
    expect(cassette.entries.length).toBe(11);
  });
});
