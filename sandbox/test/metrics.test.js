import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionSummary } from '../src/metrics.js';

test('sums successful payments of a day', () => {
  const r = collectionSummary([
    { paidAt: '2026-12-10T06:00:00Z', amount: 100, status: 'SUCCESS' },
    { paidAt: '2026-12-10T07:00:00Z', amount: 50, status: 'FAILED' },
  ], '2026-12-10');
  assert.equal(r.total, 100);
  assert.equal(r.count, 1);
});
