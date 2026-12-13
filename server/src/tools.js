// Tools the model can call. The model chooses WHAT to do; every rule about what
// is ALLOWED lives here in code, so a wrong or manipulated model cannot skip it.
import crypto from 'node:crypto';
import * as sandbox from './sandbox.js';
import { Message, asText } from './models.js';
import { searchKnowledge, findSimilarCases } from './knowledge.js';
import { logEvent, notify } from './audit.js';

export const MAX_FIX_ATTEMPTS = 2;
const TYPES = ['bug', 'feature', 'enhancement', 'configuration', 'duplicate'];

const str = (description) => ({ type: 'string', description });
const list = (items, description) => ({ type: 'array', items, description });
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const decl = (name, description, properties, required) => ({
  name,
  description,
  ...(properties ? { parameters: obj(properties, required) } : {}),
});

export const declarations = [
  decl('set_classification', 'Set or revise the request type. Call again whenever new evidence changes it.', {
    type: { type: 'string', enum: TYPES },
    confidence: { type: 'number', description: '0 to 1' },
    reason: str('Explanation shown to users'),
  }),
  decl('record_facts', 'Remember facts learned, so they are never asked again.', {
    facts: list(obj({ key: str('short key'), value: str('value') }), 'facts'),
  }),
  decl('search_knowledge', 'Search business rules, docs, past bugs, PRDs and human corrections.', { query: str('query') }),
  decl('find_similar_cases', 'Look for duplicate or recurring cases.', { query: str('query') }),
  decl('mark_duplicate', 'Link this case to an existing one returned by find_similar_cases.', {
    case_id: str('id'),
    reason: str('why it is the same problem'),
  }),
  decl('search_logs', 'Search application logs. Words are OR matched.', { query: str('words') }),
  decl('query_records', 'Read-only database query.', {
    collection: { type: 'string', enum: ['payments', 'customers'] },
    filter_field: str('optional field name'),
    filter_value: str('optional value'),
  }, ['collection']),
  decl('call_app_api', 'Call the application read-only to reproduce behaviour.', {
    operation: { type: 'string', enum: ['dashboard_summary', 'can_call', 'whatsapp_check'] },
    date: str('YYYY-MM-DD for dashboard_summary'),
    time: str('HH:MM IST for can_call'),
    customerId: str('for whatsapp_check'),
    template: str('for whatsapp_check'),
  }, ['operation']),
  decl('list_source', 'List source and config files.'),
  decl('read_source', 'Read one source or config file.', { path: str('path') }),
  decl('propose_fix', 'Validate a code fix on a throwaway copy. Never touches production.', {
    hypothesis: str('root cause'),
    path: str('file under src/'),
    edits: list(obj({ find: str('exact existing text, unique'), replace: str('new text') }), 'edits'),
    regression_test: str("Complete ES module for test/regression.test.js using node:test and node:assert/strict, importing from '../src/...'. Must fail on current code and pass after the fix."),
  }),
  decl('request_pull_request', 'After a validated fix, ask an engineer to approve opening a pull request.', {
    title: str('title'),
    summary: str('what, why, evidence, risk'),
  }),
  decl('resolve_without_code', 'The behaviour is intentional or a configuration/operational matter. Needs evidence first.', {
    kind: { type: 'string', enum: ['intentional_behaviour', 'configuration'] },
    explanation: str('plain language, with the evidence'),
    recommended_action: str('who should do what'),
  }),
  decl('escalate', 'Hand over to engineering with the full investigation.', {
    reason: str('why you cannot resolve it'),
    findings: str('what is known and ruled out'),
    next_steps: str('suggested next steps'),
  }),
  decl('record_requirement', 'Record one requirement statement made by the CURRENT speaker.', {
    topic: str('short stable key, reuse existing topics'),
    statement: str('the requirement'),
    conflicts_with: str('id of an existing requirement this contradicts, if any'),
  }, ['topic', 'statement']),
  decl('save_prd', 'Create a new PRD version. Requirements are attached automatically from the case.', {
    title: str('title'),
    problem: str('business problem'),
    users: list(str('user'), 'affected users'),
    current_capabilities: list(str('item'), 'existing capabilities and dependencies'),
    alternatives: list(str('item'), 'alternatives considered'),
    solution: str('proposed solution'),
    edge_cases: list(str('item'), 'edge cases'),
    open_questions: list(str('item'), 'unanswered questions'),
    assumptions: list(str('item'), 'assumptions not yet confirmed'),
    acceptance_criteria: list(str('item'), 'testable criteria'),
    success_metrics: list(str('item'), 'measurable metrics with target or "baseline needed"'),
  }),
  decl('request_prd_approval', 'Ask a product manager to approve the latest PRD version.'),
  decl('create_tickets', 'Create engineering tickets for an APPROVED PRD.', {
    tickets: list(obj({
      title: str('title'),
      description: str('description'),
      depends_on: list(str('title of another ticket'), 'dependencies'),
    }, ['title', 'description']), 'tickets'),
  }),
];

