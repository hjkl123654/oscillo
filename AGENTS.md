# AGENTS.md

Guidelines for AI coding agents working in this repository.

## Commands
- Typecheck: `pnpm typecheck`
- Build: `pnpm build`
- Test: `pnpm test`
- Demo: `pnpm demo`

## Constraints
- Keep `dependencies` in `package.json` empty (`{}`).
- Use `.js` extensions in relative TypeScript imports (`NodeNext`).
- Never use `innerHTML` with dynamic data in `web/app.js`.
- Always redact secrets via `src/core/redactor.ts` before storing traces or exporting cassettes.
- Print `oscillo wrap` diagnostics to `stderr`, never `stdout`.
