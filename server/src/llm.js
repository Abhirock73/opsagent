// Small Gemini REST client: retries, fallback model, cooldowns, and per-call usage tracking.
import { LlmCall } from './models.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_SHORT_WAIT_MS = 15_000;
const DEFAULT_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 15 * 60_000;

export function geminiProvider({ apiKey, models, fetchImpl = fetch, wait = sleep }) {
  const cooledUntil = new Map();

  return async function generate({ system, contents, tools, caseId, deadlineAt, onStatus }) {
    if (!apiKey) throw new Error('GEMINI_API_KEY is not set');
    const remaining = () => (deadlineAt ? deadlineAt - Date.now() : Infinity);
    let lastError = 'All configured models are temporarily rate limited.';

    for (const model of models) {
      if ((cooledUntil.get(model) ?? 0) > Date.now()) continue;
      for (let attempt = 0; attempt < 3; attempt++) {
        const left = remaining();
        if (left <= 0) throw new Error('Agent run deadline exceeded.');
        const started = Date.now();
        let res;
        let body;
        try {
          res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents,
              ...(tools?.length ? { tools: [{ functionDeclarations: tools }] } : {}),
              generationConfig: { temperature: 0.2 },
            }),
            signal: AbortSignal.timeout(Math.min(90_000, Math.max(1, left))),
          });
          body = await res.json();
        } catch (err) {
          const latencyMs = Date.now() - started;
          lastError = `${model}: ${err.message}`;
          console.error('[llm] call failed', { caseId, model, latencyMs, error: err.message });
          await LlmCall.create({ caseId, model, latencyMs, ok: false, error: lastError });
          const delay = 1000 * 2 ** attempt;
          if (attempt === 2 || delay >= remaining()) break;
          await onStatus?.('retrying', `${model} error, retrying in ${Math.ceil(delay / 1000)}s`);
          await wait(delay);
          continue;
        }

        const latencyMs = Date.now() - started;
        const usage = body.usageMetadata ?? {};
        const parts = body.candidates?.[0]?.content?.parts;
        const ok = res.ok && Boolean(parts?.length);
        const error = ok ? undefined : body.error?.message ?? `empty response (${body.candidates?.[0]?.finishReason})`;
        await LlmCall.create({
          caseId,
          model,
          inputTokens: usage.promptTokenCount ?? 0,
          outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          latencyMs,
          ok,
          error,
        });
        if (ok) return { parts };

        lastError = `${model}: ${res.status} ${error}`;
        console.error('[llm] call failed', { caseId, model, status: res.status, latencyMs, error });

        // Bad request or bad key will not get better by retrying this model.
        if (!res.ok && res.status !== 429 && res.status < 500) break;

        const hinted = body.error?.details?.find((d) => d.retryDelay)?.retryDelay;
        const hintedMs = hinted ? parseFloat(hinted) * 1000 : 0;
        const isDailyQuota = /per day|perday|free_tier_requests/i.test(error);

        if (res.status === 429 && (isDailyQuota || hintedMs > MAX_SHORT_WAIT_MS)) {
          const cooldown = Math.min(Math.max(hintedMs || DEFAULT_COOLDOWN_MS, DEFAULT_COOLDOWN_MS), MAX_COOLDOWN_MS);
          cooledUntil.set(model, Date.now() + cooldown);
          await onStatus?.('rate_limited', `${model} quota exhausted, switching model`);
          break;
        }

        const delay = hintedMs || 1500 * 2 ** attempt;
        if (attempt === 2 || delay >= remaining()) break;
        const phase = res.status === 429 ? 'rate_limited' : 'retrying';
        await onStatus?.(phase, `${model} (${res.status || 'error'}), waiting ${Math.ceil(delay / 1000)}s`);
        await wait(delay);
      }
    }
    throw new Error(`LLM unavailable. ${lastError}`);
  };
}