const newId = (prefix) => `${prefix}-${crypto.randomBytes(3).toString('hex')}`;
export const latestPrd = (c) => c.prds.at(-1);
export const openConflicts = (c) => c.conflicts.filter((x) => x.status === 'open');

export function addApproval(c, type, role, summary, payload) {
  for (const a of c.approvals) if (a.type === type && a.status === 'pending') a.status = 'superseded';
  const approval = { id: newId('apr'), type, role, summary, payload, status: 'pending', requestedAt: new Date().toISOString() };
  c.approvals.push(approval);
  c.status = 'awaiting_approval';
  c.markModified('approvals');
  return approval;
}

export async function escalateCase(c, details) {
  c.status = 'escalated';
  c.escalation = {
    ...details,
    at: new Date().toISOString(),
    classification: c.classification,
    facts: c.facts,
    attempts: c.attempts.map(({ n, hypothesis, file, stage, passed, output }) => ({ n, hypothesis, file, stage, passed, output })),
    evidence: c.evidence.map((e) => e.summary),
  };
  await notify({ role: 'engineer', caseId: c.id, text: `Escalated: ${c.title}. ${details.reason}` });
}

function addEvidence(c, tool, args, result) {
  c.evidence.push({
    at: new Date().toISOString(),
    tool,
    args,
    summary: `${tool}(${JSON.stringify(args)})`,
    result: JSON.stringify(result).slice(0, 2500),
  });
}

