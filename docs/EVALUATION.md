# Evaluation

## 1. Are the rules enforced when the model is wrong?
`npm test`: 28 tests, 28 passed (13 December 2026), with scripted model replies and an in-memory
database. They cover the workflows, role access, guardrails, fault injection, LLM outage and rate
limits, and audit tampering.

## 2. Does the model decide well?
`npm run eval` sends the cases in `evals/cases.json` to a running server with the real Gemini API.
Latest results are in `evals/results.md`: **6 of 10 passed**, all on `gemini-3.5-flash-lite`,
5 to 23 seconds per case, one run only.

| Failed case | Check that failed | What was observed |
|---|---|---|
| dashboard-bug-with-detail | type, tools, fix | marked duplicate, so no investigation |
| vague-requirement | asks a question | marked duplicate |
| whatsapp-config | tools | marked duplicate without reading logs or code |
| report-download | tools | wrote a PRD without searching |

The runner does not reset the database between cases, so earlier cases can influence later ones.
Checks are simple (for example "asks a question" means the reply has a `?`). `no-redundant-question`
passed even though the model also marked the case as a duplicate, so read the transcripts too.

## Failures found by using the app, and the changes made
| What happened | Change |
|---|---|
| Agent runs took over 7 minutes (daily quota exhausted) | cooldown, fallback, run deadline |
| Proposed a fix without asking what was wrong | code check before `propose_fix` |
| Said "fixed" and "pull request submitted" while awaiting approval | status note added by code |
| Showed code details to a requester | redaction for requester views |
| Sent a list where the PRD needed text, so saving failed | model output is normalised |

## Showing an incorrect AI response
- Open a case as engineer with fault injection on: the patch is broken on purpose, validation
  fails it, and after two attempts the case escalates.
- Use "Correct the AI" to override a classification. It is locked and saved as feedback.
