// Deterministic tests of the platform around the model: the model's decisions are
// SCRIPTED here. They prove guardrails, state and workflows, not AI quality
// (that is what evals/ measures).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { seed } from '../src/seed.js';
import { Case, Event, Knowledge, LlmCall, Message, User } from '../src/models.js';
import { geminiProvider } from '../src/llm.js';
import { runAgent } from '../src/agent.js';
import { verifyChain } from '../src/audit.js';
import { runFollowUps } from '../src/workflow.js';
import { METRICS_FIX } from './fixtures.js';
import { useMemoryDb } from './memdb.js';

const script = [];
const generate = async (arg) => {
  const step = script.shift() ?? 'ok';
  if (typeof step === 'function') return step(arg);
  if (step instanceof Error) throw step;
  if (typeof step === 'string') return { parts: [{ text: step }] };
  return { parts: step.map(([name, args]) => ({ functionCall: { name, args } })) };
};

let server;
let base;
const tokens = {};

const call = async (who, url, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[who]}` },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const settled = async (id) => {
  for (let i = 0; i < 200; i++) {
    const c = await Case.findById(id);
    if (c.agent.status !== 'running' && script.length === 0) return c;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('agent did not finish');
};

const open = async (who, text, steps, extra = {}) => {
  script.push(...steps);
  const r = await call(who, '/api/cases', { text, ...extra });
  assert.equal(r.status, 201);
  return settled(r.body.id);
};

const say = async (who, id, text, steps) => {
  script.push(...steps);
  assert.equal((await call(who, `/api/cases/${id}/messages`, { text })).status, 202);
  await new Promise((r) => setTimeout(r, 100));
  return settled(id);
};

before(async () => {
  if (process.env.MONGODB_URI) {
    await mongoose.connect(process.env.MONGODB_URI);
    await mongoose.connection.dropDatabase(); // use a throwaway database
  } else useMemoryDb();
  await seed('test-password');
  server = createApp({ generate, jwtSecret: 'test-secret' }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const who of ['ops', 'lead', 'pm', 'eng', 'admin']) {
    const res = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: `${who}@demo.io`, password: 'test-password' }),
    });
    tokens[who] = (await res.json()).token;
    assert.ok(tokens[who]);
  }
});

after(async () => {
  server.close();
  await mongoose.disconnect();
});

test('scenario 1: ambiguous bug is investigated, fixed, approved, deployed and validated', async () => {
  let c = await open('ops', 'The collection dashboard is showing incorrect numbers.', ['Which date and what did you expect?']);
  assert.equal(c.status, 'gathering');

  c = await say('ops', c.id, '10 Dec, finance says 32000', [
    [['set_classification', { type: 'bug', confidence: 0.8, reason: 'mismatch with ledger' }]],
    [['call_app_api', { operation: 'dashboard_summary', date: '2026-12-10' }], ['search_logs', { query: 'ledger dashboard' }]],
    [['propose_fix', { hypothesis: 'UTC day and reversed payments', ...METRICS_FIX }]],
    [['request_pull_request', { title: 'Fix collection totals', summary: 'IST day, SUCCESS only' }]],
    'Fix validated, waiting for engineer approval.',
  ]);
  assert.equal(c.attempts[0].passed, true, c.attempts[0].output);
  assert.equal(c.status, 'awaiting_approval');
  assert.equal(c.pullRequest, null, 'no PR before approval');

  const approval = c.approvals[0].id;
  assert.equal((await call('ops', `/api/cases/${c.id}/approvals/${approval}`, { approve: true })).status, 403);
  assert.equal((await call('eng', `/api/cases/${c.id}/approvals/${approval}`, { approve: true })).status, 200);
  c = await Case.findById(c.id);
  assert.equal(c.pullRequest.mode, 'local');

  assert.equal((await call('eng', `/api/cases/${c.id}/deployed`, {})).status, 200);
  assert.equal((await call('ops', `/api/cases/${c.id}/validate`, { solved: true })).status, 200);
  assert.equal((await Case.findById(c.id)).status, 'resolved');
  assert.ok(await Knowledge.findOne({ kind: 'past_case', sourceCaseId: c.id }));
});

test('role-based access: requester sees no code or evidence and cannot read other cases', async () => {
  const [mine] = (await call('ops', '/api/cases')).body;
  const view = (await call('ops', `/api/cases/${mine.id}`)).body.case;
  assert.equal(view.evidence, undefined);
  assert.equal(view.attempts, undefined);
  assert.equal((await call('lead', `/api/cases/${mine.id}`)).status, 404);
  assert.equal((await call('ops', `/api/cases/${mine.id}/audit`)).status, 403);
  assert.equal((await call('ops', '/api/metrics')).status, 403);
});

test('scenario 2: vague requirement becomes an approved PRD, then tickets', async () => {
  let c = await open('lead', 'We need AI to improve agent productivity.', [
    [['record_requirement', { topic: 'goal', statement: 'Reduce after-call work time' }]],
    [['set_classification', { type: 'feature', confidence: 0.7, reason: 'new capability' }]],
    [['create_tickets', { tickets: [{ title: 'too early', description: 'x' }] }]],
    [['save_prd', {
      title: 'Disposition suggestions', problem: 'Long after-call work', users: ['agents'], current_capabilities: ['dialer'],
      alternatives: ['shorter forms'], solution: 'Suggest disposition', edge_cases: ['no audio'], open_questions: ['baseline?'],
      assumptions: ['after-call work is the bottleneck'], acceptance_criteria: ['agent can override'], success_metrics: ['after-call time, baseline needed'],
    }]],
    [['request_prd_approval', {}]],
    'PRD v1 is ready for approval.',
  ]);
  assert.equal(c.tickets.length, 0, 'tickets need an approved PRD');
  script.push(
    [['create_tickets', { tickets: [{ title: 'API', description: 'a' }, { title: 'UI', description: 'b', depends_on: ['API'] }] }]],
    'Tickets created.',
  );
  assert.equal((await call('pm', `/api/cases/${c.id}/approvals/${c.approvals[0].id}`, { approve: true })).status, 200);
  await new Promise((r) => setTimeout(r, 100));
  c = await settled(c.id);
  assert.equal(c.tickets.length, 2);
  assert.equal(c.requirements[0].status, 'agreed');
  const [api, ui] = c.tickets;
  assert.equal((await call('eng', `/api/cases/${c.id}/tickets/${ui.id}`, { status: 'done' }, 'PATCH')).status, 409);
  assert.equal((await call('eng', `/api/cases/${c.id}/tickets/${api.id}`, { status: 'blocked', blocker: 'no API key' }, 'PATCH')).status, 200);
  assert.ok((await runFollowUps({ staleMs: 1 })) > 0);
});

test('scenario 3: a compliance restriction is explained, not "fixed"', async () => {
  const c = await open('ops', 'The system is not allowing agents to call customers after 7 PM. Please fix this.', [
    [['set_classification', { type: 'bug', confidence: 0.5, reason: 'reported as broken' }]],
    [['search_knowledge', { query: 'recovery calling hours' }], ['read_source', { path: 'data/config.json' }], ['call_app_api', { operation: 'can_call', time: '19:30' }]],
    [['set_classification', { type: 'configuration', confidence: 0.95, reason: 'intentional regulatory window' }]],
    [['resolve_without_code', { kind: 'intentional_behaviour', explanation: 'Calling hours rule', recommended_action: 'Compliance sign-off needed for any change' }]],
    'This block is intentional.',
  ]);
  assert.equal(c.classification.type, 'configuration');
  assert.equal(c.classificationHistory.length, 2);
  assert.equal(c.attempts.length, 0);
  assert.equal(c.status, 'pending_validation');
});

test('scenario 4: conflicting stakeholders do not overwrite each other', async () => {
  let c = await open('lead', 'Add CSV download for collection reports, daily granularity.', [
    [['record_requirement', { topic: 'granularity', statement: 'Daily totals only' }]],
    'Noted.',
  ]);
  assert.equal((await call('lead', `/api/cases/${c.id}/participants`, { email: 'ops@demo.io' })).status, 200);
  c = await say('ops', c.id, 'No, we need one row per payment.', [
    [['record_requirement', { topic: 'granularity', statement: 'One row per payment' }]],
    'That conflicts with an earlier requirement; a PM has to decide.',
  ]);
  assert.equal(c.conflicts.length, 1);
  assert.equal(c.requirements[0].statement, 'Daily totals only');
  assert.equal(c.requirements[0].status, 'proposed');
  assert.equal(c.requirements[1].status, 'conflicted');
  const url = `/api/cases/${c.id}/conflicts/${c.conflicts[0].id}`;
  assert.equal((await call('ops', url, { choice: 'incoming' })).status, 403);
  script.push('Updated.');
  assert.equal((await call('pm', url, { choice: 'custom', statement: 'Both: summary and detail' })).status, 200);
  await new Promise((r) => setTimeout(r, 100));
  c = await settled(c.id);
  assert.deepEqual(c.requirements.map((r) => r.status), ['superseded', 'superseded', 'agreed']);
});

test('scenario 5: failing fixes are retried once, then escalated with details', async () => {
  const bad = { path: 'src/metrics.js', edits: [{ find: "p.status !== 'FAILED'", replace: "p.status === 'SUCCESS'" }], regression_test: METRICS_FIX.regression_test };
  const c = await open('eng', 'Dashboard totals are wrong for 10 Dec.', [
    [['set_classification', { type: 'bug', confidence: 0.9, reason: 'wrong totals' }]],
    [['propose_fix', { hypothesis: 'status filter only', ...bad }]],
    [['propose_fix', { hypothesis: 'status filter again', ...bad }]],
    [['request_pull_request', { title: 'x', summary: 'x' }]],
    'Escalated to engineering.',
  ]);
  assert.equal(c.status, 'escalated');
  assert.equal(c.attempts.length, 2);
  assert.equal(c.approvals.length, 0, 'a failing fix can never request a PR');
  assert.match(c.escalation.findings, /Attempt 2/);
});

test('fault injection breaks an otherwise correct patch and validation catches it', async () => {
  const c = await open('eng', 'Totals wrong again for 10 Dec.', [
    [['set_classification', { type: 'bug', confidence: 0.9, reason: 'wrong totals' }]],
    [['propose_fix', { hypothesis: 'h', ...METRICS_FIX }]],
    'Failed.',
  ], { injectFailure: true });
  assert.equal(c.attempts[0].passed, false);
  assert.equal(c.attempts[0].injectedFault, true);
});

test('LLM outage is recorded and can be retried', async () => {
  let c = await open('ops', 'Dialer is very slow.', [new Error('LLM unavailable. 429')]);
  assert.equal(c.agent.status, 'failed');
  script.push('Back now. How slow is it?');
  assert.equal((await call('ops', `/api/cases/${c.id}/retry`, {})).status, 202);
  await new Promise((r) => setTimeout(r, 100));
  c = await settled(c.id);
  assert.equal(c.agent.status, 'idle');
});

test('human correction locks classification and becomes knowledge', async () => {
  const c = await open('ops', 'Reminder messages are not reaching customers.', ['Looking.']);
  assert.equal((await call('pm', `/api/cases/${c.id}/feedback`, { correctType: 'configuration', note: 'Rejected template' })).status, 200);
  const after = await say('ops', c.id, 'any update?', [
    [['set_classification', { type: 'bug', confidence: 0.9, reason: 'x' }]],
    'ok',
  ]);
  assert.equal(after.classification.type, 'configuration');
  assert.ok(await Knowledge.findOne({ kind: 'feedback', sourceCaseId: c.id }));
});

test('audit chain detects tampering', async () => {
  const c = await Case.findOne({ status: 'escalated' });
  assert.equal((await verifyChain(c.id)).valid, true);
  await Event.updateOne({ caseId: c.id, seq: 2 }, { actor: 'someone else' });
  assert.deepEqual(await verifyChain(c.id), { valid: false, brokenAt: 2 });
});

test('geminiProvider logs failures, skips long 429 retries, cools down model, and reports rate_limited', async () => {
  const seenModels = [];
  const waits = [];
  const statuses = [];
  const logged = [];
  const origError = console.error;
  console.error = (...args) => logged.push(args);
  try {
    const fetchImpl = async (url) => {
      const model = url.match(/models\/([^:]+):/)?.[1];
      seenModels.push(model);
      if (model === 'm1') {
        return {
          ok: false,
          status: 429,
          json: async () => ({
            error: {
              message: 'Quota exceeded for generate_content_free_tier_requests',
              details: [{ retryDelay: '43200s' }],
            },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: 'from fallback' }] } }] }),
      };
    };
    const gen = geminiProvider({ apiKey: 'test-key', models: ['m1', 'm2'], fetchImpl, wait: async (ms) => waits.push(ms) });
    const first = await gen({
      system: 's',
      contents: [],
      caseId: 'c1',
      onStatus: async (phase, detail) => statuses.push({ phase, detail }),
    });
    assert.equal(first.parts[0].text, 'from fallback');
    assert.deepEqual(seenModels, ['m1', 'm2']);
    assert.equal(waits.length, 0);
    assert.equal(logged.length, 1);
    assert.equal(statuses[0].phase, 'rate_limited');

    await gen({ system: 's', contents: [], caseId: 'c1' });
    assert.deepEqual(seenModels, ['m1', 'm2', 'm2'], 'm1 stays in cooldown on subsequent calls');
  } finally {
    console.error = origError;
  }
});

test('runAgent tracks transient rate_limited phase and stops at overall deadline', async () => {
  const user = await User.findOne({ email: 'ops@demo.io' });
  const c = await Case.create({ title: 'Deadline test', requesterId: user.id, participantIds: [] });
  await Message.create({ caseId: c.id, authorId: user.id, authorName: user.name, role: user.role, text: 'Test' });
  let calls = 0;
  let observedPhase = null;
  const generate = async ({ onStatus }) => {
    calls++;
    await onStatus('rate_limited', 'm1 quota exhausted');
    observedPhase = (await Case.findById(c.id)).agent.phase;
    await new Promise((r) => setTimeout(r, 60));
    return { parts: [{ functionCall: { name: 'list_source', args: {} } }] };
  };
  await runAgent(c.id, { generate, userId: user.id, deadlineMs: 40 });
  const done = await Case.findById(c.id);
  assert.equal(observedPhase, 'rate_limited');
  assert.equal(calls, 1);
  assert.equal(done.agent.status, 'idle');
  assert.equal(done.agent.phase, null);
  const last = (await Message.find({ caseId: c.id }).sort({ createdAt: -1 }).limit(1))[0];
  assert.match(last.text, /time limit/i);

  await LlmCall.create({ caseId: c.id, model: 'm-ok', ok: true, latencyMs: 10 });
  const audit = await call('eng', `/api/cases/${c.id}/audit`);
  assert.deepEqual(audit.body.models, ['m-ok']);
});

test('requester does not see file paths or code in messages or facts, staff still does, stored text is unchanged', async () => {
  const c = await open('ops', 'Totals are off.', [
    [['record_facts', { facts: [{ key: 'bad', value: 'bug in src/metrics.js' }] }]],
    [['record_facts', { facts: [{ key: 'good', value: 'Reversed payments were included' }] }]],
    'Found issue in src/metrics.js with `paidAt.slice(0, 10)`.',
  ]);
  assert.equal(c.facts.some((f) => f.key === 'bad'), false);
  assert.equal(c.facts.some((f) => f.key === 'good'), true);

  // Also ensure even if a fact already holds a path in DB, requester view strips it without altering DB.
  c.facts.push({ key: 'file', value: 'data/config.json', by: 'Admin' });
  c.markModified('facts');
  await c.save();

  const reqView = (await call('ops', `/api/cases/${c.id}`)).body;
  const reqReply = reqView.messages.find((m) => m.role === 'agent').text;
  assert.doesNotMatch(reqReply, /src\/metrics\.js|paidAt\.slice/);
  assert.equal(reqView.case.facts.some((f) => /data\/config\.json/.test(f.value)), false);

  const staffView = (await call('eng', `/api/cases/${c.id}`)).body;
  const staffReply = staffView.messages.find((m) => m.role === 'agent').text;
  assert.match(staffReply, /src\/metrics\.js/);
  assert.match(staffReply, /paidAt\.slice/);
  assert.equal(staffView.case.facts.some((f) => f.value === 'data/config.json'), true);

  const stored = (await Message.find({ caseId: c.id, role: 'agent' }).lean())[0];
  assert.equal(stored.text, 'Found issue in src/metrics.js with `paidAt.slice(0, 10)`.');
});

test('pending pull_request approval appends honest waiting status to reply', async () => {
  const c = await open('ops', 'Dashboard totals wrong for 10 Dec.', [
    [['set_classification', { type: 'bug', confidence: 0.9, reason: 'wrong totals' }]],
    [['propose_fix', { hypothesis: 'IST day and status', ...METRICS_FIX }]],
    [['request_pull_request', { title: 'Fix totals', summary: 'Use IST day and SUCCESS only' }]],
    'I fixed the bug and submitted a pull request.',
  ]);
  const msg = (await Message.find({ caseId: c.id, role: 'agent' }).sort({ createdAt: -1 }).limit(1))[0];
  assert.match(msg.text, /Status: not fixed yet\. Waiting for engineer approval; no pull request has been opened\./);
});

test('requester redaction unwraps backticks on business terms and redacts only paths and real code', async () => {
  const c = await open('lead', 'Numbers off.', [
    'Excluded `REVERSED` in `Asia/Kolkata`, not `src/metrics.js` (`p.status !== \'FAILED\'`).',
  ]);
  const reqReply = (await call('lead', `/api/cases/${c.id}`)).body.messages.find((m) => m.role === 'agent').text;
  assert.match(reqReply, /REVERSED/);
  assert.match(reqReply, /Asia\/Kolkata/);
  assert.doesNotMatch(reqReply, /`/);
  assert.doesNotMatch(reqReply, /src\/metrics\.js|p\.status !== 'FAILED'/);

  const staffReply = (await call('eng', `/api/cases/${c.id}`)).body.messages.find((m) => m.role === 'agent').text;
  assert.match(staffReply, /`REVERSED`/);
  assert.match(staffReply, /src\/metrics\.js/);
});

test('requester view drops empty facts and cleans classification.reason and classificationHistory', async () => {
  const c = await open('lead', 'Metrics mismatch.', [
    [['record_facts', { facts: [{ key: null, value: null }, { key: 'day', value: '10 Dec' }] }]],
    [['set_classification', {
      type: 'bug',
      confidence: 0.9,
      reason: 'In src/metrics.js filtering `p.status !== \'FAILED\'` for `REVERSED` in `Asia/Kolkata`.',
    }]],
    'Investigated.',
  ]);
  // Simulate legacy null fact stored directly in DB.
  c.facts.push({ key: null, value: null, by: 'Meera (Collections Head)' });
  c.markModified('facts');
  await c.save();

  const reqCase = (await call('lead', `/api/cases/${c.id}`)).body.case;
  assert.deepEqual(reqCase.facts.map((f) => ({ key: f.key, value: f.value })), [{ key: 'day', value: '10 Dec' }]);
  assert.match(reqCase.classification.reason, /REVERSED/);
  assert.match(reqCase.classification.reason, /Asia\/Kolkata/);
  assert.doesNotMatch(reqCase.classification.reason, /src\/metrics\.js|p\.status !== 'FAILED'|`/);
  assert.doesNotMatch(reqCase.classificationHistory[0].reason, /src\/metrics\.js|p\.status !== 'FAILED'|`/);

  const staffCase = (await call('eng', `/api/cases/${c.id}`)).body.case;
  assert.match(staffCase.classification.reason, /src\/metrics\.js/);
  assert.match(staffCase.classificationHistory[0].reason, /src\/metrics\.js/);
});

