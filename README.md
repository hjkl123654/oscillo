<p align="center">
  <img src="brand/banner.svg" alt="Oscillo — Local-first LLM DevTools &amp; Prompt Cache X-Ray" width="100%">
</p>

<p align="center">
  <a href="https://hjkl123654.github.io/oscillo"><strong>Live Playground</strong></a> ·
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="./docs/LAUNCH_CHECKLIST.md">Launch Checklist</a>
</p>

<p align="center">
  <a href=".github/workflows/ci.yml"><img src="https://github.com/hjkl123654/oscillo/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/dependencies-0-22f3c4.svg?style=flat-square" alt="Zero Runtime Dependencies"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%3E%3D20-4ec8ff.svg?style=flat-square" alt="Node.js >= 20"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-b388ff.svg?style=flat-square" alt="License: MIT"></a>
</p>

<p align="center">
  <strong>Chrome DevTools for LLM APIs &amp; AI agents — zero-code local proxy, Prompt Cache X-Ray diffing, in-flight cache auto-stabilizer, live Chaos Lab, and $0 deterministic CI cassette replay.</strong>
</p>

---

## Try It in 10 Seconds (Zero API Keys)

- **Instant browser playground (no install):** [https://hjkl123654.github.io/oscillo](https://hjkl123654.github.io/oscillo) — full oscilloscope UI, Cache X-Ray diffs, Auto-Stabilizer, and Chaos Lab running 100% client-side.
- **Run locally via GitHub Release (works even without npm publish):**

```bash
# Launch interactive oscilloscope UI with preloaded traces & live streaming simulator
npx -y https://github.com/hjkl123654/oscillo/releases/download/v0.1.0/oscillo-0.1.0.tgz demo --open

# Or diagnose prompt cache busts in the bundled example cassette right in your terminal
npx -y https://github.com/hjkl123654/oscillo/releases/download/v0.1.0/oscillo-0.1.0.tgz xray examples/demo-cassette.oscillo.json

# Or install globally once published to npm
npx oscillo demo --open
```

<p align="center">
  <img src="docs/demo.svg" alt="Oscillo Prompt Cache X-Ray terminal diff" width="840">
</p>

---

## Why Oscillo?

Debugging AI agents feels like flying blind:
- **Prompt cache misses silently multiply bills 5x–10x** when a timestamp, nonce, or reordered MCP tool slips into the prefix.
- **Resilience bugs hide until production** because it is painful to reproduce `429` rate limits, `529` overloads, mid-stream SSE drops, or malformed tool JSON.
- **CI integration tests burn tokens and flake** without deterministic record/replay cassettes.

**Oscillo** unifies all five workflows into a single **zero-runtime-dependency, local-first** TypeScript package:

| Capability | Heavy Observability (`Langfuse`, `Phoenix`) | Single-Purpose Proxies | CLI-Only VCR Tools | **Oscillo** |
|---|:---:|:---:|:---:|:---:|
| Zero-code local proxy (`OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL`) | Requires SDK/DB | Yes | Yes | **Yes (4 providers)** |
| **Prompt Cache X-Ray** (exact line diff + root cause + wasted `$`) | Partial metrics | Rare | No | **Yes (10 root causes)** |
| **In-Flight Cache Auto-Stabilizer** (`--stabilize-cache`) | No | No | No | **Yes (sort tools + breakpoint)** |
| **Live Chaos Lab** (`429`/`529`/`500`, slow stream, truncation, corrupt JSON) | No | No | No | **Yes** |
| **$0 CI Cassette Mock + `oscillo/test` + GitHub Action** | No | No | CLI-only | **Yes (HTTP 599 drift)** |
| Zero runtime dependencies & static browser playground | No | Partial | Partial | **Yes (0 deps)** |

---

## Core Workflows

### 1. Wrap Any Coding Agent or Script (with Optional Auto-Stabilizer)
```bash
# Auto-injects OPENAI_BASE_URL, ANTHROPIC_BASE_URL, GEMINI_BASE_URL, OLLAMA_HOST
# Prints a full Cache X-Ray summary on exit (to stderr, keeping stdout clean for pipes)
npx oscillo wrap --stabilize-cache --record ./session.oscillo.json -- node my-agent.mjs
```

### 2. Live Proxy + Web DevTools UI
```bash
npx oscillo doctor
npx oscillo start --port 4310 --stabilize-cache --open
```
Point any SDK to `http://127.0.0.1:4310`:

| Provider | Base URL / Env Var |
|---|---|
| **OpenAI** (Chat & Responses API) | `OPENAI_BASE_URL=http://127.0.0.1:4310/v1` |
| **Anthropic** (Claude Code / SDK) | `ANTHROPIC_BASE_URL=http://127.0.0.1:4310` |
| **Gemini** (`v1beta` REST / SSE) | `GEMINI_BASE_URL=http://127.0.0.1:4310` |
| **Ollama** (local NDJSON) | `OLLAMA_HOST=http://127.0.0.1:4310` |

Run `npx oscillo env` to print ready-to-paste `bash` or PowerShell exports.

### 3. Prompt Cache X-Ray & GitHub Action CI Gate
```bash
# Human-readable diagnosis + dark-mode shareable HTML scorecard
npx oscillo xray ./session.oscillo.json --html cache-report.html

# Fail CI if average cache hit rate drops below 80%
npx oscillo xray ./session.oscillo.json --min-hit-rate 0.8
```

Or drop the official Composite Action into any repository workflow:

```yaml
- uses: hjkl123654/oscillo@v0.1.0
  with:
    file: ./examples/demo-cassette.oscillo.json
    min-hit-rate: "0.8"
    html-out: cache-report.html
```

Root causes detected automatically: `VOLATILE_TIMESTAMP`, `NON_DETERMINISTIC_ID`, `TOOL_ORDER_DRIFT`, `TOOL_SCHEMA_MUTATION`, `MISSING_CACHE_BREAKPOINT`, `SYSTEM_PROMPT_EDIT`, `HISTORY_REWRITE`, `MODEL_CHANGED`.

### 4. Deterministic $0 CI Cassette Replay
```bash
# Standalone mock server (strict mode returns HTTP 599 with drift report on unseen prompts)
npx oscillo mock ./session.oscillo.json --port 4310 --match hash --strict
```

Or embed directly in **Vitest / Node.js tests** (`oscillo/test`):

```ts
import { createMockServer } from 'oscillo/test';

const mock = await createMockServer('./examples/demo-cassette.oscillo.json', {
  match: 'last-user',
  strict: true,
});
// Point your OpenAI/Anthropic SDK baseURL to mock.openaiBaseUrl / mock.anthropicBaseUrl
await mock.close();
```

---

## Architecture

```mermaid
flowchart LR
  A["Claude Code / OpenAI / Anthropic / Gemini / Ollama"] --> B["Oscillo Local Proxy (127.0.0.1:4310)"]
  B --> C{"Mock Cassette?"}
  C -- Yes --> D["CassetteReplayer (hash / sequential / last-user)"]
  C -- No --> S["Cache Auto-Stabilizer (--stabilize-cache)"]
  S --> E["Chaos Lab (429/529/500, delay, truncate, corrupt)"]
  E --> F["Upstream LLM API / Local Simulator"]
  D --> G["SSE Assembler & Secret Redactor"]
  F --> G
  G --> H["Prompt Cache X-Ray Engine"]
  G --> I["Web DevTools UI / GitHub Pages Playground"]
  G --> J["Redacted .oscillo.json Cassette / HTML Report"]
```

---

## Security & Privacy Guarantees

- **100% Local-First**: Binds to `127.0.0.1` only. Zero telemetry, zero external network calls except the upstream you explicitly proxy to.
- **Loopback & CSRF Guarded**: Control API (`/_oscillo/*`) validates loopback `Host` headers and rejects cross-origin mutating `Origin` headers.
- **Automatic Secret Redaction**: Strips/masks `Authorization`, `x-api-key`, `x-goog-api-key`, `Cookie`, query-string API keys, and inline secrets (`sk-*`, `sk-ant-*`, `ghp_*`, `AIza*`, `AKIA*`, `Bearer *`) before storing traces or exporting cassettes.
- **Zero `innerHTML` in UI**: Web DevTools builds all DOM nodes via safe `textContent` APIs; HTML X-Ray reports strictly escape all dynamic content.

---

## Development

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
pnpm demo
```

## More Local-First AI Tools

Part of a zero-cloud, local-first AI developer toolchain:

- **[ToolCrate](https://github.com/hjkl123654/toolcrate)** — Trust score, token-cost audit, safe cross-client install, and rug-pull SHA-256 lockfile for MCP servers.
- **[Lumen](https://github.com/hjkl123654/lumen)** — Local-first AI second brain with offline hybrid search (SQLite FTS5 + embeddings), OCR, and cited Ollama Q&A.

## License

[MIT](./LICENSE) © 2026 [hjkl123654](https://github.com/hjkl123654)
