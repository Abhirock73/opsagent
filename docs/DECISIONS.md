# Decision log

| Decision | Chosen | Rejected | Why / trade-off |
|---|---|---|---|
| Orchestration | Hand-written loop with function calling | LangChain/LangGraph; fixed state machine per request type | Small enough to explain and modify live. A fixed flow cannot handle re-classification. Cost: retries and limits are ours to maintain. |
| Agents | One agent with many tools | Separate PM, bug and classifier agents | Fewer LLM calls (free tier limits) and no hand-off context loss. A request can change from bug to configuration mid-way. |
| Guardrails | Enforced in code | Prompt instructions only | Prompts can be ignored or injected. |
| Memory | Structured state in MongoDB | Replaying full chat history | Bounded cost, survives restarts, inspectable. Cost: what the model does not record can fall out of the 30-message window. |
| Retrieval | BM25 | Vector embeddings | No extra API, explainable, fine for a small corpus. Misses synonyms and Hindi/Hinglish wording. |
| Fix validation | Fail-before / pass-after gate | Trusting the model's claim or existing tests | Existing tests pass with the planted bug. The model writes the regression test, so a human still reviews it. |
| Code execution | Temp copy + Node permission model | Docker per run; running in place | Docker is not available on free hosting. Weaker isolation, see limitations. |
| Pull requests | GitHub REST API, optional | git CLI with push rights | Only creates a branch and PR; never merges or deploys. |
| Background work | In-process timer, state in MongoDB | Redis + BullMQ | One less service. Does not scale past one instance. |
| UI updates | Polling | WebSockets | Simpler and reliable on free hosting; a little delay. |
| Hosting | One Express service serving React | Separate Vercel + Render | One deploy, no CORS. |
| Model | Gemini Flash with Flash-Lite fallback | Paid frontier models | Free tier. Quality must be judged by the evals. |
| Confirmation before a fix | Code check in `propose_fix` | Prompt rule only | The model once assumed the date and total from logs. The check is a simple heuristic. |
| Rate limits | Cooldown per model, fallback, run deadline | Retrying the same model | Daily quota does not recover within a run. |
| Requester privacy | Redact when serving the requester; stored text unchanged | Sanitising stored data | Staff keep full detail. Pattern matching is imperfect. |
| Model output | Normalise types in `save_prd` | Trusting the tool schema | The model sent a list where text was required. |
