// The "authorised integrations" for the sample application: logs, records, API,
// source code, a test runner that works on a throwaway copy, and pull requests.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SANDBOX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../sandbox');
const SOURCE_FILES = ['src/metrics.js', 'src/dialer.js', 'src/notifications.js', 'data/config.json'];
const EDITABLE = /^src\/[\w-]+\.js$/;

const read = (rel) => fs.readFile(path.join(SANDBOX, rel), 'utf8');
const readJson = async (rel) => JSON.parse(await read(rel));

export const listSource = () => SOURCE_FILES;

export async function readSource(file) {
  if (!SOURCE_FILES.includes(file)) return { error: `Unknown file. Available: ${SOURCE_FILES.join(', ')}` };
  return { path: file, content: await read(file) };
}

export async function searchLogs(query) {
  const lines = (await read('logs/app.log')).trim().split('\n');
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return { lines: lines.filter((l) => words.some((w) => l.toLowerCase().includes(w))).slice(-30) };
}

export async function queryRecords(collection, filter = {}, limit = 50) {
  if (!['payments', 'customers'].includes(collection)) return { error: 'collection must be payments or customers' };
  let rows = await readJson(`data/${collection}.json`);
  rows = rows.filter((r) => Object.entries(filter).every(([k, v]) => String(r[k]) === String(v)));
  // Personal data never reaches the model.
  return { total: rows.length, rows: rows.slice(0, limit).map(({ name, phone, ...rest }) => rest) };
}

// Read-only calls against the running application code.
export async function callAppApi(operation, args = {}) {
  const load = (rel) => import(pathToFileURL(path.join(SANDBOX, rel)).href);
  if (operation === 'dashboard_summary') {
    const { collectionSummary } = await load('src/metrics.js');
    return collectionSummary(await readJson('data/payments.json'), args.date);
  }
  if (operation === 'can_call') {
    const { canCall } = await load('src/dialer.js');
    return canCall(args.time);
  }
  if (operation === 'whatsapp_check') {
    const { sendWhatsApp } = await load('src/notifications.js');
    const customer = (await readJson('data/customers.json')).find((c) => c.id === args.customerId);
    if (!customer) return { error: 'unknown customerId' };
    return sendWhatsApp(customer, args.template); // evaluates only; nothing is sent
  }
  return { error: 'operation must be dashboard_summary, can_call or whatsapp_check' };
}

export function applyEdits(source, edits) {
  let out = source;
  for (const { find, replace } of edits) {
    const count = find ? out.split(find).length - 1 : 0;
    if (count !== 1) throw new Error(`"find" must match exactly once, matched ${count} times: ${String(find).slice(0, 80)}`);
    out = out.replace(find, () => replace);
  }
  return out;
}

function runNode(dir, testFile) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      // Permission model: the code under test may only read its own copy, and
      // cannot write files or start processes. No secrets in the environment.
      ['--experimental-permission', `--allow-fs-read=${dir}${path.sep}*`, path.join(dir, testFile)],
      { cwd: dir, env: {}, timeout: 15_000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => resolve({ passed: !err, output: `${stdout}\n${stderr}`.trim().slice(-3000) }),
    );
  });
}

async function withCopy(fn) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sbx-')));
  try {
    await fs.cp(SANDBOX, dir, { recursive: true });
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Validation gate for a proposed fix. A fix passes only when
 *  1. the new regression test FAILS on the current code (the bug is reproduced),
 *  2. it PASSES with the patch, and
 *  3. every existing test still passes with the patch.
 */
export async function validateFix({ file, edits, regressionTest }) {
  if (!EDITABLE.test(file) || !SOURCE_FILES.includes(file)) {
    return { passed: false, stage: 'rejected', output: `Only source files under src/ can be changed, not ${file}` };
  }
  const original = await read(file);
  let patched;
  try {
    patched = applyEdits(original, edits);
  } catch (err) {
    return { passed: false, stage: 'patch', output: err.message };
  }
  return withCopy(async (dir) => {
    const regression = 'test/regression.test.js';
    await fs.writeFile(path.join(dir, regression), regressionTest);
    const before = await runNode(dir, regression);
    if (before.passed) {
      return { passed: false, stage: 'reproduce', output: 'Regression test passed on the unpatched code, so it does not reproduce the bug.' };
    }
    if (!/ERR_ASSERTION/.test(before.output)) {
      return { passed: false, stage: 'reproduce', output: `Test failed for a reason other than an assertion:\n${before.output}` };
    }
    await fs.writeFile(path.join(dir, file), patched);
    const tests = (await fs.readdir(path.join(dir, 'test'))).filter((f) => f.endsWith('.test.js'));
    for (const t of tests) {
      const r = await runNode(dir, `test/${t}`);
      if (!r.passed) return { passed: false, stage: 'tests', failedTest: t, output: r.output };
    }
    return { passed: true, stage: 'validated', testsRun: tests, reproducedOutput: before.output.slice(-800), patched };
  });
}

/** Opens a real GitHub PR when configured; otherwise records the PR for manual application. */
export async function openPullRequest({ title, body, branch, files }, { env = process.env, fetchImpl = fetch } = {}) {
  const { GITHUB_TOKEN: token, GITHUB_REPO: repo } = env;
  if (!token || !repo) return { mode: 'local', title, body, branch, files: files.map((f) => f.path) };
  const gh = async (url, method = 'GET', payload) => {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}${url}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'opsagent' },
      body: payload && JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`GitHub ${method} ${url}: ${res.status} ${json.message}`);
    return json;
  };
  const base = env.GITHUB_BASE || 'main';
  const ref = await gh(`/git/ref/heads/${base}`);
  await gh('/git/refs', 'POST', { ref: `refs/heads/${branch}`, sha: ref.object.sha });
  for (const f of files) {
    const target = `sandbox/${f.path}`;
    const existing = await gh(`/contents/${target}?ref=${branch}`).catch(() => null);
    await gh(`/contents/${target}`, 'PUT', {
      message: title,
      branch,
      sha: existing?.sha,
      content: Buffer.from(f.content).toString('base64'),
    });
  }
  const pr = await gh('/pulls', 'POST', { title, body, head: branch, base });
  return { mode: 'github', url: pr.html_url, title, body, branch, files: files.map((f) => f.path) };
}
