// Small Gemini REST client: retries, fallback model, and per-call usage tracking.
import { LlmCall } from './models.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function geminiProvider({ apiKey, models, fetchImpl = fetch, wait = sleep }) {
  return async function generate({ system, contents, tools, caseId }) {
    if (!apiKey) throw new Error('GEMINI_API_KEY is not set');
    let lastError;
    for (const model of models) {
      for (let attempt = 0; attempt < 3; attempt++) {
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
            signal: AbortSignal.timeout(90_000),
          });
          body = await res.json();
        } catch (err) {
          lastError = `${model}: ${err.message}`;
          await LlmCall.create({ caseId, model, latencyMs: Date.now() - started, ok: false, error: lastError });
          await wait(1000 * 2 ** attempt);
          continue;
        }
        const usage = body.usageMetadata ?? {};
        const parts = body.candidates?.[0]?.content?.parts;
        const ok = res.ok && Boolean(parts?.length);
        const error = ok ? undefined : body.error?.message ?? `empty response (${body.candidates?.[0]?.finishReason})`;
        await LlmCall.create({
          caseId,
          model,
          inputTokens: usage.promptTokenCount ?? 0,
          outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          latencyMs: Date.now() - started,
          ok,
          error,
        });
        if (ok) return { parts };
        lastError = `${model}: ${res.status} ${error}`;
        // Bad request or bad key will not get better by retrying this model.
        if (!res.ok && res.status !== 429 && res.status < 500) break;
        const hinted = body.error?.details?.find((d) => d.retryDelay)?.retryDelay;
        await wait(hinted ? Math.min(parseFloat(hinted) * 1000, 30_000) : 1500 * 2 ** attempt);
      }
    }
    throw new Error(`LLM unavailable. ${lastError}`);
  };
}
