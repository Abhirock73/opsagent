// Human decisions, ticket tracking, validation, and follow-ups.
import { Case, Knowledge, Message, asText } from './models.js';
import { logEvent, notify } from './audit.js';
import { openPullRequest } from './sandbox.js';

const HOUR = 3_600_000;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const requireRole = (user, ...roles) => {
  if (!roles.includes(user.role) && user.role !== 'admin') throw new HttpError(403, `Needs role: ${roles.join(' or ')}`);
};

const say = (caseId, text) => Message.create({ caseId, authorName: 'OpsAgent', role: 'agent', text });

export async function decideApproval(c, user, approvalId, approve, comment = '', { openPr = openPullRequest } = {}) {
  const a = c.approvals.find((x) => x.id === approvalId);
  if (!a || a.status !== 'pending') throw new HttpError(409, 'No pending approval with that id');
  requireRole(user, a.role);
  let trigger = null;

  if (approve && a.type === 'pull_request') {
    const attempt = c.attempts.find((x) => x.n === a.payload.attempt);
    // Open first: if GitHub fails the approval stays pending and can be retried.
    c.pullRequest = await openPr({
      title: a.payload.title,
      body: `${a.payload.summary}\n\nValidated: regression test failed before and passed after; existing tests pass.\nApproved by ${user.name}. Case ${c.id}.`,
      branch: `opsagent/${c.id}-${a.id}`,
      files: [
        { path: attempt.file, content: attempt.patched },
        { path: `test/regression-${c.id}.test.js`, content: attempt.regressionTest },
      ],
    });
    c.status = 'in_progress';
    await say(c.id, `${user.name} approved the fix. ${c.pullRequest.url ? `Pull request: ${c.pullRequest.url}` : 'A pull request record is attached to the case (GitHub is not configured).'} It still needs review, merge and deployment.`);
  } else if (approve && a.type === 'prd') {
    const prd = c.prds.find((p) => p.version === a.payload.version);
    for (const r of c.requirements) if (prd.requirements.some((x) => x.id === r.id) && r.status === 'proposed') r.status = 'agreed';
    await Knowledge.create({
      kind: 'prd',
      title: asText(prd.title),
      body: [asText(prd.problem), asText(prd.solution)].filter(Boolean).join('\n'),
      sourceCaseId: c.id,
    });
    c.status = 'in_progress';
    trigger = 'The PRD was approved. Create engineering tickets now.';
  } else {
    c.status = 'awaiting_input';
    trigger = `${user.name} rejected "${a.summary}". Reason: ${comment || 'not given'}. Revise your approach.`;
  }

  Object.assign(a, { status: approve ? 'approved' : 'rejected', by: user.name, comment, decidedAt: new Date().toISOString() });
  c.markModified('approvals');
  c.markModified('requirements');
  await c.save();
  await logEvent(c.id, user.name, `approval_${a.status}`, { id: a.id, type: a.type, comment });
  return trigger;
}

export async function resolveConflict(c, user, conflictId, choice, statement) {
  requireRole(user, 'product');
  const conflict = c.conflicts.find((x) => x.id === conflictId && x.status === 'open');
  if (!conflict) throw new HttpError(409, 'No open conflict with that id');
  const existing = c.requirements.find((r) => r.id === conflict.existingId);
  const incoming = c.requirements.find((r) => r.id === conflict.incomingId);
  if (choice === 'existing') incoming.status = 'rejected';
  else if (choice === 'incoming') {
    existing.status = 'superseded';
    incoming.status = 'agreed';
  } else if (choice === 'custom' && statement) {
    existing.status = 'superseded';
    incoming.status = 'superseded';
    c.requirements.push({ id: `${conflict.id}-merged`, topic: conflict.topic, statement, by: user.name, byId: user.id, status: 'agreed', at: new Date().toISOString() });
  } else throw new HttpError(400, 'choice must be existing, incoming, or custom with a statement');
  Object.assign(conflict, { status: 'resolved', choice, resolvedBy: user.name, statement });
  c.markModified('requirements');
  c.markModified('conflicts');
  await c.save();
  await logEvent(c.id, user.name, 'conflict_resolved', { conflictId, choice, statement });
  return `${user.name} resolved the conflict on "${conflict.topic}". Update the PRD if one exists.`;
}

