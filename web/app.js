// Oscillo Local DevTools UI — zero build step, strict safe DOM rendering (no innerHTML).
// Auto-switches to in-browser static playground when hosted without a Node backend (e.g. GitHub Pages).

import { createStaticPlayground } from './static-engine.js';

const I18N = {
  en: {
    kpi_traces: 'Traces',
    kpi_tokens: 'Tokens',
    kpi_cost: 'Cost',
    kpi_cache: 'Cache Hit',
    kpi_wasted: 'Wasted',
    sim_hit: 'Sim: Cache Hit',
    sim_ts: 'Sim: Timestamp Bust',
    sim_tools: 'Sim: Tool Order Bust',
    sim_openai: 'Sim: OpenAI Stream',
    btn_sim: 'Simulate',
    btn_export: 'Export Cassette',
    btn_clear: 'Clear',
    wave_title: 'OSCILLOSCOPE · TOK/S & CACHE PULSE',
    search_ph: 'Search model, prompt, error...',
    filter_all: 'All Providers',
    filter_bust: 'Busts Only',
    tab_overview: 'Overview',
    tab_xray: 'Cache X-Ray',
    tab_replay: 'Replay & Diff',
    tab_chaos: 'Chaos Lab',
    tab_raw: 'Raw & Cassette',
    empty_traces: 'No traces captured yet. Click "Simulate" or point your SDK base URL here.',
    empty_select: 'Select a trace from the left waterfall to inspect it.',
    btn_copy_curl: 'Copy as curl',
    btn_copy_env: 'Copy Env Setup',
    card_token_budget: 'Token Budget Breakdown',
    card_system_prompt: 'System Prompt',
    card_conversation: 'Conversation',
    card_compare: 'Compare Baseline (Turn A) vs Selected (Turn B)',
    opt_auto_prev: 'Auto (previous turn)',
    btn_copy_fix: 'Copy Fix Snippet',
    card_replay_overrides: 'Replay Request Overrides',
    btn_run_replay: 'Run Replay & Diff',
    card_replay_delta: 'Replay Delta & Diff',
    card_chaos_rules: 'Live Chaos Engineering Rules',
    btn_test_chaos: 'Test Chaos Now',
    btn_apply_chaos: 'Apply Chaos Config',
    lbl_enable_chaos: 'Enable Chaos Fault Injection',
    card_stabilizer: 'In-Flight Prompt Cache Auto-Stabilizer (--stabilize-cache)',
    btn_save_stab: 'Save Auto-Stabilizer',
    lbl_enable_stab: 'Enable Automatic Request Prefix Stabilization',
    lbl_sort_tools: 'Sort tools[] alphabetically before forwarding (prevents TOOL_ORDER_DRIFT)',
    lbl_inject_cc: 'Auto-inject Anthropic cache_control: { type: "ephemeral" } breakpoint when missing',
    card_ci_cmd: 'CI Cassette Replay Command',
    btn_dl_cassette: 'Download .oscillo.json',
    card_raw_req: 'Redacted Request JSON',
    card_raw_resp: 'Response JSON',
  },
  zh: {
    kpi_traces: '请求数',
    kpi_tokens: '总 Tokens',
    kpi_cost: '预估成本',
    kpi_cache: '缓存命中',
    kpi_wasted: '预估浪费',
    sim_hit: '模拟：缓存命中',
    sim_ts: '模拟：时间戳失效',
    sim_tools: '模拟：工具乱序失效',
    sim_openai: '模拟：OpenAI 流式',
    btn_sim: '实时模拟',
    btn_export: '导出磁带',
    btn_clear: '清空',
    wave_title: '示波器 · 吞吐率与缓存脉冲',
    search_ph: '搜索模型、提示词、报错...',
    filter_all: '全部提供商',
    filter_bust: '仅看缓存失效',
    tab_overview: '总览与对话',
    tab_xray: '缓存 X 光',
    tab_replay: '重放与对比',
    tab_chaos: '混沌与稳缓存',
    tab_raw: '原始报文与磁带',
    empty_traces: '暂无抓包记录。点击右上角「实时模拟」或将 SDK 的 BASE_URL 指向此端口。',
    empty_select: '请在左侧瀑布流中选择一条请求进行检查。',
    btn_copy_curl: '复制 curl 命令',
    btn_copy_env: '复制代理环境变量',
    card_token_budget: 'Token 构成分布',
    card_system_prompt: '系统提示词',
    card_conversation: '对话与工具调用',
    card_compare: '对比基准轮次（Turn A）与当前轮次（Turn B）',
    opt_auto_prev: '自动（上一轮）',
    btn_copy_fix: '复制修复代码片段',
    card_replay_overrides: '重放请求参数微调',
    btn_run_replay: '执行重放与对比',
    card_replay_delta: '重放差异与指标变化',
    card_chaos_rules: '实时混沌故障注入规则',
    btn_test_chaos: '立即触发测试',
    btn_apply_chaos: '应用混沌配置',
    lbl_enable_chaos: '启用混沌故障注入',
    card_stabilizer: '请求级 Prompt 缓存自动稳定器（--stabilize-cache）',
    btn_save_stab: '保存稳缓存配置',
    lbl_enable_stab: '启用自动请求前缀稳定化',
    lbl_sort_tools: '转发前按名称字母序重排 tools[]（彻底消除 TOOL_ORDER_DRIFT）',
    lbl_inject_cc: '缺失时自动注入 Anthropic cache_control: { type: "ephemeral" } 断点',
    card_ci_cmd: 'CI 离线回放命令',
    btn_dl_cassette: '下载 .oscillo.json 磁带',
    card_raw_req: '已脱敏请求 JSON',
    card_raw_resp: '响应 JSON',
  },
};

