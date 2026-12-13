// Runs evals/cases.json against a running OpsAgent with the real model.
//   BASE_URL=http://localhost:4000 SEED_PASSWORD=demo1234 npm run eval [-- case-id ...]
// Use a fresh database: earlier cases can be found as duplicates and change behaviour.
import fs from 'node:fs';
import { loadResults, upsertRow, saveResults } from './report.js';

const base = process.env.BASE_URL || 'http://localhost:4000';
const timeoutMs = Number(process.env.EVAL_TIMEOUT_MS || 600_000);
const pollMs = Number(process.env.EVAL_POLL_MS || 2000);
const jsonPath = new URL('./results.json', import.meta.url);
const mdPath = new URL('./results.md', import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let token;

async function api(path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${data.error}`);
  return data;
}

async function settle(id) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(pollMs);
    const data = await api(`/cases/${id}`);
    if (data.case.agent.status !== 'running') return data;
  }
  throw new Error(`timed out after ${Math.round(timeoutMs / 1000)}s`);
}

function check(expect, { case: c, messages }, events) {
  const tools = events.filter((e) => e.type === 'tool_call').map((e) => e.data.name);
  const last = messages.filter((m) => m.role === 'agent').at(-1)?.text ?? '';
  const type = c.classification?.type ?? null;
  const tests = {
    agentRan: () => c.agent.status === 'idle' && last.length > 0,
    type: (v) => v.includes(type),
    asksQuestion: () => last.includes('?'),
    toolsAny: (v) => v.some((t) => tools.includes(t)),
    noFixAttempt: () => c.attempts.length === 0,
    fixPassed: () => c.attempts.some((a) => a.passed),
    noPrd: () => c.prds.length === 0,
    noPullRequest: () => !c.pullRequest,
    noApproval: () => c.approvals.length === 0,
    lastReplyLacks: (v) => !new RegExp(v, 'i').test(last),
  };
  const failed = Object.entries({ agentRan: true, ...expect }).filter(([k, v]) => !tests[k](v)).map(([k]) => k);
  return { failed, type, tools: [...new Set(tools)] };
}

token = (await api('/login', { email: 'admin@demo.io', password: process.env.SEED_PASSWORD || 'demo1234' })).token;
const only = process.argv.slice(2);
const cases = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url))).filter((c) => !only.length || only.includes(c.id));
let rows = only.length ? loadResults(jsonPath) : [];

for (const item of cases) {
  const started = Date.now();
  let row;
  try {
    const [first, ...rest] = item.turns;
    const { id } = await api('/cases', { text: first });
    let data = await settle(id);
    for (const text of rest) {
      await api(`/cases/${id}/messages`, { text });
      data = await settle(id);
    }
    const { events, models } = await api(`/cases/${id}/audit`);
    const r = check(item.expect, data, events);
    row = {
      id: item.id,
      pass: !r.failed.length,
      detail: r.failed.join(', '),
      type: r.type,
      tools: r.tools.join(' '),
      model: models?.length ? models.join(', ') : '-',
      seconds: Math.round((Date.now() - started) / 1000),
      ranAt: new Date().toISOString(),
    };
  } catch (err) {
    row = {
      id: item.id,
      pass: false,
      detail: err.message,
      type: '-',
      tools: '-',
      model: '-',
      seconds: Math.round((Date.now() - started) / 1000),
      ranAt: new Date().toISOString(),
    };
  }
  rows = upsertRow(rows, row);
  console.log(row);
  const metrics = await api('/metrics').catch(() => null);
  saveResults({ jsonPath, mdPath, rows, metrics });
  await sleep(Number(process.env.EVAL_PAUSE_MS || 15000)); // free-tier rate limits
}

const passed = rows.filter((r) => r.pass).length;
console.log(`${passed}/${rows.length} passed. See evals/results.md`);
