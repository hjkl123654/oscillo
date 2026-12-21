import { describe, expect, it } from 'vitest';
import {
  createSseAssembler,
  detectRoute,
  parseNonStreamResponse,
  parseRequestBody,
} from '../src/core/protocols.js';

describe('protocols', () => {
  it('auto-detects providers by path and prefix routing', () => {
    expect(detectRoute('/v1/messages', { 'anthropic-version': '2023-06-01' }).provider).toBe('anthropic');
    expect(detectRoute('/v1/chat/completions', {}).provider).toBe('openai');
    expect(detectRoute('/v1/responses', {}).provider).toBe('openai');
    expect(detectRoute('/v1beta/models/gemini-2.5-flash:generateContent', {}).provider).toBe('gemini');
    expect(detectRoute('/api/chat', {}).provider).toBe('ollama');

    const prefixed = detectRoute('/anthropic/v1/messages?beta=true', {});
    expect(prefixed.provider).toBe('anthropic');
    expect(prefixed.forwardPath).toBe('/v1/messages?beta=true');
    expect(prefixed.upstreamUrl).toBe('https://api.anthropic.com/v1/messages?beta=true');
  });

  it('parses Anthropic request body with cache_control and tools', () => {
    const parsed = parseRequestBody(
      'anthropic',
      JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        stream: true,
        system: [{ type: 'text', text: 'System rules', cache_control: { type: 'ephemeral' } }],
        tools: [{ name: 'search', description: 'Search code', input_schema: { type: 'object' } }],
        messages: [{ role: 'user', content: 'Hi there' }],
      }),
    );

    expect(parsed.model).toBe('claude-sonnet-4-20250514');
    expect(parsed.stream).toBe(true);
    expect(parsed.hasCacheControl).toBe(true);
    expect(parsed.systemPrompt).toBe('System rules');
    expect(parsed.tools).toHaveLength(1);
    expect(parsed.tools[0].name).toBe('search');
    expect(parsed.tokenBreakdown.system).toBeGreaterThan(0);
  });

  it('reassembles Anthropic SSE stream including thinking and tool_use deltas', () => {
    const asm = createSseAssembler('anthropic', 'claude-sonnet-4-20250514', 500);
    asm.push(
      'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-4-20250514","usage":{"input_tokens":100,"cache_read_input_tokens":900}}}\n\n',
      10,
    );
    asm.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"plan step"}}\n\n',
      25,
    );
    asm.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello "}}\n\n' +
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"world"}}\n\n',
      45,
    );
    asm.push(
      'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tu_1","name":"run_tests"}}\n\n' +
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"filter\\":\\"unit\\"}"}}\n\n',
      70,
    );
    asm.push(
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":42}}\n\n',
      90,
    );

    const fin = asm.finalize();
    expect(fin.assistantText).toBe('Hello world');
    expect(fin.thinkingText).toBe('plan step');
    expect(fin.toolCalls).toEqual([
      { id: 'tu_1', name: 'run_tests', arguments: '{"filter":"unit"}' },
    ]);
    expect(fin.finishReason).toBe('tool_use');
    expect(fin.usage.inputTokens).toBe(100);
    expect(fin.usage.cacheReadTokens).toBe(900);
    expect(fin.usage.outputTokens).toBe(42);
    expect(fin.ttftMs).toBe(25);
  });

  it('reassembles OpenAI Chat Completions and Responses API SSE', () => {
    const asmChat = createSseAssembler('openai', 'gpt-4.1', 200);
    asmChat.push(
      'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"there!","tool_calls":[{"index":0,"id":"c1","function":{"name":"ls","arguments":"{\\"p\\":"}}]},"finish_reason":null}]}\n\n' +
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\".\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":300,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":100}}}\n\n' +
        'data: [DONE]\n\n',
      50,
    );
    const finChat = asmChat.finalize();
    expect(finChat.assistantText).toBe('Hi there!');
    expect(finChat.toolCalls).toEqual([{ id: 'c1', name: 'ls', arguments: '{"p":"."}' }]);
    expect(finChat.usage.cacheReadTokens).toBe(100);
    expect(finChat.usage.inputTokens).toBe(200);

    const asmResp = createSseAssembler('openai', 'gpt-5', 100);
    asmResp.push(
      'data: {"type":"response.output_text.delta","delta":"Resp "}\n\n' +
        'data: {"type":"response.output_text.delta","delta":"OK"}\n\n' +
        'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":500,"output_tokens":12,"input_tokens_details":{"cached_tokens":400}}}}\n\n',
      40,
    );
    const finResp = asmResp.finalize();
    expect(finResp.assistantText).toBe('Resp OK');
    expect(finResp.usage.cacheReadTokens).toBe(400);
    expect(finResp.usage.inputTokens).toBe(100);
  });

  it('parses Gemini and Ollama non-streaming responses', () => {
    const gem = parseNonStreamResponse(
      'gemini',
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Gemini reply' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 800, candidatesTokenCount: 25 },
      }),
      'gemini-2.5-flash',
      500,
    );
    expect(gem.assistantText).toBe('Gemini reply');
    expect(gem.usage.cacheReadTokens).toBe(800);
    expect(gem.usage.inputTokens).toBe(200);

    const oll = parseNonStreamResponse(
      'ollama',
      JSON.stringify({
        model: 'qwen2.5:7b',
        message: { role: 'assistant', content: 'Local reply' },
        done: true,
        prompt_eval_count: 150,
        eval_count: 30,
      }),
      'qwen2.5:7b',
      150,
    );
    expect(oll.assistantText).toBe('Local reply');
    expect(oll.usage.costUsd).toBe(0);
  });
});