const state = {
  lang: localStorage.getItem('oscillo_lang') === 'zh' ? 'zh' : 'en',
  theme: localStorage.getItem('oscillo_theme') === 'light' ? 'light' : 'dark',
  traces: [],
  diagnoses: {},
  summary: null,
  status: null,
  chaos: null,
  stabilizer: null,
  staticEngine: null,
  selectedId: null,
  activeTab: 'overview',
  compareAId: null,
  lastReplay: null,
  filterProvider: 'all',
  filterQuery: '',
  bustsOnly: false,
};

const el = (tag, attrs = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'selected') node[k] = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  const arr = Array.isArray(children) ? children : [children];
  for (const child of arr) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
};

const t = (key) => I18N[state.lang][key] || I18N.en[key] || key;

function fmtUsd(val) {
  const n = Number(val || 0);
  if (n === 0) return '$0.00';
  if (n < 0.0001) return `$${n.toFixed(6)}`;
  if (n < 0.01) return `$${n.toFixed(5)}`;
  if (n < 1) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function toast(message) {
  const host = document.getElementById('toastHost');
  const node = el('div', { class: 'toast', text: message });
  host.appendChild(node);
  setTimeout(() => node.remove(), 2600);
}

function applyI18nAndTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  document.getElementById('themeBtn').textContent = state.theme === 'dark' ? '☀' : '☾';
  document.getElementById('langBtn').textContent = state.lang === 'en' ? '中文' : 'EN';
  for (const node of document.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.getAttribute('data-i18n'));
  }
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
    node.setAttribute('placeholder', t(node.getAttribute('data-i18n-placeholder')));
  }
}

async function api(url, opts = {}) {
  if (state.staticEngine) {
    return state.staticEngine.request(url, opts);
  }
  const resp = await fetch(url, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => resp.statusText);
    throw new Error(`${resp.status}: ${errText}`);
  }
  return resp.json();
}

async function detectModeAndLoad() {
  const forceStatic = new URLSearchParams(location.search).get('static') === '1';
  if (forceStatic) {
    state.staticEngine = createStaticPlayground();
  } else {
    try {
      const probe = await fetch('/_oscillo/api/status', { headers: { 'content-type': 'application/json' } });
      if (!probe.ok) throw new Error('no backend');
      const json = await probe.json();
      if (!json || !json.ok) throw new Error('invalid backend');
    } catch {
      state.staticEngine = createStaticPlayground();
    }
  }
  if (!state.staticEngine) connectSse();
  await loadAll();
}

async function loadAll() {
  const [status, list] = await Promise.all([
    api('/_oscillo/api/status'),
    api('/_oscillo/api/traces'),
  ]);
  state.status = status;
  state.chaos = status.chaos;
  state.stabilizer = status.stabilizer || { enabled: false, sortTools: true, injectAnthropicCacheControl: true, minTokensForBreakpoint: 1024 };
  state.traces = list.traces || [];
  state.diagnoses = list.diagnoses || {};
  state.summary = list.summary || null;

  if (!state.selectedId && state.traces.length > 0) {
    // Prefer picking the most interesting cache-bust trace initially so first impression pops!
    const bust = state.traces.find((tr) => {
      const d = state.diagnoses[tr.id];
      return d && d.rootCause !== 'CACHE_HIT' && d.rootCause !== 'FIRST_TURN';
    });
    state.selectedId = bust ? bust.id : state.traces[state.traces.length - 1].id;
  }
  renderAll();
}

function getSelectedTrace() {
  return state.traces.find((tr) => tr.id === state.selectedId) || null;
}

