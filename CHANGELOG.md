# Changelog

## v0.1.0 (2026-12-21)

- Initial release of **Oscillo** (zero runtime dependencies, MIT license).
- Local single-port proxy for OpenAI (Chat & Responses API), Anthropic Messages, Gemini `v1beta`, and Ollama NDJSON.
- **Prompt Cache X-Ray**: exact char/line divergence diffing with 10 root-cause classifiers (`VOLATILE_TIMESTAMP`, `NON_DETERMINISTIC_ID`, `TOOL_ORDER_DRIFT`, `TOOL_SCHEMA_MUTATION`, `MISSING_CACHE_BREAKPOINT`, `SYSTEM_PROMPT_EDIT`, `HISTORY_REWRITE`, `MODEL_CHANGED`), wasted `$` estimates, copyable fix snippets, and standalone HTML scorecard reports.
- **In-Flight Prompt Cache Auto-Stabilizer (`--stabilize-cache`)**: transparently sorts `tools[]` alphabetically across OpenAI/Anthropic/Gemini/Ollama and auto-injects Anthropic `cache_control: { type: "ephemeral" }` breakpoints when missing.
- **Chaos Lab**: live fault injection (`429`, `529`, `500`, latency, slow stream, chunk truncation, malformed tool JSON).
- **Cassette Record & Replay**: redacted `.oscillo.json` v1 format, `hash` / `sequential` / `last-user` matching, strict HTTP 599 drift diagnostics, CLI `mock` server, and `oscillo/test` helper.
- **Zero-Server Browser Playground**: `web/static-engine.js` powers GitHub Pages (`https://hjkl123654.github.io/oscillo`) with zero backend.
- **Local Web DevTools UI**: real-time oscilloscope waveform Canvas, EN/中文 switcher, Dark/Light theme, Copy as `curl`, keyboard shortcuts (`j`/`k`, `1`-`5`, `/`), and safe zero-`innerHTML` DOM rendering.
- **CLI & Automation**: `start`, `demo`, `wrap`, `mock`, `xray`, `doctor`, `env`, plus GitHub Actions CI, Release tarball publishing, Pages deployment, and Composite Action (`action.yml`).