export async function updateTicket(c, user, ticketId, { status, blocker }) {
  requireRole(user, 'engineer', 'product');
  const t = c.tickets.find((x) => x.id === ticketId);
  if (!t) throw new HttpError(404, 'Unknown ticket');
  if (status && !['todo', 'in_progress', 'blocked', 'done'].includes(status)) throw new HttpError(400, 'Bad status');
  if (status === 'done') {
    const waiting = t.dependsOn.filter((title) => c.tickets.some((x) => x.title === title && x.status !== 'done'));
    if (waiting.length) throw new HttpError(409, `Blocked by: ${waiting.join(', ')}`);
  }
  if (status) t.status = status;
  if (blocker !== undefined) t.blocker = blocker;
  t.updatedAt = new Date().toISOString();
  c.markModified('tickets');
  await say(c.id, `Progress: "${t.title}" is now ${t.status}${t.blocker ? ` (blocker: ${t.blocker})` : ''}.`);
  if (c.tickets.every((x) => x.status === 'done')) {
    c.status = 'pending_validation';
    await say(c.id, 'All tickets are done. Please check whether this solves your original problem.');
  }
  await c.save();
  await notify({ userId: c.requesterId, caseId: c.id, text: `Update on "${c.title}": ${t.title} is ${t.status}` });
  await logEvent(c.id, user.name, 'ticket_updated', { ticketId, status, blocker });
}

export async function markDeployed(c, user) {
  requireRole(user, 'engineer');
  if (!c.pullRequest) throw new HttpError(409, 'There is no pull request on this case');
  c.status = 'pending_validation';
  await c.save();
  await say(c.id, 'Engineering reports the fix is deployed. Please check whether your original problem is solved.');
  await logEvent(c.id, user.name, 'marked_deployed', {});
}

export async function validateOutcome(c, user, solved, note = '') {
  if (String(user.id) !== c.requesterId && user.role !== 'admin') throw new HttpError(403, 'Only the requester can validate');
  if (c.status !== 'pending_validation' && !(!solved && ['resolved', 'duplicate', 'escalated'].includes(c.status))) {
    throw new HttpError(409, `Cannot validate a case in status ${c.status}`);
  }
  await logEvent(c.id, user.name, solved ? 'validated' : 'reopened', { note });
  if (solved) {
    c.status = 'resolved';
    await Knowledge.create({
      kind: 'past_case',
      title: asText(c.title),
      body: asText(c.resolution?.explanation ?? c.pullRequest?.body ?? c.prds.at(-1)?.solution ?? note),
      sourceCaseId: c.id,
    });
    await c.save();
    return null;
  }
  c.status = 'awaiting_input';
  c.duplicateOf = null;
  c.resolution = null;
  c.agent = { ...c.agent, cycle: (c.agent.cycle ?? 0) + 1 }; // fresh fix budget
  c.markModified('agent');
  await Knowledge.deleteMany({ kind: 'past_case', sourceCaseId: c.id });
  await c.save();
  return `The requester says the problem is NOT solved: ${note || 'no detail'}. Re-examine your assumptions.`;
}

export async function giveFeedback(c, user, { correctType, note }) {
  requireRole(user, 'product', 'engineer');
  if (!note) throw new HttpError(400, 'A note is required');
  if (correctType) {
    c.classificationHistory.push({ from: c.classification?.type ?? null, to: correctType, reason: note, by: user.name, at: new Date().toISOString() });
    c.classification = { type: correctType, confidence: 1, reason: note, lockedByHuman: true };
    c.markModified('classification');
    c.markModified('classificationHistory');
    await c.save();
  }
  await Knowledge.create({
    kind: 'feedback',
    title: `Correction on: ${asText(c.title)}`,
    body: `${correctType ? `Correct type is ${asText(correctType)}. ` : ''}${asText(note)}`,
    sourceCaseId: c.id,
  });
  await logEvent(c.id, user.name, 'feedback', { correctType, note });
}

/** Chases anything that is waiting on a person. State is in Mongo, so restarts lose nothing. */
export async function runFollowUps({ now = Date.now(), staleMs = 24 * HOUR } = {}) {
  let sent = 0;
  const bucket = Math.floor(now / staleMs);
  const stale = (iso) => now - new Date(iso).getTime() >= staleMs;
  const chase = async (c, to, key, text) => {
    if (await notify({ ...to, caseId: c.id, text, key: `${key}:${bucket}` })) {
      await logEvent(c.id, 'system', 'follow_up', { text });
      sent++;
    }
  };
  for (const c of await Case.find({})) {
    for (const a of c.approvals) {
      if (a.status === 'pending' && stale(a.requestedAt)) await chase(c, { role: a.role }, a.id, `Still waiting for approval: ${a.summary}`);
    }
    for (const x of c.conflicts) {
      if (x.status === 'open') await chase(c, { role: 'product' }, x.id, `Conflict on "${x.topic}" is still open`);
    }
    for (const t of c.tickets) {
      if (t.status === 'blocked') await chase(c, { role: 'product' }, t.id, `Ticket blocked: ${t.title} - ${t.blocker || 'no reason given'}`);
      else if (t.status !== 'done' && stale(t.updatedAt)) await chase(c, { role: 'engineer' }, t.id, `No update on ticket: ${t.title}`);
    }
    if (['gathering', 'awaiting_input', 'investigating', 'pending_validation'].includes(c.status) && stale(c.updatedAt)) {
      await chase(c, { userId: c.requesterId }, c.id, `Waiting for your reply on "${c.title}"`);
    }
  }
  return sent;
}