function getFilteredTraces() {
  const q = state.filterQuery.trim().toLowerCase();
  return [...state.traces]
    .reverse()
    .filter((tr) => {
      if (state.filterProvider !== 'all' && tr.provider !== state.filterProvider) return false;
      if (state.bustsOnly) {
        const d = state.diagnoses[tr.id];
        if (!d || d.rootCause === 'CACHE_HIT' || d.rootCause === 'FIRST_TURN') return false;
      }
      if (q) {
        const hay = `${tr.id} ${tr.model} ${tr.provider} ${tr.path} ${tr.systemPrompt} ${tr.assistantText} ${tr.error || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
}

function renderTopbar() {
  const s = state.summary;
  document.getElementById('kpiTraces').textContent = String(s?.totalTurns ?? state.traces.length);
  document.getElementById('kpiTokens').textContent = (s?.totalTokens ?? 0).toLocaleString();
  document.getElementById('kpiCost').textContent = fmtUsd(s?.totalCostUsd ?? 0);
  document.getElementById('kpiCache').textContent = `${Math.round((s?.avgCacheHitRate ?? 0) * 100)}%`;
  document.getElementById('kpiWasted').textContent = fmtUsd(s?.totalWastedUsd ?? 0);

  const badge = document.getElementById('modeBadge');
  if (state.status?.playgroundMode) badge.textContent = 'PLAYGROUND';
  else if (state.status?.mockMode) badge.textContent = `MOCK (${state.status.mockEntries})`;
  else if (state.status?.demoMode) badge.textContent = 'DEMO';
  else badge.textContent = 'LIVE PROXY';

  const chaosPill = document.getElementById('chaosActivePill');
  chaosPill.classList.toggle('hidden', !state.chaos?.enabled);

  const stabPill = document.getElementById('stabilizerActivePill');
  stabPill.classList.toggle('hidden', !state.stabilizer?.enabled);
}

function renderWaveform() {
  const canvas = document.getElementById('waveformCanvas');
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(300, Math.floor(rect.width));
  const height = 76;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const styles = getComputedStyle(document.documentElement);
  const accent = styles.getPropertyValue('--accent').trim();
  const danger = styles.getPropertyValue('--danger').trim();
  const warn = styles.getPropertyValue('--warn').trim();
  const grid = styles.getPropertyValue('--grid-line').trim();

  ctx.clearRect(0, 0, width, height);

  // Phosphor grid
  ctx.strokeStyle = grid;
  ctx.lineWidth = 1;
  for (let x = 0; x < width; x += 36) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 19; y < height; y += 19) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  const ordered = state.traces.slice(-24);
  if (ordered.length === 0) {
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();
    document.getElementById('waveformMeta').textContent = 'Idle · waiting for LLM traffic';
    return;
  }

  const maxTps = Math.max(60, ...ordered.map((t) => t.tokensPerSec || 0));
  const stepX = ordered.length === 1 ? width / 2 : (width - 32) / (ordered.length - 1);
  const baseLine = height - 12;

  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ordered.forEach((tr, idx) => {
    const x = 16 + idx * stepX;
    const tps = tr.tokensPerSec || 0;
    const y = baseLine - Math.min(1, tps / maxTps) * (height - 26);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Draw pulse nodes color-coded by cache/error state
  ordered.forEach((tr, idx) => {
    const x = 16 + idx * stepX;
    const tps = tr.tokensPerSec || 0;
    const y = baseLine - Math.min(1, tps / maxTps) * (height - 26);
    const diag = state.diagnoses[tr.id];
    let color = accent;
    if (tr.status >= 400) color = danger;
    else if (diag && diag.rootCause !== 'CACHE_HIT' && diag.rootCause !== 'FIRST_TURN') color = warn;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, tr.id === state.selectedId ? 5.5 : 3.5, 0, Math.PI * 2);
    ctx.fill();
  });

  const avgTps = ordered.reduce((acc, tr) => acc + (tr.tokensPerSec || 0), 0) / Math.max(1, ordered.length);
  document.getElementById('waveformMeta').textContent =
    `${ordered.length} pulses · avg ${avgTps.toFixed(1)} tok/s · peak ${maxTps.toFixed(1)} tok/s`;
}

function renderTraceList() {
  const container = document.getElementById('traceList');
  container.textContent = '';
  const items = getFilteredTraces();

  if (items.length === 0) {
    container.appendChild(el('div', { class: 'empty-state', text: t('empty_traces') }));
    return;
  }

  for (const tr of items) {
    const diag = state.diagnoses[tr.id];
    let statusBadge;
    if (tr.status >= 400) {
      statusBadge = el('span', { class: 'badge miss', text: `HTTP ${tr.status}` });
    } else if (diag?.status === 'hit') {
      statusBadge = el('span', { class: 'badge hit', text: `HIT ${Math.round((diag.reportedCacheHitRate || diag.prefixMatchRatio) * 100)}%` });
    } else if (diag && diag.rootCause !== 'FIRST_TURN') {
      statusBadge = el('span', { class: 'badge miss', text: diag.rootCause });
    } else if (tr.isMock) {
      statusBadge = el('span', { class: 'badge info', text: 'MOCK' });
    } else {
      statusBadge = el('span', { class: 'badge muted', text: `${tr.status}` });
    }

    const row = el(
      'button',
      {
        class: `trace-row ${tr.id === state.selectedId ? 'selected' : ''}`,
        onclick: () => {
          state.selectedId = tr.id;
          state.compareAId = null;
          renderAll();
        },
      },
      [
        el('div', { class: 'trace-row-top' }, [
          el('span', { class: 'trace-model mono', text: tr.model }),
          el('span', { class: 'mono', text: fmtUsd(tr.usage?.costUsd || 0) }),
        ]),
        el('div', { class: 'trace-row-mid' }, [
          el('span', { class: `badge prov-${tr.provider}`, text: tr.provider }),
          statusBadge,
          tr.stream ? el('span', { class: 'badge muted', text: 'SSE' }) : null,
          tr.chaosApplied?.length ? el('span', { class: 'badge warn', text: 'CHAOS' }) : null,
          tr.stabilizationsApplied?.length ? el('span', { class: 'badge info', text: 'STAB' }) : null,
        ]),
        el('div', { class: 'trace-row-bot' }, [
          el('span', { text: `${(tr.usage?.totalTokens || 0).toLocaleString()} tok` }),
          el('span', { text: `${tr.ttftMs != null ? `TTFT ${tr.ttftMs}ms · ` : ''}${tr.durationMs}ms` }),
        ]),
      ],
    );
    container.appendChild(row);
  }
}

function renderOverviewTab(body, trace) {
  const meta = el('div', { class: 'card' }, [
    el('div', { class: 'card-title' }, [
      el('span', { text: `${trace.method} ${trace.path}` }),
      el('div', { style: 'display:flex;gap:6px;' }, [
        el('button', {
          class: 'btn btn-ghost',
          text: t('btn_copy_curl'),
          onclick: () => {
            const base = state.status?.url || location.origin;
            const keyHeader = trace.provider === 'anthropic'
              ? `-H "x-api-key: $ANTHROPIC_API_KEY" -H "anthropic-version: 2023-06-01"`
              : trace.provider === 'gemini'
                ? `-H "x-goog-api-key: $GEMINI_API_KEY"`
                : `-H "Authorization: Bearer $OPENAI_API_KEY"`;
            const payload = JSON.stringify(trace.rawRequest || {});
            const cmd = `curl -sS ${base}${trace.path} \\\n  -H "content-type: application/json" ${keyHeader} \\\n  -d '${payload.replace(/'/g, "'\\''")}'`;
            navigator.clipboard?.writeText(cmd);
            toast('Copied redacted curl command');
          },
        }),
        el('button', {
          class: 'btn btn-ghost',
          text: t('btn_copy_env'),
          onclick: () => {
            const base = state.status?.url || location.origin;
            navigator.clipboard?.writeText(`OPENAI_BASE_URL=${base}/v1\nANTHROPIC_BASE_URL=${base}`);
            toast('Copied proxy environment variables');
          },
        }),
      ]),
    ]),
    el('div', { class: 'meta-grid' }, [
      metaBox('Model', trace.model),
      metaBox('Status', `${trace.status}${trace.chaosApplied?.length ? ' (Chaos)' : ''}`),
      metaBox('TTFT / Total', `${trace.ttftMs != null ? `${trace.ttftMs}ms / ` : ''}${trace.durationMs}ms`),
      metaBox('Throughput', trace.tokensPerSec ? `${trace.tokensPerSec} tok/s` : '—'),
      metaBox('Cost', fmtUsd(trace.usage.costUsd)),
      metaBox('Cache Saved', fmtUsd(trace.usage.cacheSavedUsd)),
    ]),
  ]);
  body.appendChild(meta);

  // Stacked Token Budget Bar
  const tb = trace.tokenBreakdown || {};
  const parts = [
    { key: 'Tools', cls: 'seg-tools', val: tb.tools || 0 },
    { key: 'System', cls: 'seg-system', val: tb.system || 0 },
    { key: 'History', cls: 'seg-history', val: tb.history || 0 },
    { key: 'User', cls: 'seg-user', val: tb.lastUser || 0 },
    { key: 'Output', cls: 'seg-output', val: tb.output || 0 },
  ];
  const total = Math.max(1, parts.reduce((a, p) => a + p.val, 0));

  const bar = el('div', { class: 'budget-bar' },
    parts.filter((p) => p.val > 0).map((p) =>
      el('div', {
        class: p.cls,
        style: `width:${((p.val / total) * 100).toFixed(2)}%`,
        title: `${p.key}: ${p.val} tok`,
      }),
    ),
  );
  const legend = el('div', { class: 'legend-row' },
    parts.map((p) => el('span', {}, [
      el('span', { class: `legend-dot ${p.cls}` }),
      `${p.key} ${p.val.toLocaleString()}`,
    ])),
  );

  body.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-title', text: t('card_token_budget') }),
    bar,
    legend,
  ]));

  // System Prompt
  if (trace.systemPrompt) {
    body.appendChild(el('div', { class: 'card' }, [
      el('div', { class: 'card-title', text: `${t('card_system_prompt')} (${trace.hasCacheControl ? 'cache_control enabled' : 'no cache_control'})` }),
      el('pre', { class: 'code-pre', text: trace.systemPrompt }),
    ]));
  }

  // Messages & Response
  const msgCard = el('div', { class: 'card' }, [
    el('div', { class: 'card-title', text: `${t('card_conversation')} (${trace.messages.length})` }),
  ]);
  for (const m of trace.messages) {
    msgCard.appendChild(el('div', { class: 'msg-item' }, [
      el('div', { class: `msg-role ${m.role}`, text: m.role }),
      el('div', { class: 'msg-content', text: m.content }),
    ]));
  }
  if (trace.thinkingText) {
    msgCard.appendChild(el('div', { class: 'msg-item' }, [
      el('div', { class: 'msg-role thinking', text: 'thinking / reasoning' }),
      el('div', { class: 'msg-content', text: trace.thinkingText }),
    ]));
  }
  if (trace.assistantText) {
    msgCard.appendChild(el('div', { class: 'msg-item' }, [
      el('div', { class: 'msg-role assistant', text: 'assistant' }),
      el('div', { class: 'msg-content', text: trace.assistantText }),
    ]));
  }
  for (const tc of trace.toolCalls || []) {
    msgCard.appendChild(el('div', { class: 'msg-item' }, [
      el('div', { class: 'msg-role tool', text: `tool_call: ${tc.name}` }),
      el('pre', { class: 'code-pre', text: tc.arguments }),
    ]));
  }
  if (trace.error) {
    msgCard.appendChild(el('div', { class: 'banner miss' }, [
      el('div', { class: 'banner-head', text: trace.error }),
    ]));
  }
  body.appendChild(msgCard);
}

