import bcrypt from 'bcryptjs';
import { User, Knowledge } from './models.js';

export const USERS = [
  ['ops@demo.io', 'Ravi (Ops)', 'requester'],
  ['lead@demo.io', 'Meera (Collections Head)', 'requester'],
  ['pm@demo.io', 'Priya (PM)', 'product'],
  ['eng@demo.io', 'Arjun (Engineer)', 'engineer'],
  ['admin@demo.io', 'Admin', 'admin'],
];

const KNOWLEDGE = [
  ['business_rule', 'Recovery calling hours', 'Recovery calls to borrowers are permitted only between 08:00 and 19:00 IST (RBI recovery-agent conduct rules). The dialer must block calls outside this window. Any change needs written compliance sign-off.'],
  ['business_rule', 'Definition of collections', 'Collections on any dashboard or report count only payments with status SUCCESS. REVERSED and FAILED are excluded. The business day is the Asia/Kolkata calendar day. Timestamps are stored in UTC.'],
  ['doc', 'Dashboard metrics', 'The collection dashboard shows count and total per business day. It is computed in src/metrics.js. Finance reconciles against the ledger report job.'],
  ['doc', 'WhatsApp operations', 'Messages use pre-approved templates. A REJECTED or PAUSED template must be fixed and resubmitted by the operations team in the provider console; this is not a code bug. Customers without opt-in are never messaged.'],
  ['doc', 'Current capabilities', 'Available: collection dashboard, auto dialer with priority queue, WhatsApp templates. Not available: report download or export, AI call summaries, agent assist, disposition suggestions.'],
  ['past_case', 'Reports wanted as CSV', 'Operations asked for downloadable reports earlier. No export exists; it was never built.'],
];

export async function seed(password = process.env.SEED_PASSWORD || 'demo1234') {
  if (!(await User.findOne({}))) {
    const passwordHash = await bcrypt.hash(password, 10);
    await User.create(USERS.map(([email, name, role]) => ({ email, name, role, passwordHash })));
  }
  if (!(await Knowledge.findOne({}))) {
    await Knowledge.create(KNOWLEDGE.map(([kind, title, body]) => ({ kind, title, body })));
  }
}
