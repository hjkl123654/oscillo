# Contributing to Oscillo

Thank you for helping make LLM debugging transparent, local-first, and fast!

## Principles
- **Zero runtime dependencies** — rely on Node.js built-ins (`node:http`, `node:https`, `node:crypto`, `node:zlib`, `node:fs`).
- **Local-first & safe by default** — loopback-only binding, strict secret redaction, zero `innerHTML` in Web UI.
- **Small, well-tested PRs** — every new protocol parser, Cache X-Ray rule, or Chaos injection mode should ship with unit tests under `test/`.

## Local Workflow
```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
pnpm demo
```
