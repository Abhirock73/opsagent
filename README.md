# OpsAgent: autonomous product and engineering agent (MERN)

A user describes a problem in plain language. The agent gathers context, classifies it,
investigates bugs or writes a PRD, and follows the case until the requester confirms it is solved.

## Run locally
Needs Node 22, MongoDB (local or Atlas free tier) and a Gemini API key from Google AI Studio.

    cp .env.example .env      # fill MONGODB_URI and GEMINI_API_KEY
    npm run build
    npm start                 # http://localhost:4000

For UI development: `npm start` and, in another terminal, `npm run dev --prefix client`.

Demo users (password = SEED_PASSWORD, default `demo1234`):
ops@demo.io and lead@demo.io (requesters), pm@demo.io (product), eng@demo.io (engineer), admin@demo.io.

## Deploy (free tiers)
1. MongoDB Atlas: create a free cluster and a database user, allow network access, copy the connection string.
2. Push this folder to a GitHub repo.
3. Render: New > Blueprint > pick the repo (`render.yaml`). Set MONGODB_URI, GEMINI_API_KEY, SEED_PASSWORD.
4. One service serves both the API and the React build. Free instances sleep when idle, and scheduled
   follow-ups do not run while asleep.

## Test and evaluate
    npm test                                  # guardrails and workflows, scripted model
    SEED_PASSWORD=demo1234 npm run eval       # real model, server must be running

See `docs/` for architecture, decisions, evaluation, limitations and the demo script.

## Layout
    client/    React UI
    server/    Express API, agent loop, tools, workflows, tests
    sandbox/   sample collections app with planted problems
    evals/     eval cases, runner, results

Built with AI assistance (Claude).
