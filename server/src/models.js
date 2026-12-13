import mongoose from 'mongoose';

const { Schema } = mongoose;
const Mixed = Schema.Types.Mixed;
const model = (name, def, opts = {}) => mongoose.model(name, new Schema(def, { timestamps: true, minimize: false, ...opts }));

export const ROLES = ['requester', 'product', 'engineer', 'admin'];

export const User = model('User', {
  email: { type: String, unique: true, required: true },
  name: String,
  role: { type: String, enum: ROLES, required: true },
  passwordHash: { type: String, required: true },
});

// One document per problem. It is the persistent workflow state: the agent is
// rebuilt from it on every turn, so nothing important lives only in the LLM context.
export const Case = model('Case', {
  title: String,
  requesterId: { type: String, index: true },
  participantIds: [String],
  status: { type: String, default: 'gathering' },
  classification: { type: Mixed, default: null },
  classificationHistory: { type: [Mixed], default: [] },
  facts: { type: [Mixed], default: [] },
  requirements: { type: [Mixed], default: [] },
  conflicts: { type: [Mixed], default: [] },
  prds: { type: [Mixed], default: [] },
  approvals: { type: [Mixed], default: [] },
  tickets: { type: [Mixed], default: [] },
  evidence: { type: [Mixed], default: [] },
  attempts: { type: [Mixed], default: [] },
  pullRequest: { type: Mixed, default: null },
  resolution: { type: Mixed, default: null },
  escalation: { type: Mixed, default: null },
  duplicateOf: { type: String, default: null },
  agent: { type: Mixed, default: () => ({ status: 'idle' }) },
});

export const Message = model('Message', {
  caseId: { type: String, index: true },
  authorId: String, // null for the agent
  authorName: String,
  role: String,
  text: String,
});

// Append only, hash chained per case so that edits to history are detectable.
export const Event = model('Event', {
  caseId: { type: String, index: true },
  seq: Number,
  actor: String,
  type: String,
  data: Mixed,
  at: String,
  prevHash: String,
  hash: String,
});

export const asText = (v) => {
  if (Array.isArray(v)) return v.map(asText).filter(Boolean).join('\n');
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v ?? '').trim();
};

export const Knowledge = model('Knowledge', {
  kind: { type: String, enum: ['business_rule', 'doc', 'past_case', 'prd', 'feedback'] },
  title: String,
  body: String,
  status: { type: String, enum: ['active', 'outdated'], default: 'active' },
  sourceCaseId: String,
});

export const LlmCall = model('LlmCall', {
  caseId: String,
  model: String,
  inputTokens: Number,
  outputTokens: Number,
  latencyMs: Number,
  ok: Boolean,
  error: String,
});

export const Notification = model('Notification', {
  userId: String,
  role: String,
  caseId: String,
  text: String,
  key: String, // used to avoid repeating the same follow-up
  read: { type: Boolean, default: false },
});
