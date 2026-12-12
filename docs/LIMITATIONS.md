# Known limitations and unresolved problems

## Not verified yet
- No run with a real Gemini model. Prompt and tool quality are untested.
- Not run against real MongoDB or deployed.
- GitHub pull request code tested only with a mocked API.

## Design limits
- Works only with the bundled sample app; no connectors for real logs, APIs or databases.
- Reproduction is at function level. No browser or end-to-end reproduction.
- Test isolation uses Node's experimental permission model: file writes and child processes are
  blocked, network access is not. Use a container or VM for real code.
- The regression test is written by the model, so it can encode a wrong expectation.
- Ticket tracking is internal; no Jira or Linear. Notifications are in-app only.
- Conflict detection depends on the model reusing the topic key or naming the conflicting id.
- Messages sent while the agent is working are queued in memory and only the latest trigger is kept;
  a restart drops the queue (the message itself is saved).
- Single server instance: run locks, rate limits and audit ordering are in process.
- The audit hash chain detects edits, not deletion of the newest events or a full rewrite.
- Personal data typed by users into chat or present in logs is sent to the model. Free-tier
  prompts may be used by the provider: use synthetic data only.
- No account management, password reset or SSO.
