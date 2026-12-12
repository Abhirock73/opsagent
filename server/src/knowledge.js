// Lexical (BM25) retrieval. No embedding cost, and every score is explainable.
import { Case, Knowledge } from './models.js';

const STOP = new Set('the a an is are was not to of and or in on for we our it this that be with please need'.split(' '));
export const tokens = (text) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !STOP.has(t)).map((t) => t.replace(/(ing|ed|s)$/, ''));

export function rank(query, docs, textOf, limit = 5) {
  if (!docs.length) return [];
  const bags = docs.map((d) => tokens(textOf(d)));
  const avg = bags.reduce((s, b) => s + b.length, 0) / bags.length || 1;
  const q = [...new Set(tokens(query))];
  const df = Object.fromEntries(q.map((t) => [t, bags.filter((b) => b.includes(t)).length]));
  return docs
    .map((doc, i) => {
      let score = 0;
      for (const t of q) {
        const tf = bags[i].filter((x) => x === t).length;
        if (!tf) continue;
        const idf = Math.log(1 + (docs.length - df[t] + 0.5) / (df[t] + 0.5));
        score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * bags[i].length) / avg));
      }
      return { doc, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export async function searchKnowledge(query) {
  const docs = await Knowledge.find({ status: 'active' }).lean();
  return rank(query, docs, (d) => `${d.title} ${d.body}`).map(({ doc, score }) => ({
    kind: doc.kind,
    title: doc.title,
    body: doc.body,
    updated: doc.updatedAt?.toISOString().slice(0, 10),
    score: Number(score.toFixed(2)),
  }));
}

export async function findSimilarCases(query, excludeId) {
  const cases = (await Case.find({}).lean()).filter((c) => String(c._id) !== excludeId);
  const textOf = (c) => `${c.title} ${c.facts.map((f) => f.value).join(' ')} ${c.resolution?.explanation ?? ''}`;
  return rank(query, cases, textOf, 3).map(({ doc, score }) => ({
    caseId: String(doc._id),
    title: doc.title,
    status: doc.status,
    resolution: doc.resolution?.explanation ?? null,
    score: Number(score.toFixed(2)),
  }));
}
