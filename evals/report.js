// Helpers for persisting eval results in JSON and rendering results.md from them.
import fs from 'node:fs';

export function loadResults(jsonPath) {
  if (!fs.existsSync(jsonPath)) return [];
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  return Array.isArray(data.rows) ? data.rows : [];
}

export function upsertRow(rows, row) {
  const next = [...rows];
  const idx = next.findIndex((r) => r.id === row.id);
  if (idx >= 0) next[idx] = row;
  else next.push(row);
  return next;
}

export function formatMarkdown(rows, metrics, updatedAt = new Date().toISOString()) {
  const passed = rows.filter((r) => r.pass).length;
  const stats = metrics
    ? ` DB cumulative totals: LLM calls ${metrics.llmCalls}, failures ${metrics.llmFailures}, p50 ${metrics.latencyP50Ms} ms, p95 ${metrics.latencyP95Ms} ms, est. cost $${metrics.estimatedCostUsd}.`
    : '';
  const body = rows
    .map((r) => `| ${r.id} | ${r.pass ? 'PASS' : 'FAIL'} | ${(r.detail || '').replaceAll('|', '/')} | ${r.type} | ${r.tools} | ${r.model || '-'} | ${r.seconds} | ${r.ranAt} |`)
    .join('\n');

  return `# Eval results

Updated ${updatedAt}. Passed ${passed}/${rows.length}.${stats}

| case | result | failed checks | type | tools | model | seconds | ran at |
|---|---|---|---|---|---|---|---|
${body}
`;
}

export function saveResults({ jsonPath, mdPath, rows, metrics, updatedAt = new Date().toISOString() }) {
  fs.writeFileSync(jsonPath, JSON.stringify({ updatedAt, rows }, null, 2) + '\n');
  fs.writeFileSync(mdPath, formatMarkdown(rows, metrics, updatedAt));
}