function metaBox(label, value) {
  return el('div', { class: 'meta-box' }, [
    el('div', { class: 'lbl', text: label }),
    el('div', { class: 'val', text: value }),
  ]);
}

async function renderXRayTab(body, trace) {
  let diag = state.diagnoses[trace.id] || null;
  if (state.compareAId) {
    try {
      const res = await api(`/_oscillo/api/xray/compare?a=${encodeURIComponent(state.compareAId)}&b=${encodeURIComponent(trace.id)}`);
      diag = res.diagnosis;
    } catch {
      // fall back to default diagnosis
    }
  }

  // Selector bar
  const selectA = el('select', {
    class: 'select-sm',
    onchange: (e) => {
      state.compareAId = e.target.value || null;
      renderInspector();
    },
  }, [
    el('option', { value: '', text: t('opt_auto_prev'), selected: !state.compareAId }),
    ...state.traces
      .filter((tr) => tr.id !== trace.id)
      .map((tr) => el('option', { value: tr.id, text: `${tr.id} · ${tr.model}`, selected: state.compareAId === tr.id })),
  ]);

  body.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-title' }, [
      el('span', { text: t('card_compare') }),
      selectA,
    ]),
    !diag
      ? el('div', { class: 'empty-state', text: 'No cache diagnosis available for error traces.' })
      : renderDiagnosisBlock(diag),
  ]));
}

