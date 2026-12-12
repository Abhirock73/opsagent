// Known-good fix for the planted dashboard bug. Used by tests and by nothing else:
// the agent never sees this file.
export const METRICS_FIX = {
  path: 'src/metrics.js',
  edits: [{
    find: "const counted = payments.filter((p) => p.status !== 'FAILED' && p.paidAt.slice(0, 10) === date);",
    replace: "const istDay = (t) => new Date(Date.parse(t) + 330 * 60000).toISOString().slice(0, 10);\n  const counted = payments.filter((p) => p.status === 'SUCCESS' && istDay(p.paidAt) === date);",
  }],
  regression_test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionSummary } from '../src/metrics.js';

test('counts only successful payments on the IST business day', () => {
  const r = collectionSummary([
    { paidAt: '2026-12-09T20:00:00Z', amount: 10, status: 'SUCCESS' },
    { paidAt: '2026-12-10T09:00:00Z', amount: 99, status: 'REVERSED' },
  ], '2026-12-10');
  assert.equal(r.total, 10);
});
`,
};