// ctx: { case, user (who sent the triggering message), flags }
const handlers = {
  async set_classification({ case: c }, { type, confidence, reason }) {
    if (!TYPES.includes(type)) return { error: 'invalid type' };
    if (c.classification?.lockedByHuman && type !== c.classification.type) {
      return { error: `A human set this to "${c.classification.type}". Explain your disagreement in your reply instead of changing it.` };
    }
    if (c.classification?.type !== type) {
      c.classificationHistory.push({ from: c.classification?.type ?? null, to: type, reason, by: 'agent', at: new Date().toISOString() });
    }
    c.classification = { ...c.classification, type, confidence, reason };
    return { ok: true };
  },

  async record_facts({ case: c, user }, { facts = [] }) {
    const codeOrPath = /`|(?:src|data)\/|\.(?:js|json)\b/i;
    for (const { key, value } of facts) {
      if (codeOrPath.test(`${key ?? ''} ${value ?? ''}`)) {
        return { error: 'Do not include file paths or code in facts; use plain business language.' };
      }
    }
    for (const { key, value } of facts) {
      const k = String(key ?? '').trim();
      const v = String(value ?? '').trim();
      if (!k || !v) continue;
      const old = c.facts.find((f) => f.key === k);
      if (!old) c.facts.push({ key: k, value: v, by: user.name });
      else if (old.value !== v) {
        old.history = [...(old.history ?? []), { value: old.value, by: old.by }];
        Object.assign(old, { value: v, by: user.name });
      }
    }
    c.markModified('facts');
    return { ok: true };
  },

  search_knowledge: async (_ctx, { query }) => ({ results: await searchKnowledge(query) }),

  async find_similar_cases({ case: c }, { query }) {
    return { results: await findSimilarCases(query, c.id) };
  },

  async mark_duplicate({ case: c }, { case_id, reason }) {
    const found = await findSimilarCases(c.title + ' ' + reason, c.id);
    if (!found.some((f) => f.caseId === case_id)) return { error: 'Not a similar case. Use find_similar_cases first.' };
    c.duplicateOf = case_id;
    c.status = 'duplicate';
    await handlers.set_classification({ case: c }, { type: 'duplicate', confidence: 0.8, reason });
    return { ok: true, note: 'Requester can reopen if this is not the same problem.' };
  },

  search_logs: async (_ctx, { query }) => sandbox.searchLogs(query),
  query_records: async (_ctx, { collection, filter_field, filter_value }) =>
    sandbox.queryRecords(collection, filter_field ? { [filter_field]: filter_value } : {}),
  call_app_api: async (_ctx, { operation, ...args }) => sandbox.callAppApi(operation, args),
  list_source: async () => ({ files: sandbox.listSource() }),
  read_source: async (_ctx, { path }) => sandbox.readSource(path),

  async propose_fix({ case: c, flags }, { hypothesis, path, edits = [], regression_test }) {
    if (c.classification?.type !== 'bug') return { error: 'Classify as bug first.' };
    const humanMsgs = (await Message.find({ caseId: c.id }).sort({ createdAt: 1 }).lean()).filter((m) => m.role !== 'agent');
    const hasNumberOrDate = /\d|\b(?:today|yesterday|january|february|march|april|june|july|august|september|october|november|december)\b/i;
    if (humanMsgs.length < 2 && !hasNumberOrDate.test(humanMsgs[0]?.text ?? '')) {
      return { error: 'Ask the reporter to confirm which date, screen, or expected value they mean before calling propose_fix.' };
    }
    const failed = c.attempts.filter((a) => !a.passed && a.cycle === c.agent.cycle).length;
    if (failed >= MAX_FIX_ATTEMPTS) return { error: 'Attempt limit reached. The case is escalated.' };
    let applied = edits;
    let injected = false;
    if (flags.injectFailure && edits.length) {
      // Fault injection for demos: break the patch so validation must catch it.
      applied = edits.map((e, i) => (i === 0 ? { ...e, replace: `${e.replace}\nthrow new Error('injected fault');` } : e));
      injected = true;
    }
    const result = await sandbox.validateFix({ file: path, edits: applied, regressionTest: regression_test });
    const { patched, ...report } = result;
    c.attempts.push({ n: c.attempts.length + 1, cycle: c.agent.cycle, hypothesis, file: path, edits: applied, regressionTest: regression_test, injectedFault: injected, ...report, patched });
    if (!result.passed && failed + 1 >= MAX_FIX_ATTEMPTS) {
      await escalateCase(c, {
        reason: `${MAX_FIX_ATTEMPTS} fix attempts failed validation.`,
        findings: c.attempts.map((a) => `Attempt ${a.n}: ${a.hypothesis} -> failed at ${a.stage}`).join('\n'),
        next_steps: 'Engineer to review the attempts, test output and evidence attached to this case.',
      });
      return { ...report, escalated: true, note: 'Limit reached; escalated automatically. Tell the requester.' };
    }
    return result.passed
      ? report
      : { ...report, attemptsLeft: MAX_FIX_ATTEMPTS - failed - 1, note: 'Re-check your assumptions with more evidence before retrying.' };
  },

  async request_pull_request({ case: c }, { title, summary }) {
    const good = c.attempts.at(-1);
    if (!good?.passed) return { error: 'The latest fix attempt has not passed validation.' };
    addApproval(c, 'pull_request', 'engineer', title, { title, summary, attempt: good.n });
    await notify({ role: 'engineer', caseId: c.id, text: `PR approval needed: ${title}` });
    return { ok: true, note: 'Waiting for an engineer. Nothing has been deployed.' };
  },

  async resolve_without_code({ case: c }, { kind, explanation, recommended_action }) {
    if (!c.evidence.length) return { error: 'Gather evidence (logs, config, API, knowledge) first.' };
    c.resolution = { kind, explanation, recommendedAction: recommended_action };
    c.status = 'pending_validation';
    return { ok: true, note: 'Ask the requester to confirm this addresses the original problem.' };
  },

  async escalate({ case: c }, { reason, findings, next_steps }) {
    await escalateCase(c, { reason, findings, next_steps });
    return { ok: true };
  },

  async record_requirement({ case: c, user }, { topic, statement, conflicts_with }) {
    const key = topic.trim().toLowerCase();
    const active = c.requirements.filter((r) => ['proposed', 'agreed'].includes(r.status));
    if (active.some((r) => r.topic === key && r.statement === statement)) return { ok: true, note: 'already recorded' };
    const other = active.find((r) => r.id === conflicts_with) ?? active.find((r) => r.topic === key);
    const req = { id: newId('req'), topic: key, statement, by: user.name, byId: user.id, status: 'proposed', at: new Date().toISOString() };
    if (other && !conflicts_with && other.byId !== user.id) conflicts_with = other.id;
    if (other && (other.byId !== user.id || other.status === 'agreed')) {
      // Never overwrite. Park the new statement and ask a product manager.
      req.status = 'conflicted';
      c.requirements.push(req);
      const conflict = { id: newId('cfl'), topic: key, existingId: other.id, incomingId: req.id, status: 'open' };
      c.conflicts.push(conflict);
      await notify({ role: 'product', caseId: c.id, text: `Conflicting requirements on "${key}": ${other.by} vs ${user.name}` });
      await logEvent(c.id, 'system', 'conflict_opened', { conflict, existing: other.statement, incoming: statement });
      c.markModified('requirements');
      return { ok: true, conflict: conflict.id, existing: other.statement, note: 'Kept the existing requirement. A product manager must decide.' };
    }
    if (other && other.topic === key) other.status = 'superseded'; // same person updating a draft statement
    c.requirements.push(req);
    c.markModified('requirements');
    return { ok: true, id: req.id };
  },

  async save_prd({ case: c }, prd = {}) {
    if (!['feature', 'enhancement'].includes(c.classification?.type)) return { error: 'Classify as feature or enhancement first.' };
    const asList = (v) => {
      if (Array.isArray(v)) return v.map(asText).filter(Boolean);
      const s = asText(v);
      return s ? s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : [];
    };
    const clean = {
      title: asText(prd.title),
      problem: asText(prd.problem),
      solution: asText(prd.solution),
      users: asList(prd.users),
      current_capabilities: asList(prd.current_capabilities),
      alternatives: asList(prd.alternatives),
      edge_cases: asList(prd.edge_cases),
      open_questions: asList(prd.open_questions),
      assumptions: asList(prd.assumptions),
      acceptance_criteria: asList(prd.acceptance_criteria),
      success_metrics: asList(prd.success_metrics),
    };
    if (!clean.acceptance_criteria.length || !clean.success_metrics.length) {
      return { error: 'Acceptance criteria and success metrics are required.' };
    }
    const version = c.prds.length + 1;
    c.prds.push({
      ...clean,
      version,
      // Taken from the case, not the model, so agreed decisions cannot be lost.
      requirements: c.requirements.filter((r) => ['proposed', 'agreed'].includes(r.status)).map((r) => ({ ...r })),
      unresolvedConflicts: openConflicts(c).map((x) => x.topic),
      createdAt: new Date().toISOString(),
    });
    for (const a of c.approvals) if (a.type === 'prd' && a.status === 'pending') a.status = 'superseded';
    c.markModified('approvals');
    return { ok: true, version };
  },

  async request_prd_approval({ case: c }) {
    const prd = latestPrd(c);
    if (!prd) return { error: 'No PRD yet.' };
    if (openConflicts(c).length) return { error: 'Open conflicts must be resolved before approval.' };
    addApproval(c, 'prd', 'product', `PRD v${prd.version}: ${prd.title}`, { version: prd.version });
    await notify({ role: 'product', caseId: c.id, text: `PRD approval needed: ${prd.title} v${prd.version}` });
    return { ok: true };
  },

  async create_tickets({ case: c }, { tickets = [] }) {
    const prd = latestPrd(c);
    const approved = c.approvals.some((a) => a.type === 'prd' && a.status === 'approved' && a.payload.version === prd?.version);
    if (!approved) return { error: 'The latest PRD version is not approved.' };
    if (c.tickets.some((t) => t.prdVersion === prd.version)) return { error: 'Tickets already exist for this version.' };
    for (const t of tickets) {
      c.tickets.push({ id: newId('tkt'), prdVersion: prd.version, title: t.title, description: t.description, dependsOn: t.depends_on ?? [], status: 'todo', blocker: '', updatedAt: new Date().toISOString() });
    }
    c.status = 'in_progress';
    return { ok: true, created: tickets.length };
  },
};

const INVESTIGATIVE = new Set(['search_logs', 'query_records', 'call_app_api', 'read_source', 'search_knowledge']);

export async function executeTool(ctx, name, args = {}) {
  const handler = handlers[name];
  let result;
  if (!handler) result = { error: `Unknown tool ${name}` };
  else {
    try {
      result = await handler(ctx, args);
    } catch (err) {
      result = { error: err.message };
    }
  }
  if (INVESTIGATIVE.has(name) && !result.error) addEvidence(ctx.case, name, args, result);
  for (const field of ['facts', 'requirements', 'conflicts', 'prds', 'approvals', 'tickets', 'evidence', 'attempts', 'classificationHistory']) {
    ctx.case.markModified(field);
  }
  await logEvent(ctx.case.id, 'agent', 'tool_call', { name, args, result: JSON.stringify(result).slice(0, 1500) });
  return result;
}
