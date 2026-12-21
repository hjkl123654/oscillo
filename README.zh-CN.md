<p align="center">
  <img src="brand/banner.svg" alt="Oscillo — 本地优先 LLM DevTools 与 Prompt 缓存 X 光机" width="100%">
</p>

<p align="center">
  <a href="https://hjkl123654.github.io/oscillo"><strong>在线演练场</strong></a> ·
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="./docs/LAUNCH_CHECKLIST.md">发布清单</a>
</p>

<p align="center">
  <a href=".github/workflows/ci.yml"><img src="https://github.com/hjkl123654/oscillo/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/dependencies-0-22f3c4.svg?style=flat-square" alt="Zero Runtime Dependencies"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%3E%3D20-4ec8ff.svg?style=flat-square" alt="Node.js >= 20"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-b388ff.svg?style=flat-square" alt="License: MIT"></a>
</p>

<p align="center">
  <strong>面向 LLM API 与 AI Agent 的本地「Chrome DevTools」—— 零代码代理、Prompt 缓存失效逐行 X 光 Diff、请求级自动稳缓存器、混沌故障注入实验室与 $0 CI 录制回放磁带。</strong>
</p>

---

## 10 秒体验（无需任何付费 API Key）

- **免安装浏览器演练场**：[https://hjkl123654.github.io/oscillo](https://hjkl123654.github.io/oscillo)（纯前端零服务器运行，直接体验示波器波形、缓存 X 光、自动稳缓存器与混沌注入）
- **通过 GitHub Release 零安装试用**：

```bash
# 启动交互式示波器控制台（内置多组真实样例与本地流式模拟器）
npx -y https://github.com/hjkl123654/oscillo/releases/download/v0.1.0/oscillo-0.1.0.tgz demo --open

# 直接在终端对内置样例磁带做 Prompt 缓存失效诊断
npx -y https://github.com/hjkl123654/oscillo/releases/download/v0.1.0/oscillo-0.1.0.tgz xray examples/demo-cassette.oscillo.json
```

<p align="center">
  <img src="docs/demo.svg" alt="Oscillo Prompt 缓存 X 光终端对比" width="840">
</p>

---

## 核心解决什么痛点？

1. **调 Agent 像开盲盒**：多轮 Tool Call、Thinking 思考块与流式 SSE 难以直观回溯。
2. **Prompt 缓存隐形失效烧钱 5~10 倍**：系统提示词里多了一个动态时间戳、随机 UUID 或 MCP 工具数组乱序，缓存瞬间全 Miss，肉眼极难定位。
3. **容错与 CI 成本高**：很难稳定复现 `429 限流 / 529 过载 / 流式半途截断 / 畸形工具 JSON`；CI 跑端到端 Agent 测试又慢又费钱。

**Oscillo** 将以上能力合为一体，保持 **0 运行时依赖、纯本地运行、MIT 开源**。

---

## 常用命令

```bash
# 0. 环境体检（Node 版本、端口占用、环境变量、本地 Ollama 连通性）
npx oscillo doctor

# 1. 一键包裹任意 CLI / Agent 脚本（可选 --stabilize-cache 自动排序工具 & 补全 Anthropic 缓存断点）
npx oscillo wrap --stabilize-cache --record ./session.oscillo.json -- node my-agent.mjs

# 2. 启动实时代理与 Web DevTools 控制台
npx oscillo start --port 4310 --stabilize-cache --open

# 3. 离线缓存 X 光诊断 + 生成暗黑模式独立 HTML 报告 + CI 命中率门禁
npx oscillo xray ./session.oscillo.json --html cache-report.html --min-hit-rate 0.8

# 4. 启动 $0 离线 CI Mock 服务器（未命中返回 HTTP 599 漂移诊断）
npx oscillo mock ./session.oscillo.json --port 4310 --match hash --strict

# 5. 输出一键复制的环境变量配置（支持 pwsh / bash）
npx oscillo env
```

---

## GitHub Action 缓存命中率门禁

```yaml
- uses: hjkl123654/oscillo@v0.1.0
  with:
    file: ./examples/demo-cassette.oscillo.json
    min-hit-rate: "0.8"
    html-out: cache-report.html
```

---

## 在 Vitest / Node 测试中使用（5 行接入）

```ts
import { createMockServer } from 'oscillo/test';

const mock = await createMockServer('./examples/demo-cassette.oscillo.json', {
  match: 'last-user',
  strict: true,
});
// 将 SDK baseURL 指向 mock.openaiBaseUrl 或 mock.anthropicBaseUrl
await mock.close();
```

---

## 安全与隐私保障

- **100% 本地闭环**：仅监听 `127.0.0.1`，无遥测、无云端依赖。
- **CSRF / Host 防护**：控制台接口 `/_oscillo/*` 严格校验回环 `Host` 并拦截跨源写请求。
- **自动密钥脱敏**：抓包与导出 `.oscillo.json` 磁带时自动掩码 `Authorization`、`x-api-key`、`x-goog-api-key`、Query 密钥及常见内联密钥（`sk-*`、`sk-ant-*`、`ghp_*`、`AIza*`、`AKIA*`）。
- **前端零 `innerHTML`**：Web DevTools 全部使用安全 DOM API 构建；HTML 报告严格转义。

## 更多本地优先 AI 开源工具

- **[ToolCrate](https://github.com/hjkl123654/toolcrate)** — 面向 MCP Server 的信任评分、Token 体检、跨客户端安全安装与防篡改锁文件工具。
- **[Lumen](https://github.com/hjkl123654/lumen)** — 本地优先 AI 第二大脑，支持离线混合检索（SQLite FTS5 + 本地向量）、截图 OCR 与带引用的 Ollama 问答。

## 许可证

[MIT](./LICENSE) © 2026 [hjkl123654](https://github.com/hjkl123654)
