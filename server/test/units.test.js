import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFix, queryRecords, openPullRequest } from '../src/sandbox.js';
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
