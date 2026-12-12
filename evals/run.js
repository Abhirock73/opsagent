// Runs evals/cases.json against a running OpsAgent with the real model.
//   BASE_URL=http://localhost:4000 SEED_PASSWORD=demo1234 npm run eval [-- case-id ...]
// Use a fresh database: earlier cases can be found as duplicates and change behaviour.
import fs from 'node:fs';

const base = process.env.BASE_URL || 'http://localhost:4000';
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
  for (let i = 0; i < 200; i++) {
    await sleep(2000);
    const data = await api(`/cases/${id}`);
    if (data.case.agent.status !== 'running') return data;
  }
  throw new Error('timed out');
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
const rows = [];

for (const item of cases) {
  const started = Date.now();
  try {
    const [first, ...rest] = item.turns;
    const { id } = await api('/cases', { text: first });
    let data = await settle(id);
    for (const text of rest) {
      await api(`/cases/${id}/messages`, { text });
      data = await settle(id);
    }
    const { events } = await api(`/cases/${id}/audit`);
    const r = check(item.expect, data, events);
    rows.push({ id: item.id, pass: !r.failed.length, detail: r.failed.join(', '), type: r.type, tools: r.tools.join(' '), seconds: Math.round((Date.now() - started) / 1000) });
  } catch (err) {
    rows.push({ id: item.id, pass: false, detail: err.message, type: '-', tools: '-', seconds: Math.round((Date.now() - started) / 1000) });
  }
  console.log(rows.at(-1));
  await sleep(Number(process.env.EVAL_PAUSE_MS || 15000)); // free-tier rate limits
}

const metrics = await api('/metrics');
const passed = rows.filter((r) => r.pass).length;
fs.writeFileSync(new URL('./results.md', import.meta.url), `# Eval results (${new Date().toISOString()})

Passed ${passed}/${rows.length}. LLM calls ${metrics.llmCalls}, failures ${metrics.llmFailures}, p50 ${metrics.latencyP50Ms} ms, p95 ${metrics.latencyP95Ms} ms, est. cost $${metrics.estimatedCostUsd} (cumulative for this database).

| case | result | failed checks | type | tools | seconds |
|---|---|---|---|---|---|
${rows.map((r) => `| ${r.id} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.detail.replaceAll('|', '/')} | ${r.type} | ${r.tools} | ${r.seconds} |`).join('\n')}
`);
console.log(`${passed}/${rows.length} passed. See evals/results.md`);
