import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CassetteReplayer,
  exportCassette,
  loadCassette,
  saveCassette,
} from '../src/core/cassette.js';
import { createDemoTraces } from '../src/core/demo-fixtures.js';

describe('cassette record & replay', () => {
  it('exports redacted CassetteV1, persists to disk, and reloads cleanly', async () => {
    const traces = createDemoTraces();
    traces[0].requestHeaders.authorization = 'Bearer sk-proj-supersecret1234567890';
    traces[0].rawRequest = {
      ...(traces[0].rawRequest as Record<string, unknown>),
      metadata: { note: 'leaked sk-ant-secretvalue1234567890' },
    };

    const cassette = exportCassette(traces.slice(0, 2), { name: 'test-cassette' });
    expect(cassette.version).toBe(1);
    expect(cassette.entries).toHaveLength(2);
    expect(JSON.stringify(cassette)).not.toContain('supersecret1234567890');
    expect(JSON.stringify(cassette)).not.toContain('secretvalue1234567890');

    const tmpFile = path.join(os.tmpdir(), `oscillo-test-${Date.now()}.oscillo.json`);
    await saveCassette(tmpFile, cassette);
    const loaded = await loadCassette(tmpFile);
    await fs.unlink(tmpFile);

    expect(loaded.entries).toHaveLength(2);
  });

  it('matches in hash, sequential, and last-user modes and reports 599 drift in strict mode', () => {
    const traces = createDemoTraces().slice(0, 2);
    const cassette = exportCassette(traces);

    const hashReplayer = new CassetteReplayer(cassette, { mode: 'hash', strict: true });
    const exactMatch = hashReplayer.match('anthropic', JSON.stringify(traces[0].rawRequest));
    expect(exactMatch.matched).toBe(true);
    expect(exactMatch.entry?.id).toBe(traces[0].id);

    const drift = hashReplayer.match('anthropic', JSON.stringify({ model: 'claude-sonnet-4-20250514', messages: [{ role: 'user', content: 'unseen prompt' }] }));
    expect(drift.matched).toBe(false);
    expect(drift.drift?.status).toBe(599);

    const seqReplayer = new CassetteReplayer(cassette, { mode: 'sequential', strict: true });
    expect(seqReplayer.match('anthropic', '{}').entry?.id).toBe(traces[0].id);
    expect(seqReplayer.match('anthropic', '{}').entry?.id).toBe(traces[1].id);
    expect(seqReplayer.match('anthropic', '{}').matched).toBe(false);

    const lastUserReplayer = new CassetteReplayer(cassette, { mode: 'last-user', strict: true });
    const matched = lastUserReplayer.match(
      'anthropic',
      JSON.stringify({ messages: [{ role: 'user', content: 'Great — now run Turn 2 with the exact same tools and system prompt.' }] }),
    );
    expect(matched.matched).toBe(true);
    expect(matched.entry?.id).toBe(traces[1].id);
  });

  it('synthesizes SSE chunks for recorded JSON responses', () => {
    const cassette = exportCassette(createDemoTraces().slice(0, 1));
    const replayer = new CassetteReplayer(cassette);
    const chunks = replayer.buildSseChunks(cassette.entries[0]);
    const joined = chunks.map((c) => c.data).join('');
    expect(joined).toContain('message_start');
    expect(joined).toContain('text_delta');
    expect(joined).toContain('message_stop');
  });
});