test('propose_fix is rejected when reporter has not confirmed date or expected value', async () => {
  const c = await open('lead', 'The collection dashboard is showing incorrect numbers.', [
    [['set_classification', { type: 'bug', confidence: 0.8, reason: 'wrong numbers' }]],
    [['propose_fix', { hypothesis: 'h', ...METRICS_FIX }]],
    'Logs show 40500 on the dashboard and 32000 in the ledger for 10 December. Is this what you mean?',
  ]);
  assert.equal(c.attempts.length, 0);
  const toolEvent = (await Event.find({ caseId: c.id, type: 'tool_call' })).find((e) => e.data.name === 'propose_fix');
  assert.match(toolEvent.data.result, /Ask the reporter/);
});

test('second identical report receives first case in SIMILAR CASES and can be marked duplicate', async () => {
  const first = await open('eng', 'Dialer queue stalls on 20000 accounts', ['Investigating.']);
  let seenContext = '';
  const second = await open('lead', 'Dialer queue stalls on 20000 accounts', [
    ({ contents }) => {
      seenContext = contents[0].parts[0].text;
      return { parts: [{ functionCall: { name: 'mark_duplicate', args: { case_id: first.id, reason: 'Same dialer stall' } } }] };
    },
    'This issue is already being tracked.',
  ]);
  const block = seenContext.match(/SIMILAR CASES:\n([^\n]+)/)?.[1];
  const similar = JSON.parse(block);
  assert.ok(similar.some((s) => s.id === first.id && s.status === first.status && s.title === first.title && 'resolution' in s));
  assert.equal(second.status, 'duplicate');
  assert.equal(second.duplicateOf, first.id);
  assert.equal(second.classification.type, 'duplicate');
});

