import type { CassetteMatchMode, CassetteV1 } from './types.js';
import { createOscilloServer, type OscilloServerInstance } from './core/server.js';

export interface MockServerOptions {
  port?: number;
  host?: string;
  match?: CassetteMatchMode;
  strict?: boolean;
  speed?: 'fast' | 'realtime';
}

export interface MockServerHandle {
  url: string;
  openaiBaseUrl: string;
  anthropicBaseUrl: string;
  geminiBaseUrl: string;
  ollamaHost: string;
  instance: OscilloServerInstance;
  close(): Promise<void>;
}

/**
 * 5-line CI test helper: spin up a deterministic offline LLM mock server
 * backed by an Oscillo `.oscillo.json` cassette on an ephemeral loopback port.
 *
 * ```ts
 * import { createMockServer } from 'oscillo/test';
 * const mock = await createMockServer('./cassettes/agent.oscillo.json');
 * // point OpenAI/Anthropic SDK baseURL to mock.openaiBaseUrl / mock.anthropicBaseUrl
 * await mock.close();
 * ```
 */
export async function createMockServer(
  cassettePathOrObject: string | CassetteV1,
  options: MockServerOptions = {},
): Promise<MockServerHandle> {
  const instance = await createOscilloServer({
    host: options.host ?? '127.0.0.1',
    port: options.port ?? 0,
    mockCassette: cassettePathOrObject,
    mockMatchMode: options.match ?? 'hash',
    mockStrict: options.strict ?? true,
    mockSpeed: options.speed ?? 'fast',
  });

  return {
    url: instance.url,
    openaiBaseUrl: `${instance.url}/v1`,
    anthropicBaseUrl: instance.url,
    geminiBaseUrl: instance.url,
    ollamaHost: instance.url,
    instance,
    close: () => instance.close(),
  };
}
