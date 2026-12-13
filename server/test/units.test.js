import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateFix, queryRecords, openPullRequest } from '../src/sandbox.js';
import { loadResults, upsertRow, saveResults } from '../../evals/report.js';
import { METRICS_FIX } from './fixtures.js';

const fix = (over = {}) => validateFix({ file: METRICS_FIX.path, edits: METRICS_FIX.edits, regressionTest: METRICS_FIX.regression_test, ...over });
const passingTest = "import test from 'node:test';\ntest('noop', () => {});\n";

test('the correct fix passes the gate', async () => {
  const r = await fix();
  assert.equal(r.passed, true, r.output);
});

test('a test that does not reproduce the bug is rejected', async () => {
  assert.equal((await fix({ regressionTest: passingTest })).stage, 'reproduce');
});

test('a test that merely crashes is not a reproduction', async () => {
  assert.equal((await fix({ regressionTest: "throw new Error('boom')" })).stage, 'reproduce');
});

test('existing tests and config cannot be edited', async () => {
  for (const file of ['test/metrics.test.js', 'data/config.json', '../server/src/app.js']) {
    assert.equal((await fix({ file })).stage, 'rejected');
  }
});

test('code under test cannot write files', async () => {
  const evil = "import fs from 'node:fs';\nimport assert from 'node:assert';\nfs.writeFileSync('/tmp/escaped', 'x');\nassert.fail();";
  const r = await fix({ regressionTest: evil });
  assert.equal(r.passed, false);
  assert.match(r.output, /ERR_ACCESS_DENIED/);
});

test('personal data is removed from records', async () => {
  const r = await queryRecords('customers');
  assert.ok(r.rows.every((row) => !('phone' in row) && !('name' in row)));
});

test('GitHub pull request uses a branch, never the base', async () => {
  const seen = [];
  const fetchImpl = async (url, { method, body }) => {
    seen.push([method, url, body && JSON.parse(body)]);
    return { ok: true, json: async () => ({ object: { sha: 'abc' }, html_url: 'https://example.test/pr/1' }) };
  };
  const pr = await openPullRequest(
    { title: 't', body: 'b', branch: 'opsagent/x', files: [{ path: 'src/metrics.js', content: 'x' }] },
    { env: { GITHUB_TOKEN: 'fake', GITHUB_REPO: 'me/repo' }, fetchImpl },
  );
  assert.equal(pr.url, 'https://example.test/pr/1');
  assert.ok(seen.filter(([m]) => m === 'PUT').every(([, , b]) => b.branch === 'opsagent/x'));
});

test('eval report saves incrementally and merges single-case reruns with per-row model and run time', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-report-'));
  try {
    const jsonPath = path.join(dir, 'results.json');
    const mdPath = path.join(dir, 'results.md');
    let rows = [];
    rows = upsertRow(rows, { id: 'c1', pass: true, detail: '', type: 'bug', tools: 'search_logs', model: 'm1', seconds: 5, ranAt: '2026-12-13T01:00:00Z' });
    saveResults({ jsonPath, mdPath, rows, metrics: null, updatedAt: '2026-12-13T01:00:05Z' });

    rows = upsertRow(rows, { id: 'c2', pass: false, detail: 'type', type: 'feature', tools: '', model: 'm1', seconds: 8, ranAt: '2026-12-13T01:00:20Z' });
    saveResults({ jsonPath, mdPath, rows, metrics: null, updatedAt: '2026-12-13T01:00:28Z' });

    // Simulate rerunning only c2 later on a different model.
    const merged = upsertRow(loadResults(jsonPath), { id: 'c2', pass: true, detail: '', type: 'feature', tools: 'save_prd', model: 'm2', seconds: 3, ranAt: '2026-12-13T02:00:00Z' });
    saveResults({ jsonPath, mdPath, rows: merged, metrics: null, updatedAt: '2026-12-13T02:00:03Z' });

    const saved = loadResults(jsonPath);
    assert.equal(saved.length, 2);
    assert.equal(saved[0].model, 'm1');
    assert.equal(saved[0].ranAt, '2026-12-13T01:00:00Z');
    assert.equal(saved[1].pass, true);
    assert.equal(saved[1].model, 'm2');
    assert.equal(saved[1].ranAt, '2026-12-13T02:00:00Z');

    const md = fs.readFileSync(mdPath, 'utf8');
    assert.match(md, /\| c1 \| PASS \| .* \| m1 \| 5 \| 2026-12-13T01:00:00Z \|/);
    assert.match(md, /\| c2 \| PASS \| .* \| m2 \| 3 \| 2026-12-13T02:00:00Z \|/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