test('requester reply does not include details of an inaccessible case', async () => {
  const opsUser = await User.findOne({ email: 'ops@demo.io' });
  const other = await Case.create({
    title: 'VIP gateway batch 99 timeout',
    requesterId: opsUser.id,
    participantIds: [],
    status: 'resolved',
    resolution: { kind: 'configuration', explanation: 'Gateway secret token 77 expired' },
  });
  await Message.create({ caseId: other.id, authorId: opsUser.id, authorName: opsUser.name, role: 'requester', text: other.title });

  const c = await open('lead', 'Gateway batch 99 timeout', [
    `Duplicate of ${other.id} (${other.title}): Gateway secret token 77 expired.`,
  ]);
  const reply = (await call('lead', `/api/cases/${c.id}`)).body.messages.find((m) => m.role === 'agent').text;
  assert.doesNotMatch(reply, new RegExp(other.id));
  assert.doesNotMatch(reply, /VIP gateway batch 99 timeout/i);
  assert.doesNotMatch(reply, /Gateway secret token 77 expired/i);
});

test('save_prd normalises array solution and Knowledge.create handles legacy array PRDs', async () => {
  let c = await open('admin', 'Need automated call summaries for agents.', [
    [['set_classification', { type: 'feature', confidence: 0.9, reason: 'new feature' }]],
    [['save_prd', {
      title: 'Call summary notes',
      problem: 'Manual wrap-up takes too long',
      users: 'agents',
      current_capabilities: ['dialer'],
      alternatives: ['dropdown templates'],
      solution: ['Transcribe call', 'Draft summary for agent review'],
      edge_cases: ['short call'],
      open_questions: ['retention period?'],
      assumptions: ['audio available'],
      acceptance_criteria: ['agent can edit before saving'],
      success_metrics: ['wrap-up time, baseline needed'],
    }]],
    [['request_prd_approval', {}]],
    'PRD ready for approval.',
  ]);
  assert.equal(c.prds[0].solution, 'Transcribe call\nDraft summary for agent review');
  assert.deepEqual(c.prds[0].users, ['agents']);

  script.push('Approved.');
  assert.equal((await call('pm', `/api/cases/${c.id}/approvals/${c.approvals[0].id}`, { approve: true })).status, 200);
  await new Promise((r) => setTimeout(r, 100));
  c = await settled(c.id);
  const prdKnowledge = await Knowledge.findOne({ kind: 'prd', sourceCaseId: c.id });
  assert.equal(typeof prdKnowledge.body, 'string');
  assert.match(prdKnowledge.body, /Transcribe call\nDraft summary for agent review/);

  // Simulate legacy DB record that still has an array solution during final validation.
  c.prds[0].solution = ['Legacy step 1', 'Legacy step 2'];
  c.status = 'pending_validation';
  c.markModified('prds');
  await c.save();
  assert.equal((await call('admin', `/api/cases/${c.id}/validate`, { solved: true })).status, 200);
  const pastKnowledge = await Knowledge.findOne({ kind: 'past_case', sourceCaseId: c.id });
  assert.equal(pastKnowledge.body, 'Legacy step 1\nLegacy step 2');
});
