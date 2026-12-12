# Architecture

    React UI ──HTTP/poll──> Express API ──> MongoDB (cases, messages, events, knowledge, usage)
                                │
                           Agent loop ──> Gemini (function calling)
                                │
                        Tool policy layer (tools.js)
                                │
            sandbox: logs, records, read-only API, source, test gate, pull request

## Principle: the model proposes, code disposes
The model decides what to ask, which tool to call, the classification and the PRD text.
Code decides what is allowed.

| Rule | Where |
|---|---|
| PR only after a validated fix AND engineer approval | tools.js, workflow.js |
| Regression test must fail by assertion before the patch and pass after; existing tests must pass | sandbox.js |
| Only `src/*.js` of the sample app can be patched | sandbox.js |
| Two failed fixes escalate automatically | tools.js |
| Tickets only for the approved PRD version | tools.js |
| A different stakeholder, or an agreed requirement, is never overwritten | tools.js |
| Human classification cannot be changed by the agent | tools.js |
| Phone numbers and names are stripped before the model sees records | sandbox.js |

## Context and memory
The LLM holds no memory between turns. Each turn rebuilds context from the case document
(facts, classification, requirements, conflicts, approvals, recent evidence), the last 30
messages and the top 5 knowledge entries. Restarts lose nothing; interrupted runs are marked
failed and can be retried.

## Data model
One `Case` document holds the workflow state. `Message`, `Event` (hash chained audit),
`Knowledge`, `LlmCall`, `Notification`, `User` are separate collections.

Case status: gathering → investigating → awaiting_approval → in_progress → pending_validation → resolved,
with awaiting_input, escalated and duplicate as side states.

## Knowledge and learning
BM25 retrieval over active entries. Resolved cases and approved PRDs are written back.
Human corrections become `feedback` entries retrieved for similar cases. Outdated entries are
excluded; business rules are preferred over documents when they disagree (a prompt instruction,
not enforced in code). This is retrieval, not model training.

## Roles
Requesters see their own cases (or ones they were added to): messages, facts, PRD, tickets.
Evidence, code, attempts, audit, knowledge and metrics are staff only. Product approves PRDs and
resolves conflicts; engineers approve pull requests. Admin can do both.

## Failure handling
LLM calls retry with backoff, then fall back to a second model. Tool errors are returned to the
model as data. State is saved after every tool call. A step limit (12) stops loops.

## Latency and cost
Low-cost Flash models, BM25 instead of embeddings, bounded context and steps. Every call records
tokens and latency; the Metrics page shows totals, p50/p95 and an estimated cost.
