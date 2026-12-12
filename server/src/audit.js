import crypto from 'node:crypto';
import { Event, Notification } from './models.js';

const stable = (v) => {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
};

const hashOf = (e) =>
  crypto.createHash('sha256').update(stable([e.caseId, e.seq, e.actor, e.type, e.data, e.at, e.prevHash])).digest('hex');

const queues = new Map();

export function logEvent(caseId, actor, type, data = {}) {
  const run = async () => {
    const last = await Event.findOne({ caseId }).sort({ seq: -1 }).lean();
    const e = {
      caseId,
      seq: (last?.seq ?? 0) + 1,
      actor,
      type,
      data: JSON.parse(JSON.stringify(data)),
      at: new Date().toISOString(),
      prevHash: last?.hash ?? '',
    };
    e.hash = hashOf(e);
    await Event.create(e);
  };
  const next = (queues.get(caseId) ?? Promise.resolve()).then(run, run);
  queues.set(caseId, next);
  return next;
}

export async function verifyChain(caseId) {
  const events = await Event.find({ caseId }).sort({ seq: 1 }).lean();
  let prev = '';
  for (const e of events) {
    if (e.prevHash !== prev || hashOf(e) !== e.hash) return { valid: false, brokenAt: e.seq };
    prev = e.hash;
  }
  return { valid: true, count: events.length };
}

export async function notify({ userId, role, caseId, text, key }) {
  if (key && (await Notification.findOne({ key }))) return false;
  await Notification.create({ userId, role, caseId, text, key });
  return true;
}
