# Oscillo v0.1.0 Launch Checklist

## 1. Pre-Flight Verification

- [ ] Push repository to `https://github.com/hjkl123654/oscillo` with branch `main`.
- [ ] Add GitHub repository topics: `llm`, `devtools`, `prompt-cache`, `ai-agent`, `openai`, `anthropic`, `claude-code`, `vcr`, `proxy`, `typescript`.
- [ ] Enable **Settings → Pages → Source: GitHub Actions** and confirm `pages.yml` deploys `https://hjkl123654.github.io/oscillo`.
- [ ] Push tag `v0.1.0` to trigger `.github/workflows/release.yml` (publishes `oscillo-0.1.0.tgz` on GitHub Releases + optional npm publish when `NPM_TOKEN` is set).
- [ ] Verify the zero-install release command works on a clean shell:
  ```bash
  npx -y https://github.com/hjkl123654/oscillo/releases/download/v0.1.0/oscillo-0.1.0.tgz demo --open
  ```
- [ ] Record a 15-second GIF: open live playground → click `Sim: Tool Order Bust` → show `TOOL_ORDER_DRIFT` red/green diff → flip `Auto-Stabilizer` ON → re-run `Sim: Tool Order Bust` → show `HIT 96%`.
- [ ] Cross-link `Oscillo` inside `hjkl123654/toolcrate` and `hjkl123654/lumen` READMEs ("More local-first AI tools").

## 2. Launch Timing Window

- Target **Tuesday–Thursday, 14:00–16:00 UTC** (US morning + EU afternoon overlap).
- Reserve 3–4 hours post-launch to reply to every Show HN, Reddit, and GitHub issue promptly.

## 3. Channel Copy Blueprints

### Show HN
- **Title**: `Show HN: Oscillo – Local-first DevTools, Prompt Cache X-Ray & $0 CI VCR for LLM APIs (0 deps)`
- **First Comment (Founder Note)**:
  - Lead with the concrete pain: *"A single timestamp in a system prompt or a reordered MCP tools array silently destroys prefix caching and multiplies input bills 5x–10x."*
  - Link the **no-install live browser playground** (`https://hjkl123654.github.io/oscillo`) first so readers experience it in 3 seconds.
  - Highlight the 4 engineering choices: (1) zero runtime deps (Node built-ins only), (2) automatic credential redaction + loopback CSRF checks + zero `innerHTML`, (3) in-flight `--stabilize-cache` that sorts `tools[]` and injects Anthropic `cache_control` breakpoints, (4) redacted `.oscillo.json` cassettes with HTTP 599 drift errors in CI (`oscillo/test` + Composite GitHub Action).
  - Explicitly invite PRs for more provider dialects (Bedrock, Vertex, OpenRouter) and cache-miss heuristics.

### X / Twitter Thread (5 Tweets)
1. Hook + 15s GIF: *"Your AI agent's prompt cache is probably breaking silently and costing you 5x–10x more. Built Oscillo — Chrome DevTools for LLM APIs (0 runtime deps, MIT)."*
2. Screenshot of `Cache X-Ray` red/green diff catching `VOLATILE_TIMESTAMP` & `TOOL_ORDER_DRIFT` with exact wasted `$`.
3. `--stabilize-cache`: transparently sorts `tools[]` alphabetically and injects Anthropic `cache_control` breakpoints without touching agent code.
4. `Chaos Lab` (`429`/`529`/`500`, slow stream, mid-stream truncation, corrupt tool JSON) + `$0` CI mock server (`oscillo/test`, HTTP 599 drift).
5. Try instantly in your browser (`https://hjkl123654.github.io/oscillo`) or GitHub repo link.

### Reddit & Chinese Communities
- **Reddit**: `r/ClaudeAI`, `r/LocalLLaMA`, `r/typescript`, `r/devtools` — focus on real prompt-caching pitfalls and zero-dep architecture.
- **Chinese**: V2EX（分享创造）、掘金、即刻 — 主打「免安装在线演练场 + 一条 npx 命令抓出 Prompt 缓存失效元凶 + 自动稳缓存器 + \$0 CI 录制回放」。