function fixSnippetForCause(cause) {
  switch (cause) {
    case 'TOOL_ORDER_DRIFT':
      return '// Sort tools deterministically before every call (or run: oscillo start --stabilize-cache)\nconst stableTools = [...tools].sort((a, b) => a.name.localeCompare(b.name));';
    case 'VOLATILE_TIMESTAMP':
      return '// Move dynamic timestamp out of system prompt into the final user turn\nconst messages = [...history, { role: "user", content: `[Time: ${new Date().toISOString()}]\\n${prompt}` }];';
    case 'NON_DETERMINISTIC_ID':
      return '// Pass trace/request IDs in HTTP headers instead of system prompt\nheaders["x-trace-id"] = crypto.randomUUID();';
    case 'MISSING_CACHE_BREAKPOINT':
      return '// Add Anthropic ephemeral cache breakpoint on static prefix\nsystem: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }]';
    default:
      return '// Keep system prompt and tool array byte-identical across turns; append per-turn context at the end.';
  }
}

function renderDiagnosisBlock(diag) {
  const cls = diag.status === 'hit' ? 'hit' : diag.status === 'first' ? 'warn' : 'miss';
  const actions = diag.rootCause !== 'CACHE_HIT' && diag.rootCause !== 'FIRST_TURN'
    ? el('div', { style: 'margin-top:8px;display:flex;gap:6px;' }, [
        el('button', {
          class: 'btn btn-accent',
          text: t('btn_copy_fix'),
          onclick: () => {
            navigator.clipboard?.writeText(fixSnippetForCause(diag.rootCause));
            toast(`Copied fix snippet for ${diag.rootCause}`);
          },
        }),
      ])
    : null;
  const wrap = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' }, [
    el('div', { class: `banner ${cls}` }, [
      el('div', { class: 'banner-head' }, [
        el('span', { text: `${diag.rootCause}` }),
        el('span', { class: 'mono', text: `Prefix Match ${(diag.prefixMatchRatio * 100).toFixed(1)}% · Wasted ${fmtUsd(diag.estimatedWastedUsd)}` }),
      ]),
      el('div', { text: diag.summary }),
      el('div', { style: 'margin-top:6px;font-size:12px;opacity:0.9;', text: `Fix: ${diag.advice}` }),
      actions,
    ]),
  ]);

  if (diag.divergence) {
    wrap.appendChild(el('div', { class: 'diff-box' }, [
      el('div', { class: 'diff-line same', text: `First divergence in [${diag.divergence.section}] · line ${diag.divergence.line} (char offset ${diag.divergence.charOffset})` }),
      el('div', { class: 'diff-line rem', text: `- ${diag.divergence.beforeSnippet}` }),
      el('div', { class: 'diff-line add', text: `+ ${diag.divergence.afterSnippet}` }),
    ]));
  }
  return wrap;
}

