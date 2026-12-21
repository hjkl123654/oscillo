import type { CacheDiagnosis, SessionCacheSummary, TraceRecord } from '../types.js';
import { formatUsd } from './pricing.js';

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderXRayHtmlReport(
  traces: TraceRecord[],
  summary: SessionCacheSummary,
  diagnoses: Record<string, CacheDiagnosis>,
): string {
  const rows = traces
    .map((t) => {
      const d = diagnoses[t.id];
      const statusBadge = !d
        ? `<span class="badge muted">${t.status >= 400 ? `HTTP ${t.status}` : 'N/A'}</span>`
        : d.status === 'hit'
          ? `<span class="badge hit">HIT ${Math.round((d.reportedCacheHitRate || d.prefixMatchRatio) * 100)}%</span>`
          : d.status === 'first'
            ? `<span class="badge muted">BASELINE</span>`
            : `<span class="badge miss">${escapeHtml(d.rootCause)}</span>`;

      const diffBlock = d?.divergence
        ? `<div class="diff"><div class="diff-meta">${escapeHtml(d.divergence.section)} · line ${d.divergence.line}</div><pre class="rem">- ${escapeHtml(d.divergence.beforeSnippet)}</pre><pre class="add">+ ${escapeHtml(d.divergence.afterSnippet)}</pre></div>`
        : '';

      return `
      <tr>
        <td><code>${escapeHtml(t.id)}</code></td>
        <td><span class="prov">${escapeHtml(t.provider)}</span></td>
        <td>${escapeHtml(t.model)}</td>
        <td>${statusBadge}</td>
        <td class="num">${t.usage.totalTokens.toLocaleString()}</td>
        <td class="num">${formatUsd(t.usage.costUsd)}</td>
        <td class="num">${d && d.estimatedWastedUsd > 0 ? `<span class="waste">${formatUsd(d.estimatedWastedUsd)}</span>` : '$0.00'}</td>
        <td>
          <div>${escapeHtml(d?.summary ?? t.error ?? '')}</div>
          ${diffBlock}
        </td>
      </tr>`;
    })
    .join('\n');

  const hitPct = `${(summary.avgCacheHitRate * 100).toFixed(1)}%`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Oscillo Prompt Cache X-Ray Report</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #070b0f; color: #e2f1f8; padding: 32px; line-height: 1.5; }
  .wrap { max-width: 1180px; margin: 0 auto; }
  header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #16303d; padding-bottom: 16px; margin-bottom: 24px; }
  h1 { margin: 0; font-size: 24px; letter-spacing: -0.02em; }
  h1 span { color: #22f3c4; }
  .meta { color: #7fa0b2; font-size: 13px; font-family: ui-monospace, monospace; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 24px; }
  .kpi { background: #0c141c; border: 1px solid #183140; border-radius: 10px; padding: 14px 16px; }
  .kpi .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #7fa0b2; }
  .kpi .value { font-size: 22px; font-weight: 700; margin-top: 4px; font-family: ui-monospace, monospace; }
  .kpi .value.green { color: #22f3c4; }
  .kpi .value.red { color: #ff5c7c; }
  table { width: 100%; border-collapse: collapse; background: #0c141c; border: 1px solid #183140; border-radius: 10px; overflow: hidden; }
  th, td { padding: 10px 12px; border-bottom: 1px solid #142633; text-align: left; font-size: 13px; vertical-align: top; }
  th { background: #0f1b26; color: #8cb2c6; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; }
  .num { text-align: right; font-family: ui-monospace, monospace; white-space: nowrap; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-family: ui-monospace, monospace; font-weight: 600; white-space: nowrap; }
  .badge.hit { background: rgba(34,243,196,.12); color: #22f3c4; border: 1px solid rgba(34,243,196,.35); }
  .badge.miss { background: rgba(255,92,124,.14); color: #ff7a94; border: 1px solid rgba(255,92,124,.4); }
  .badge.muted { background: #14222f; color: #8ca8b8; border: 1px solid #223848; }
  .prov { font-family: ui-monospace, monospace; font-size: 11px; color: #8fd3ff; text-transform: uppercase; }
  .waste { color: #ff7a94; font-weight: 600; }
  .diff { margin-top: 6px; border: 1px solid #203647; border-radius: 6px; overflow: hidden; font-family: ui-monospace, monospace; font-size: 11px; }
  .diff-meta { background: #111f2b; color: #86a7b9; padding: 3px 8px; }
  .diff pre { margin: 0; padding: 3px 8px; white-space: pre-wrap; word-break: break-word; }
  .diff .rem { background: rgba(255,92,124,.12); color: #ff9cb0; }
  .diff .add { background: rgba(34,243,196,.1); color: #7efbd9; }
  footer { margin-top: 20px; font-size: 12px; color: #678596; text-align: center; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1><span>Oscillo</span> Prompt Cache X-Ray Report</h1>
    <div class="meta">Generated ${escapeHtml(new Date().toISOString())}</div>
  </header>
  <section class="kpis">
    <div class="kpi"><div class="label">Total Turns</div><div class="value">${summary.totalTurns}</div></div>
    <div class="kpi"><div class="label">Avg Cache Hit</div><div class="value green">${hitPct}</div></div>
    <div class="kpi"><div class="label">Cache Busts</div><div class="value ${summary.cacheBustTurns > 0 ? 'red' : 'green'}">${summary.cacheBustTurns}</div></div>
    <div class="kpi"><div class="label">Total Cost</div><div class="value">${formatUsd(summary.totalCostUsd)}</div></div>
    <div class="kpi"><div class="label">Cache Saved</div><div class="value green">${formatUsd(summary.totalSavedUsd)}</div></div>
    <div class="kpi"><div class="label">Est. Wasted</div><div class="value ${summary.totalWastedUsd > 0 ? 'red' : 'green'}">${formatUsd(summary.totalWastedUsd)}</div></div>
  </section>
  <table>
    <thead>
      <tr>
        <th>Trace</th>
        <th>Provider</th>
        <th>Model</th>
        <th>Cache Status</th>
        <th class="num">Tokens</th>
        <th class="num">Cost</th>
        <th class="num">Wasted</th>
        <th>Diagnosis</th>
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>
  <footer>Zero-backend local report generated by Oscillo (MIT License). All secrets redacted.</footer>
</div>
</body>
</html>
`;
}
