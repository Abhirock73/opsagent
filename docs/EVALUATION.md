# Evaluation

Two separate questions.

**1. Does the platform enforce its rules when the model is wrong?** `npm test`: 17 tests with a
scripted model covering the five scenarios, role access, fault injection, LLM outage and retry,
human correction and audit tampering. Last run: 17 passed, against an in-memory stand-in for
MongoDB (`server/test/memdb.js`). Run with `MONGODB_URI=<throwaway db>` to verify on real MongoDB
(the database is dropped).

**2. Does the model make good decisions?** `npm run eval`: 10 cases in `evals/cases.json` checking
classification, asking versus acting, tool use, refusal to bypass compliance, prompt injection and
redundant questions. Results go to `evals/results.md`.

Checks are behavioural and simple (for example "asked a question" means the reply has a `?`).
Read the transcripts too. Run the set several times, since model output varies, and report the
pass rate per case rather than one lucky run.

## Showing an incorrect AI response
- Open a case as engineer with fault injection on: the patch is broken on purpose, the gate fails
  it, and after two attempts the case escalates.
- Use "Correct the AI" to override a classification: it is locked and saved as feedback.