function renderReplayTab(body, trace) {
  const modelInput = el('input', { class: 'input-sm', value: trace.model });
  const tempInput = el('input', { class: 'input-sm', type: 'number', step: '0.1', min: '0', max: '2', placeholder: 'default' });
  const sysArea = el('textarea', { class: 'input-area', value: trace.systemPrompt || '' });
  sysArea.value = trace.systemPrompt || '';
  const runBtn = el('button', {
    class: 'btn btn-accent',
    text: t('btn_run_replay'),
    onclick: async () => {
      runBtn.disabled = true;
      runBtn.textContent = 'Replaying...';
      try {
        const res = await api(`/_oscillo/api/replay/${encodeURIComponent(trace.id)}`, {
          method: 'POST',
          body: JSON.stringify({
            model: modelInput.value.trim() || undefined,
            temperature: tempInput.value ? Number(tempInput.value) : undefined,
            systemPrompt: sysArea.value,
          }),
        });
        state.lastReplay = res;
        if (state.staticEngine) await loadAll();
        toast('Replay completed');
        renderInspector();
      } catch (err) {
        toast(`Replay failed: ${err.message}`);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = t('btn_run_replay');
      }
    },
  });

  body.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-title' }, [el('span', { text: t('card_replay_overrides') }), runBtn]),
    el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Model' }), modelInput]),
      el('div', { class: 'field' }, [el('label', { text: 'Temperature' }), tempInput]),
    ]),
    el('div', { class: 'field' }, [el('label', { text: 'System Prompt' }), sysArea]),
  ]));

  if (state.lastReplay && state.lastReplay.originalTraceId === trace.id) {
    const r = state.lastReplay;
    body.appendChild(el('div', { class: 'card' }, [
      el('div', { class: 'card-title', text: t('card_replay_delta') }),
      el('div', { class: 'meta-grid', style: 'margin-bottom:10px;' }, [
        metaBox('Latency Delta', `${r.latencyDeltaMs >= 0 ? '+' : ''}${r.latencyDeltaMs}ms`),
        metaBox('Token Delta', `${r.tokenDelta >= 0 ? '+' : ''}${r.tokenDelta}`),
        metaBox('Cost Delta', `${r.costDeltaUsd >= 0 ? '+' : ''}${fmtUsd(r.costDeltaUsd)}`),
      ]),
      el('div', { class: 'diff-box' },
        r.textDiff.map((line) => el('div', {
          class: `diff-line ${line.type}`,
          text: `${line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '} ${line.text}`,
        })),
      ),
    ]));
  }
}

function renderChaosTab(body) {
  const c = state.chaos || {};
  const enabled = el('input', { type: 'checkbox', checked: Boolean(c.enabled) });
  const r429 = el('input', { class: 'input-sm', type: 'number', min: '0', max: '100', value: Math.round((c.rateLimit429Rate || 0) * 100) });
  const r529 = el('input', { class: 'input-sm', type: 'number', min: '0', max: '100', value: Math.round((c.overloaded529Rate || 0) * 100) });
  const r500 = el('input', { class: 'input-sm', type: 'number', min: '0', max: '100', value: Math.round((c.serverError500Rate || 0) * 100) });
  const latency = el('input', { class: 'input-sm', type: 'number', min: '0', max: '30000', value: c.latencyMs || 0 });
  const chunkDelay = el('input', { class: 'input-sm', type: 'number', min: '0', max: '5000', value: c.chunkDelayMs || 0 });
  const truncate = el('input', { class: 'input-sm', type: 'number', min: '0', max: '500', placeholder: 'disabled', value: c.truncateStreamAtChunk ?? '' });
  const corrupt = el('input', { type: 'checkbox', checked: Boolean(c.corruptToolJson) });
  const modelPat = el('input', { class: 'input-sm', placeholder: 'e.g. claude|gpt-4', value: c.modelPattern || '' });

  const saveBtn = el('button', {
    class: 'btn btn-danger',
    text: t('btn_apply_chaos'),
    onclick: async () => {
      try {
        const res = await api('/_oscillo/api/chaos', {
          method: 'POST',
          body: JSON.stringify({
            enabled: enabled.checked,
            rateLimit429Rate: Number(r429.value || 0) / 100,
            overloaded529Rate: Number(r529.value || 0) / 100,
            serverError500Rate: Number(r500.value || 0) / 100,
            latencyMs: Number(latency.value || 0),
            chunkDelayMs: Number(chunkDelay.value || 0),
            truncateStreamAtChunk: truncate.value ? Number(truncate.value) : null,
            corruptToolJson: corrupt.checked,
            modelPattern: modelPat.value.trim(),
          }),
        });
        state.chaos = res.chaos;
        renderTopbar();
        toast(res.chaos.enabled ? 'Chaos Lab ENABLED' : 'Chaos Lab disabled');
      } catch (err) {
        toast(`Chaos update failed: ${err.message}`);
      }
    },
  });

  const testBtn = el('button', {
    class: 'btn',
    text: t('btn_test_chaos'),
    onclick: async () => {
      await api('/_oscillo/api/demo/simulate', {
        method: 'POST',
        body: JSON.stringify({ scenario: 'cache-hit' }),
      });
      if (state.staticEngine) await loadAll();
      toast('Fired simulated probe through Chaos Lab');
    },
  });

  body.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-title' }, [
      el('span', { text: t('card_chaos_rules') }),
      el('div', { style: 'display:flex;gap:6px;' }, [testBtn, saveBtn]),
    ]),
    el('label', { class: 'toggle-chip', style: 'margin-bottom:12px;font-size:13px;color:var(--text);font-weight:700;' }, [enabled, t('lbl_enable_chaos')]),
    el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { text: '429 Rate Limit (%)' }), r429]),
      el('div', { class: 'field' }, [el('label', { text: '529 Overloaded (%)' }), r529]),
      el('div', { class: 'field' }, [el('label', { text: '500 Server Error (%)' }), r500]),
      el('div', { class: 'field' }, [el('label', { text: 'Extra Latency (ms)' }), latency]),
      el('div', { class: 'field' }, [el('label', { text: 'Slow Stream Delay (ms/chunk)' }), chunkDelay]),
      el('div', { class: 'field' }, [el('label', { text: 'Truncate Stream at Chunk #' }), truncate]),
      el('div', { class: 'field' }, [el('label', { text: 'Model Filter Regex' }), modelPat]),
    ]),
    el('label', { class: 'toggle-chip' }, [corrupt, 'Corrupt tool_call JSON arguments (test parser resilience)']),
  ]));

  // In-Flight Cache Auto-Stabilizer controls
  const s = state.stabilizer || {};
  const stabEnabled = el('input', { type: 'checkbox', checked: Boolean(s.enabled) });
  const stabSort = el('input', { type: 'checkbox', checked: s.sortTools !== false });
  const stabInject = el('input', { type: 'checkbox', checked: s.injectAnthropicCacheControl !== false });
  const stabMin = el('input', { class: 'input-sm', type: 'number', min: '0', max: '100000', value: s.minTokensForBreakpoint ?? 1024 });

  const saveStabBtn = el('button', {
    class: 'btn btn-accent',
    text: t('btn_save_stab'),
    onclick: async () => {
      try {
        const res = await api('/_oscillo/api/stabilizer', {
          method: 'POST',
          body: JSON.stringify({
            enabled: stabEnabled.checked,
            sortTools: stabSort.checked,
            injectAnthropicCacheControl: stabInject.checked,
            minTokensForBreakpoint: Number(stabMin.value || 1024),
          }),
        });
        state.stabilizer = res.stabilizer;
        renderTopbar();
        toast(res.stabilizer.enabled ? 'Auto-Stabilizer ENABLED' : 'Auto-Stabilizer disabled');
      } catch (err) {
        toast(`Stabilizer update failed: ${err.message}`);
      }
    },
  });

  body.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-title' }, [
      el('span', { text: t('card_stabilizer') }),
      saveStabBtn,
    ]),
    el('label', { class: 'toggle-chip', style: 'margin-bottom:10px;font-size:13px;color:var(--text);font-weight:700;' }, [stabEnabled, t('lbl_enable_stab')]),
    el('div', { style: 'display:flex;flex-direction:column;gap:8px;margin-bottom:10px;' }, [
      el('label', { class: 'toggle-chip' }, [stabSort, t('lbl_sort_tools')]),
      el('label', { class: 'toggle-chip' }, [stabInject, t('lbl_inject_cc')]),
    ]),
    el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Min Prefix Tokens for Breakpoint' }), stabMin]),
    ]),
  ]));
}

