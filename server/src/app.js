import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Case, Event, Knowledge, LlmCall, Message, Notification, User, asText } from './models.js';
import { logEvent, verifyChain } from './audit.js';
import { runAgent } from './agent.js';
import * as wf from './workflow.js';

const { HttpError } = wf;
const STAFF = ['product', 'engineer', 'admin'];
const stripTech = (s) =>
  String(s ?? '')
    .replace(/```[\s\S]*?```/g, '[redacted]')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(?:[\w.-]+\/)*[\w.-]+\.(?:js|jsx|ts|tsx|json|log|md|yaml|yml)\b|(?:src|data|logs|test|sandbox|server|client)\/[\w./-]*/gi, '[redacted]')
    .replace(/\b[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*\([^)\n]*\)/g, '[redacted]')
    .replace(/[\w.$()]+\s*(?:===|!==|=>)\s*(?:'[^']*'|"[^"]*"|[\w.$()]+)/g, '[redacted]')
    .replace(/\b(?:const|let|var)\s+[a-zA-Z_$][\w$]*\s*=[^;\n]+;?/g, '[redacted]');

export function createApp({ generate, jwtSecret, openPr }) {
  const app = express();
  app.set('trust proxy', 1); // real client IP behind the host's proxy
  app.use(express.json({ limit: '100kb' }));

  const start = (caseId, userId, trigger) => {
    runAgent(caseId, { generate, userId, trigger }).catch((err) => console.error('agent run', err));
  };

  // Small in-memory limiter: protects the free LLM quota and slows password guessing.
  const hits = new Map();
  const limit = (name, max) => (req, _res, next) => {
    const key = `${name}:${req.user?.id ?? req.ip}`;
    const recent = (hits.get(key) ?? []).filter((t) => Date.now() - t < 60_000);
    if (recent.length >= max) return next(new HttpError(429, 'Too many requests, wait a minute'));
    hits.set(key, [...recent, Date.now()]);
    next();
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  app.post('/api/login', limit('login', 20), async (req, res) => {
    const user = await User.findOne({ email: String(req.body.email ?? '') });
    if (!user || !(await bcrypt.compare(String(req.body.password ?? ''), user.passwordHash))) {
      throw new HttpError(401, 'Wrong email or password');
    }
    const profile = { id: user.id, name: user.name, role: user.role, email: user.email };
    res.json({ token: jwt.sign({ id: user.id }, jwtSecret, { expiresIn: '12h' }), user: profile });
  });

  app.use('/api', async (req, _res, next) => {
    let payload;
    try {
      payload = jwt.verify((req.headers.authorization ?? '').replace('Bearer ', ''), jwtSecret);
    } catch {
      return next(new HttpError(401, 'Please log in'));
    }
    req.user = await User.findById(payload.id);
    next(req.user ? undefined : new HttpError(401, 'Please log in'));
  });

  const isStaff = (u) => STAFF.includes(u.role);
  const loadCase = async (req) => {
    const c = /^[a-f0-9]{24}$/.test(req.params.id) ? await Case.findById(req.params.id) : null;
    const allowed = c && (isStaff(req.user) || c.requesterId === req.user.id || c.participantIds.includes(req.user.id));
    if (!allowed) throw new HttpError(404, 'Case not found');
    return c;
  };

  // Human decisions must not race with a running agent writing the same case.
  const loadIdle = async (req) => {
    const c = await loadCase(req);
    if (c.agent.status === 'running') throw new HttpError(409, 'OpsAgent is working on this case, try again in a moment');
    return c;
  };

  // Requesters see progress, not raw records, code, or internal attempts.
  const view = (c, user) => {
    const o = c.toObject();
    o.id = c.id;
    o.attempts = o.attempts.map(({ patched, ...a }) => a);
    if (!isStaff(user)) {
      delete o.evidence;
      delete o.attempts;
      delete o.pullRequest;
      delete o.escalation;
      o.facts = o.facts
        .map((f) => ({ ...f, key: stripTech(f.key).trim(), value: stripTech(f.value).trim() }))
        .filter((f) => f.key && f.value);
      if (o.classification?.reason) {
        o.classification = { ...o.classification, reason: stripTech(o.classification.reason) };
      }
      o.classificationHistory = o.classificationHistory.map((h) => ({ ...h, reason: stripTech(h.reason) }));
    }
    return o;
  };

  app.get('/api/cases', async (req, res) => {
    const all = await Case.find({}).sort({ updatedAt: -1 });
    const mine = all.filter((c) => isStaff(req.user) || c.requesterId === req.user.id || c.participantIds.includes(req.user.id));
    res.json(mine.map((c) => ({ id: c.id, title: c.title, status: c.status, type: c.classification?.type ?? null, pending: c.approvals.filter((a) => a.status === 'pending').length })));
  });

  const messageText = (req) => {
    const text = String(req.body.text ?? '').trim();
    if (!text || text.length > 4000) throw new HttpError(400, 'Message must be 1-4000 characters');
    return text;
  };

  const addMessage = async (c, user, text) => {
    await Message.create({ caseId: c.id, authorId: user.id, authorName: user.name, role: user.role, text });
    await logEvent(c.id, user.name, 'message', { text });
  };

  app.post('/api/cases', limit('llm', 10), async (req, res) => {
    const text = messageText(req);
    const injectFailure = Boolean(req.body.injectFailure) && isStaff(req.user);
    const c = await Case.create({ title: text.slice(0, 90), requesterId: req.user.id, participantIds: [], agent: { status: 'running', cycle: 0, injectFailure } });
    await addMessage(c, req.user, text);
    start(c.id, req.user.id);
    res.status(201).json({ id: c.id });
  });

  app.get('/api/cases/:id', async (req, res) => {
    const c = await loadCase(req);
    const messages = await Message.find({ caseId: c.id }).sort({ createdAt: 1 }).lean();
    if (!isStaff(req.user)) {
      for (const m of messages) if (m.role === 'agent') m.text = stripTech(m.text);
    }
    res.json({ case: view(c, req.user), messages });
  });

  app.post('/api/cases/:id/messages', limit('llm', 10), async (req, res) => {
    const c = await loadCase(req);
    await addMessage(c, req.user, messageText(req));
    start(c.id, req.user.id);
    res.status(202).json({ ok: true });
  });

  app.post('/api/cases/:id/retry', limit('llm', 10), async (req, res) => {
    const c = await loadCase(req);
    if (c.agent.status !== 'failed') throw new HttpError(409, 'Nothing to retry');
    start(c.id, c.agent.userId ?? req.user.id, c.agent.lastTrigger);
    res.status(202).json({ ok: true });
  });

  app.post('/api/cases/:id/participants', async (req, res) => {
    const c = await loadCase(req);
    const other = await User.findOne({ email: String(req.body.email ?? '') });
    if (!other) throw new HttpError(404, 'No user with that email');
    if (!c.participantIds.includes(other.id)) c.participantIds.push(other.id);
    await c.save();
    await logEvent(c.id, req.user.name, 'participant_added', { email: other.email });
    res.json({ ok: true });
  });

  app.post('/api/cases/:id/approvals/:approvalId', async (req, res) => {
    const c = await loadIdle(req);
    const trigger = await wf.decideApproval(c, req.user, req.params.approvalId, req.body.approve === true, String(req.body.comment ?? ''), openPr ? { openPr } : {});
    if (trigger) start(c.id, req.user.id, trigger);
    res.json({ ok: true });
  });

  app.post('/api/cases/:id/conflicts/:conflictId', async (req, res) => {
    const c = await loadIdle(req);
    const trigger = await wf.resolveConflict(c, req.user, req.params.conflictId, req.body.choice, req.body.statement);
    start(c.id, req.user.id, trigger);
    res.json({ ok: true });
  });

  app.patch('/api/cases/:id/tickets/:ticketId', async (req, res) => {
    await wf.updateTicket(await loadIdle(req), req.user, req.params.ticketId, req.body);
    res.json({ ok: true });
  });

  app.post('/api/cases/:id/deployed', async (req, res) => {
    await wf.markDeployed(await loadIdle(req), req.user);
    res.json({ ok: true });
  });

  app.post('/api/cases/:id/validate', async (req, res) => {
    const c = await loadIdle(req);
    const trigger = await wf.validateOutcome(c, req.user, req.body.solved === true, String(req.body.note ?? ''));
    if (trigger) start(c.id, req.user.id, trigger);
    res.json({ ok: true });
  });

  app.post('/api/cases/:id/feedback', async (req, res) => {
    await wf.giveFeedback(await loadIdle(req), req.user, req.body);
    res.json({ ok: true });
  });

  app.get('/api/cases/:id/audit', async (req, res) => {
    const c = await loadCase(req);
    if (!isStaff(req.user)) throw new HttpError(403, 'Staff only');
    const calls = await LlmCall.find({ caseId: c.id }).lean();
    const okModels = calls.filter((x) => x.ok).map((x) => x.model);
    const models = [...new Set(okModels.length ? okModels : calls.map((x) => x.model))];
    res.json({ integrity: await verifyChain(c.id), events: await Event.find({ caseId: c.id }).sort({ seq: 1 }).lean(), models });
  });

  app.get('/api/notifications', async (req, res) => {
    const all = await Notification.find({}).sort({ createdAt: -1 }).limit(200).lean();
    res.json(all.filter((n) => n.userId === req.user.id || n.role === req.user.role).slice(0, 20));
  });

  const staffOnly = (req, _res, next) => next(isStaff(req.user) ? undefined : new HttpError(403, 'Staff only'));

  app.get('/api/knowledge', staffOnly, async (_req, res) => res.json(await Knowledge.find({}).sort({ updatedAt: -1 }).lean()));
  app.post('/api/knowledge', staffOnly, async (req, res) => {
    const { kind, title, body } = req.body;
    res.status(201).json(await Knowledge.create({ kind, title: asText(title), body: asText(body) }));
  });
  app.patch('/api/knowledge/:kid', staffOnly, async (req, res) => {
    await Knowledge.updateOne({ _id: req.params.kid }, { status: req.body.status === 'outdated' ? 'outdated' : 'active' });
    res.json({ ok: true });
  });

  app.post('/api/followups/run', staffOnly, async (req, res) => {
    res.json({ sent: await wf.runFollowUps({ staleMs: req.body.now ? 1 : undefined }) });
  });

  app.get('/api/metrics', staffOnly, async (_req, res) => {
    const calls = await LlmCall.find({}).lean();
    const cases = await Case.find({}).lean();
    const sum = (k) => calls.reduce((s, c) => s + (c[k] ?? 0), 0);
    const latencies = calls.filter((c) => c.ok).map((c) => c.latencyMs).sort((a, b) => a - b);
    const attempts = cases.flatMap((c) => c.attempts);
    res.json({
      llmCalls: calls.length,
      llmFailures: calls.filter((c) => !c.ok).length,
      inputTokens: sum('inputTokens'),
      outputTokens: sum('outputTokens'),
      // Paid-tier list price of the default model; override with env vars.
      estimatedCostUsd: Number(((sum('inputTokens') * Number(process.env.PRICE_IN ?? 0.75) + sum('outputTokens') * Number(process.env.PRICE_OUT ?? 3.75)) / 1e6).toFixed(4)),
      latencyP50Ms: latencies[Math.floor(latencies.length * 0.5)] ?? 0,
      latencyP95Ms: latencies[Math.floor(latencies.length * 0.95)] ?? 0,
      cases: cases.length,
      byStatus: cases.reduce((m, c) => ({ ...m, [c.status]: (m[c.status] ?? 0) + 1 }), {}),
      humanCorrections: cases.flatMap((c) => c.classificationHistory).filter((h) => h.by !== 'agent').length,
      fixAttemptsPassed: attempts.filter((a) => a.passed).length,
      fixAttemptsFailed: attempts.filter((a) => !a.passed).length,
    });
  });

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (fs.existsSync(dist)) app.use(express.static(dist));

  app.use((err, _req, res, _next) => {
    const status = err.status ?? (err.name === 'ValidationError' ? 400 : 500);
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong' : err.message });
  });
  return app;
}
