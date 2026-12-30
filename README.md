# Relayflow

**[Open the live demo](https://bhaveet007.github.io/relayflow/)**. It runs in your browser, with sample data and no sign-up.

A workflow builder for operations teams. You draw triggers, conditions, calls, transforms, AI steps and human approvals on a canvas, run the workflow and watch it move. If a worker dies halfway, the run carries on from the same step and does not repeat what it already did.

Three sample workflows are included: refund triage, new-lead routing and invoice intake. All data in them is made up.

## The two versions

| | Browser demo | Server version |
|---|---|---|
| Engine, API, role checks | `core/`, in a Web Worker | The same `core/`, in Node |
| Storage | IndexedDB | SQLite (WAL, full sync) |
| Workers | Objects inside the Web Worker | Separate operating system processes |
| Live updates | `postMessage` | SSE, with resume after a dropped connection |
| Calls | Practice services | Practice services, plus real HTTP to an allow list |
| AI step | Built-in rules, labelled as not a model | Built-in rules, or the Anthropic Messages API with a key |

The hosted demo has no server. It runs the backend in the visitor's browser.

## How it works

```
 web/ (React)  ── same API ──►  core/api.ts      routes and role checks
                                    │
                                core/engine.ts   leases, timers, schedules, dispatch
                                 │         │
                    core/history.ts     core/worker.ts   runs one step, sends heartbeats
                    apply + next            │
                         │              practice services, HTTP, AI provider
                     Store (events, leases, versions)
```

- **History is the source of truth.** Each run is a list of events. *Facts* come from outside: a worker finished, a person approved, a timer fired. *Decisions* are worked out by one pure function: schedule this step, retry in 2 s, undo that one. The fact, its decisions and the released lease are saved in one transaction.
- **Replay.** `verifyReplay` feeds only the facts back in and checks that every decision comes out the same. "Check replay" in the run view does this for real, and editing the history makes it fail. Time travel folds the same events up to a chosen point.
- **Leases.** A worker holds a step for 3 seconds and renews it while it works. If it goes silent, the lease ends and another worker takes the step. Each attempt has a token, so a late result from the old worker is refused.
- **No repeated side effects.** A step sends the same idempotency key on every attempt and every re-drive. The practice services remember keys and answer a repeat with the first answer. This is "at least once" delivery plus a receiver that ignores repeats. A real API must support idempotency keys to give the same result.
- **Undo.** With "Undo the finished steps" on, a failed run reverses its steps, last one first. That includes calls whose result was never known, because their effect may exist.
- **AI spend limit.** The most a call could cost is reserved before it starts. If that could pass the run's limit, the call is not made. An attempt with an unknown result counts at its full reserve.
- **Approvals.** Only the Approver role can answer. The check is in `core/api.ts`, and a test covers every role on the main routes.
- **Versions.** Published versions never change, and a run keeps the version it started with.
- **Schedules.** Five-field cron in UTC. Missed fires become one catch-up run. A fire is skipped while the last scheduled run is still open.

## Prices and places

The browser demo starts in the visitor's own country and currency, out of 244 countries and territories. It reads the browser's time zone, then its language, so it needs no permission and sends nothing to a lookup service. The sign-in page has a list to pick another country. The sample requests, refund limits and invoices use that currency. The AI budget stays in US dollars, because model prices are set in dollars.

Amounts are sample prices rounded to a sensible size for each currency, not live exchange rates. The table is in `core/region.ts`.

## Run it

Needs Node 24 or later.

```sh
npm install
npm run dev            # browser demo
npm run build          # static demo in web/dist
npm test               # all tests
npm run typecheck

npm run build:server   # interface for the server version
npm run server         # http://127.0.0.1:8787
```

Server settings, all optional:

| Variable | Use |
|---|---|
| `PORT`, `HOST` | Default `8787` on `127.0.0.1` |
| `RELAYFLOW_DB` | SQLite file, default `.data/relayflow.db` |
| `RELAYFLOW_HTTP_ALLOW` | Hosts that call steps may reach, such as `api.example.com,localhost:4000` |
| `RELAYFLOW_HOOK_SECRET` | Turns on `POST /hooks/<workflow id>`. Sign the raw body: `x-relayflow-signature: sha256=<hmac>` |
| `ANTHROPIC_API_KEY` | Uses a real model for AI steps |
| `RELAYFLOW_AI_MODEL`, `RELAYFLOW_AI_PRICE_IN`, `RELAYFLOW_AI_PRICE_OUT` | Another model, with its price in dollars per million tokens |
| `RELAYFLOW_SAMPLE_RUNS=0` | Starts without the sample runs |

## Tests

44 tests with `node:test`. The main ones:

- 400 seeded random workflows, each run once calmly and once under worker kills, engine restarts, lost replies and planted failures. Finished runs must give the same outputs as the calm run, each step must have one effect, undone runs must leave nothing behind, and every history must replay. `CHAOS_RUNS=5000 npm test` runs more.
- A real worker process killed with SIGKILL in the middle of a step.
- The whole server killed with SIGKILL in the middle of a step, then restarted on the same file.
- SSE order and resume, webhook signatures, the HTTP allow list, and one storage contract run against both stores.

To check the tests themselves, the core was broken on purpose four ways: a new key per attempt, no token check, unknown results left out of undo, and undo in the wrong order. Each one made tests fail.

**Not tested here:** the Messages API adapter was tested against a local stand-in server, not the live service.

## Limits and trade-offs

- One engine process per database file. Leases and conflict checks are stored, but dispatch is not shared between engines. PostgreSQL with `SKIP LOCKED` would be the next step.
- Sign-in on the server is a role picker, not real identity. It listens only on this machine by default. Put real sign-in in front before exposing it.
- The browser demo saves just after each change, not before. A crash can lose the last few milliseconds, but the saved copy is always a consistent earlier state.
- Workflows are graphs without loops, up to 60 steps.
- A running run cannot move to a new version.
- The 200 most recent finished runs are kept (60 in the demo).

Built by [Bhaveet Kumar](https://bhaveet007.github.io).