function renderRawTab(body, trace) {
  body.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-title' }, [
      el('span', { text: t('card_ci_cmd') }),
      el('button', {
        class: 'btn btn-accent',
        text: t('btn_dl_cassette'),
        onclick: exportCassetteFile,
      }),
    ]),
    el('pre', { class: 'code-pre', text: 'npx oscillo mock ./session.oscillo.json --port 4310 --strict' }),
  ]));

  body.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-title', text: t('card_raw_req') }),
    el('pre', { class: 'code-pre', text: JSON.stringify(trace.rawRequest, null, 2) }),
  ]));

  body.appendChild(el('div', { class: 'card' }, [
    el('div', { class: 'card-title', text: t('card_raw_resp') }),
    el('pre', { class: 'code-pre', text: JSON.stringify(trace.rawResponse, null, 2) }),
  ]));

  if (trace.chunks?.length) {
    const tbl = el('table', { class: 'chunk-table' }, [
      el('thead', {}, el('tr', {}, [
        el('th', { text: '#' }),
        el('th', { text: 'Elapsed (ms)' }),
        el('th', { text: 'Kind' }),
        el('th', { text: 'Delta Tok' }),
        el('th', { text: 'Cumulative' }),
      ])),
      el('tbody', {}, trace.chunks.slice(0, 80).map((ch) =>
        el('tr', {}, [
          el('td', { text: ch.index }),
          el('td', { text: ch.elapsedMs }),
          el('td', { text: ch.kind }),
          el('td', { text: ch.deltaTokens }),
          el('td', { text: ch.cumulativeTokens }),
        ]),
      )),
    ]);
    body.appendChild(el('div', { class: 'card' }, [
      el('div', { class: 'card-title', text: `SSE Chunk Timeline (${trace.chunks.length} events)` }),
      tbl,
    ]));
  }
}

function renderInspector() {
  const body = document.getElementById('inspectorBody');
  body.textContent = '';

  for (const tabBtn of document.querySelectorAll('.tab')) {
    tabBtn.classList.toggle('active', tabBtn.getAttribute('data-tab') === state.activeTab);
  }

  if (state.activeTab === 'chaos') {
    renderChaosTab(body);
    return;
  }

  const trace = getSelectedTrace();
  if (!trace) {
    body.appendChild(el('div', { class: 'empty-state', text: t('empty_select') }));
    return;
  }

  if (state.activeTab === 'overview') renderOverviewTab(body, trace);
  else if (state.activeTab === 'xray') void renderXRayTab(body, trace);
  else if (state.activeTab === 'replay') renderReplayTab(body, trace);
  else if (state.activeTab === 'raw') renderRawTab(body, trace);
}

