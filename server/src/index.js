import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { geminiProvider } from './llm.js';
import { recoverInterruptedRuns } from './agent.js';
import { runFollowUps } from './workflow.js';
import { seed } from './seed.js';

const env = process.env;
if (env.NODE_ENV === 'production' && (!env.JWT_SECRET || !env.SEED_PASSWORD)) {
  throw new Error('Set JWT_SECRET and SEED_PASSWORD in production');
}

await mongoose.connect(env.MONGODB_URI || 'mongodb://127.0.0.1:27017/opsagent');
await seed();
await recoverInterruptedRuns();

const generate = geminiProvider({
  apiKey: env.GEMINI_API_KEY,
  models: (env.GEMINI_MODELS || 'gemini-3.8-flash,gemini-3.5-flash-lite').split(','),
});

const port = env.PORT || 4000;
createApp({ generate, jwtSecret: env.JWT_SECRET || crypto.randomBytes(32).toString('hex') }).listen(port, () =>
  console.log(`OpsAgent on http://localhost:${port}`),
);

setInterval(() => runFollowUps().catch((e) => console.error('follow-ups', e)), 60 * 60 * 1000).unref();
