import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportCassette } from '../src/core/cassette.js';
import { createOscilloServer, type OscilloServerInstance } from '../src/core/server.js';
import { createMockServer } from '../src/test-helper.js';

describe('server integration', () => {
  let upstream: http.Server;
  let upstreamUrl = '';
  let proxy: OscilloServerInstance;

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          stream?: boolean;
          model?: string;
          tools?: Array<{ function?: { name?: string }; name?: string }>;
        };
        if (body.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: 'Stream ' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 80 } } })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl_up_1',
              model: body.model || 'gpt-4.1',
              receivedToolOrder: (body.tools || []).map((t) => t.function?.name || t.name || ''),
              choices: [{ index: 0, message: { role: 'assistant', content: 'Non-stream OK' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 50, completion_tokens: 6 },
            }),
          );
        }
      });
    });

    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const addr = upstream.address() as { port: number };
    upstreamUrl = `http://127.0.0.1:${addr.port}`;

    proxy = await createOscilloServer({
      host: '127.0.0.1',
      port: 0,
      defaultUpstream: upstreamUrl,
    });
  });

  afterAll(async () => {
    await proxy.close();
    await new Promise<void>((r) => upstream.close(() => r()));
  });

  it('proxies non-streaming & SSE streaming calls and redacts secrets', async () => {
    const r1 = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer sk-proj-topsecretvalue999999',
      },
      body: JSON.stringify({ model: 'gpt-4.1', stream: false, messages: [{ role: 'user', content: 'ping' }] }),
    });
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as { choices: Array<{ message: { content: string } }> };
    expect(j1.choices[0].message.content).toBe('Non-stream OK');

    const r2 = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer sk-proj-topsecretvalue999999',
      },
      body: JSON.stringify({ model: 'gpt-4.1', stream: true, messages: [{ role: 'user', content: 'stream ping' }] }),
    });
    expect(r2.status).toBe(200);
    const sseText = await r2.text();
    expect(sseText).toContain('Stream ');
    expect(sseText).toContain('[DONE]');

    const tracesResp = (await (await fetch(`${proxy.url}/_oscillo/api/traces`)).json()) as {
      traces: Array<{ assistantText: string; requestHeaders: Record<string, string> }>;
    };
    expect(tracesResp.traces.length).toBeGreaterThanOrEqual(2);
    expect(tracesResp.traces[1].assistantText).toBe('Stream OK');
    expect(JSON.stringify(tracesResp)).not.toContain('topsecretvalue999999');
  });

  it('enforces Chaos 429 injection and recovers when disabled', async () => {
    proxy.setChaos({ enabled: true, rateLimit429Rate: 1 });
    const blocked = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4.1', messages: [{ role: 'user', content: 'chaos test' }] }),
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('2');

    proxy.setChaos({ enabled: false, rateLimit429Rate: 0 });
    const ok = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4.1', stream: false, messages: [{ role: 'user', content: 'recovered' }] }),
    });
    expect(ok.status).toBe(200);
  });

  it('blocks non-loopback Host and cross-origin mutating requests', async () => {
    const badHost = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: proxy.port,
          path: '/_oscillo/api/status',
          headers: { host: 'evil.example.com' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(badHost).toBe(403);

    const badOrigin = await fetch(`${proxy.url}/_oscillo/api/chaos`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://attacker.example',
      },
      body: JSON.stringify({ enabled: true }),
    });
    expect(badOrigin.status).toBe(403);
  });

  it('exports a cassette and serves deterministic offline responses via createMockServer', async () => {
    const cassette = exportCassette(proxy.store.list().filter((t) => t.status === 200));
    const mock = await createMockServer(cassette, { match: 'hash', strict: true });
    try {
      const hit = await fetch(`${mock.openaiBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-4.1', stream: false, messages: [{ role: 'user', content: 'ping' }] }),
      });
      expect(hit.status).toBe(200);
      expect(hit.headers.get('x-oscillo-mock')).toBe('hit');

      const miss = await fetch(`${mock.openaiBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-4.1', stream: false, messages: [{ role: 'user', content: 'never-seen' }] }),
      });
      expect(miss.status).toBe(599);
    } finally {
      await mock.close();
    }
  });

  it('stabilizes in-flight tool order when stabilizer is enabled', async () => {
    const stabResp = await fetch(`${proxy.url}/_oscillo/api/stabilizer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, sortTools: true }),
    });
    expect(stabResp.status).toBe(200);

    try {
      const resp = await fetch(`${proxy.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4.1',
          stream: false,
          messages: [{ role: 'user', content: 'sort test' }],
          tools: [
            { type: 'function', function: { name: 'zeta_tool' } },
            { type: 'function', function: { name: 'alpha_tool' } },
          ],
        }),
      });
      expect(resp.status).toBe(200);
      expect(resp.headers.get('x-oscillo-stabilized')).toContain('sort_tools');
      const data = (await resp.json()) as { receivedToolOrder: string[] };
      expect(data.receivedToolOrder).toEqual(['alpha_tool', 'zeta_tool']);
    } finally {
      proxy.setStabilizer({ enabled: false });
    }
  });
});
