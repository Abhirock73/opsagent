// Uses an in-memory database by default. Set MONGODB_URI to run against real MongoDB.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const files = fs.readdirSync('test').filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`);
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
