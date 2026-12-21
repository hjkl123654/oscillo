import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMockServer, type MockServerHandle } from 'oscillo/test';

describe('agent CI test with Oscillo cassette', () => {
  let mock: MockServerHandle;

  beforeAll(async () => {
    mock = await createMockServer('./examples/demo-cassette.oscillo.json', {
      match: 'last-user',
      strict: true,
    });
  });

  afterAll(async () => {
    await mock.close();
  });

  it('replays recorded Anthropic response offline at $0 cost', async () => {
    const resp = await fetch(`${mock.anthropicBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        stream: false,
        messages: [
          { role: 'user', content: 'Audit our prompt prefix and explain how tool schemas impact token caching.' },
        ],
      }),
    });

    expect(resp.status).toBe(200);
    expect(resp.headers.get('x-oscillo-mock')).toBe('hit');
  });
});
