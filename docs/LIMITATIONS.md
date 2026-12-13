# Known limitations and unresolved problems

## Unresolved problems seen in real-model runs
- **False or unhelpful duplicates.** In the latest eval (6/10), some new reports were marked as
  duplicates instead of being handled. The database was not fresh, and which case each one was
  linked to has not been checked. `mark_duplicate` only requires the other case to be in the top
  three keyword matches; there is no similarity threshold.
- **New details can be lost.** When a report is marked duplicate, its dates or amounts are not
  copied to the original case, and its requester gets no updates from that case.
- **PRD without questions.** In the `report-download` case the model wrote a PRD and asked for
  approval without first calling a search tool.
- **Free-tier quota.** `gemini-3.8-flash` allowed 20 requests per day and ran out. The fallback
  model also returned `503` (busy) at times. All eval cases ran on `gemini-3.5-flash-lite`.

## Not verified
- GitHub pull request code is tested only with a mocked API.
- `npm test` uses an in-memory stand-in, not real MongoDB.
- No real-model eval for conflicting stakeholders or for a failed fix.

## Guardrails that are only partial
- The "confirm before fixing" rule passes if the first message has any digit or date word, or if
  the reporter has sent two messages. It does not check that the expected value was confirmed.
- Hiding technical detail from requesters uses pattern matching. It covers agent messages, facts
  and classification reasons, not PRDs, tickets, resolution or approval titles. It can also remove
  ordinary text such as `agent(s)`.
- Other users' cases are given to the model as "similar cases". Replies are scrubbed only for exact
  id, title and resolution text, so a paraphrase can leak.
- The "not fixed yet" note is appended in code, but the model's own wording above it can still be wrong.

## Design limits
- Works only with the bundled sample app and one GitHub repository. Production would need an
  admin-managed service-to-repository map, a GitHub App and isolated test runners.
- Reproduction is at function level. No browser or end-to-end reproduction.
- Approving a pull request does not change the running sample app until the PR is merged and deployed.
- Test isolation uses Node's experimental permission model: file writes and child processes are
  blocked, network access is not.
- The regression test is written by the model, so it can encode a wrong expectation.
- Ticket tracking is internal. Notifications are in-app only.
- Conflict detection depends on the model reusing the topic key or naming the conflicting id.
- Retrieval is keyword based and misses synonyms and Hindi or Hinglish wording.
- Single server instance: run queue, rate limits, cooldowns and audit ordering are in process.
  Free hosting sleeps when idle, so scheduled follow-ups pause.
- The audit hash chain detects edits, not deletion of the newest events or a full rewrite.
- Text typed by users and log lines are sent to the model. Use synthetic data only.
- No account management, password reset or SSO.