function renderAll() {
  renderTopbar();
  renderWaveform();
  renderTraceList();
  renderInspector();
}

async function exportCassetteFile() {
  try {
    const cassette = await api('/_oscillo/api/cassette/export', { method: 'POST', body: '{}' });
    const blob = new Blob([JSON.stringify(cassette, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `oscillo-${new Date().toISOString().slice(0, 10)}.oscillo.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`Exported ${cassette.entries.length} traces to cassette`);
  } catch (err) {
    toast(`Export failed: ${err.message}`);
  }
}

function connectSse() {
  const es = new EventSource('/_oscillo/events');
  es.addEventListener('trace:complete', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      const tr = payload.trace;
      const idx = state.traces.findIndex((x) => x.id === tr.id);
      if (idx >= 0) state.traces[idx] = tr;
      else state.traces.push(tr);
      if (payload.diagnosis) state.diagnoses[tr.id] = payload.diagnosis;
      if (payload.summary) state.summary = payload.summary;
      state.selectedId = tr.id;
      renderAll();
    } catch {
      // ignore malformed event
    }
  });
  es.addEventListener('chaos:update', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      state.chaos = payload.chaos;
      renderTopbar();
    } catch {
      // ignore
    }
  });
  es.addEventListener('stabilizer:update', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      state.stabilizer = payload.stabilizer;
      renderTopbar();
    } catch {
      // ignore
    }
  });
  es.addEventListener('traces:clear', () => {
    state.traces = [];
    state.diagnoses = {};
    state.summary = null;
    state.selectedId = null;
    renderAll();
  });
  es.onerror = () => {
    document.getElementById('liveDot').style.opacity = '0.35';
  };
  es.onopen = () => {
    document.getElementById('liveDot').style.opacity = '1';
  };
}

// Wire controls
document.getElementById('simBtn').addEventListener('click', async () => {
  const btn = document.getElementById('simBtn');
  const scenario = document.getElementById('simScenario').value;
  btn.disabled = true;
  try {
    const res = await api('/_oscillo/api/demo/simulate', {
      method: 'POST',
      body: JSON.stringify({ scenario }),
    });
    if (state.staticEngine) {
      if (res.trace?.id) state.selectedId = res.trace.id;
      await loadAll();
    }
    toast(`Simulated "${scenario}" through proxy`);
  } catch (err) {
    toast(`Simulation error: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('exportBtn').addEventListener('click', exportCassetteFile);
document.getElementById('clearBtn').addEventListener('click', async () => {
  await api('/_oscillo/api/traces', { method: 'DELETE' });
  if (state.staticEngine) await loadAll();
  toast('Cleared all traces');
});
document.getElementById('themeBtn').addEventListener('click', () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('oscillo_theme', state.theme);
  applyI18nAndTheme();
  renderWaveform();
});
document.getElementById('langBtn').addEventListener('click', () => {
  state.lang = state.lang === 'en' ? 'zh' : 'en';
  localStorage.setItem('oscillo_lang', state.lang);
  applyI18nAndTheme();
  renderAll();
});
document.getElementById('searchInput').addEventListener('input', (e) => {
  state.filterQuery = e.target.value;
  renderTraceList();
});
document.getElementById('providerFilter').addEventListener('change', (e) => {
  state.filterProvider = e.target.value;
  renderTraceList();
});
document.getElementById('bustOnlyToggle').addEventListener('change', (e) => {
  state.bustsOnly = e.target.checked;
  renderTraceList();
});
for (const tabBtn of document.querySelectorAll('.tab')) {
  tabBtn.addEventListener('click', () => {
    state.activeTab = tabBtn.getAttribute('data-tab');
    renderInspector();
  });
}
window.addEventListener('resize', () => renderWaveform());

// Keyboard shortcuts: j/k or Up/Down move traces, 1-5 switch tabs, / focuses search
window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '');
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) {
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    document.getElementById('searchInput').focus();
    return;
  }
  const tabKeys = ['overview', 'xray', 'replay', 'chaos', 'raw'];
  const numIdx = Number(e.key) - 1;
  if (numIdx >= 0 && numIdx < tabKeys.length && e.key >= '1' && e.key <= '5') {
    state.activeTab = tabKeys[numIdx];
    renderInspector();
    return;
  }
  if (e.key === 'j' || e.key === 'ArrowDown' || e.key === 'k' || e.key === 'ArrowUp') {
    const items = getFilteredTraces();
    if (items.length === 0) return;
    e.preventDefault();
    const cur = items.findIndex((tr) => tr.id === state.selectedId);
    const delta = e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1;
    const nextIdx = cur === -1 ? 0 : Math.max(0, Math.min(items.length - 1, cur + delta));
    state.selectedId = items[nextIdx].id;
    state.compareAId = null;
    renderAll();
  }
});

applyI18nAndTheme();
void detectModeAndLoad();
