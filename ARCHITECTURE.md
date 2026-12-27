# yarms-core — the Master Rule Stack

**Read this first.** `yarms-core` is the shared platform layer every Yarms client
codebase (`yarms_co_portal`, `yarms_agents`, `yarms-control-plane`, future clients)
references instead of reimplementing. (`nyfta` and `personal_os` do not depend on it yet;
each keeps its own usage-logger copy.) It exists so the cross-cutting concerns are
defined **once**, learn from **all** clients, and push improvements **back** to them.

## The idea: a loop, not a library

Today the cross-cutting concerns (usage logging, model choice, bug review,
improvements, the daily build report) are copy-pasted into each repo and drift.
`yarms-core` replaces that with a **two-way loop**:

```
   client runs on model from the Registry ──▶ emits usage + findings + git activity    
          ▲                                                   │
          │                                                   ▼
     Registry / rules updated  ◀── you approve in Slack ◀── Control Plane analyzes
     (clients read on next call)                            (A/B, savings, findings, drafts)
```

Clients feed signal to the center; the center learns and pushes improved config and
standards back; clients adopt on their next run. **The clients and the master rules
iterate on each other.** A human approves every change — the loop proposes, you decide.

## Three layers

### 1. The shared package (`yarms-core`, this repo)
The canonical modules clients `import` instead of owning copies:

- **`logger`** — the one true usage logger. Writes `call` + `run` rows to the central
  `usage_log` tagged `client / agent / call_type / model / tokens / cost`. Ends the
  "same schema as command_center's copy" drift.
- **`llm`** — model-agnostic call layer (Vercel AI SDK). The model for a task is
  **resolved from the Registry by `taskKey`**, not hardcoded — falling back to the
  caller's `*_MODEL` env.
- **`registry`** — reads `model_registry` (cached, short TTL); `setModel` changes a task's model.
- **`signals`** — emit bug / improvement / build-activity events to `findings`.
- **`lifecycle`** — deploys stop cutting runs off. On SIGTERM a service takes no new
  work, waits for what is running (up to `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`, which
  Railway defaults to 0), then exits. Scheduled jobs fire only in the process holding the
  service's lease (`service_leases`), so the old and new process never both run the
  hourly jobs; a job that came due during the handover runs once when the new process
  takes over. Require it as `yarms-core/src/lifecycle` to skip loading the model SDKs.

Versioned; a client picks up changes on a version bump (or a git-dep pull).

### 2. The Registry (central datastore)
Lives in the central usage Supabase (`USAGE_SUPABASE_*`), service-role only. Tables in
`schema.sql`:

- **`usage_log`** *(exists)* — per-call telemetry.
- **`model_registry`** — `task_key → model + rationale + evidence + updated_by`. The
  source of truth the `llm` layer resolves against.
- **`findings`** — bugs + improvements surfaced by the review loops.

### 3. The Control Plane (the loops)
Scheduled jobs (one small service, or jobs inside an existing deployed one). Every loop
has the **same shape — read signal → draft → Slack review → write back on approval**:

| Loop | Reads | Produces |
|---|---|---|
| **Code Review Agent** (weekly; replaces the local audit agent) | each org repo's stable code, except NYFTA and personal_os | fixes, each checked by a second agent and the repo's tests, merged as one PR per repo → `findings` and one weekly post in #yarms-bugs saying what changed |
| **Daily build report** | git activity (GitHub API) + roadmap | per-repo "shipped" summary + open roadmap → Slack, and one row/day → `build_log` table (build-in-public narrative reserved, not yet generated) |
| **Security Audit** (weekly; one most-overdue repo per run) | a repo's code, via the vendored `security-audit` skill | confirmed finding → fix PR that waits for approval (portal Human in the loop queue); unsettled → a Slack question |
| **Docs check** (weekly) | every repo's docs (`scripts/check-docs.js`) | a #yarms-bugs post only when something fails |

All run on GitHub Actions in `yarms-control-plane` (its CLAUDE.md has the schedules).

**What a loop may merge by itself.** Two loops merge their own code: the Code Review Agent (JY, 2026-12-27) and the
Build Agent (2026-12-11), on the same rule, held in code and never left to the model that wrote the change:
- **A second agent that did not write it** finds no problem, reading every repo for whatever depends on the change, and
  **the repo's own tests pass**. The Code Review Agent sends a problem back to the author, up to three rounds; what
  still has one is reported, never merged.
- **Database schema, secrets and deploy config always wait for JY**, and so does every Security Audit fix.
- **Merges are batched**, one PR per repo in one quiet window a week, because every push to `main` redeploys Railway.

Everything else a loop finds is proposed: a human approves in the portal or answers a Slack question, then it writes
the Registry or the doc. *(Until 2026-12-27 a per-repo safe list of paths decided which review fixes could merge.)*

## The contract layer (stays in `CLAUDE.md`)
The root `C:\Build_Things!\CLAUDE.md` remains the **human contract** — the pure standards
enforced per-repo (Doppler/prd, RLS-first, depcheck, "build right not fast"). `yarms-core`
is the **machine enforcement** of the parts that learn. Together they are the master rule
stack. A new client plugs in by: following `CLAUDE.md` + `npm i yarms-core` and using its
`logger` / `llm` / `signals`.

## Portability — clients can take their code in-house (no lock-in)

A core Yarms promise is that a client can take their code in-house. `yarms-core` must
never compromise that, so it is designed as **infrastructure, not lock-in** — a dependency
like `express` or the AI SDK, not a closed service you're chained to.

**What protects the promise (all already true — keep it true):**
- **Public** — clients can install, read, and fork it.
- **No secrets, env-driven** — it reads its backend (`USAGE_SUPABASE_*`, provider keys) from
  the *consumer's* env. There is **no hard-coded "phone home to Yarms."**
- **Degrades to a no-op** — with `USAGE_SUPABASE_*` unset, `logger`/`registry`/`signals`
  silently no-op and the model falls back to the caller's `*_MODEL` env. The client's code
  still runs, unchanged.

**A client taking code in-house has three clean exits:**
1. **Keep it, unset the central creds** → runs identically, no telemetry, model from env. Zero work.
2. **Point it at their own Supabase** → they self-host the whole platform layer (logging,
   routing, even their own control-plane loops). An *upsell*, not a loss.
3. **Rip it out** → thin and used only at the edges, so swapping to direct SDK calls is small.

The **control plane is a Yarms-side service, not lock-in**: a departing client simply stops
receiving it (like canceling a SaaS); their code keeps running.

**Rules that keep this true — non-negotiable:**
- **Client deliverables live in their own portable repos** — each client's code is an
  extractable unit; never bury it inside a shared Yarms monorepo.
- **Use `yarms-core` at the edges (LLM calls, logging) — never weave `registry` / `signals` /
  `taskKey` plumbing through a client's business logic.** This is the #1 thing that would make
  ejection hard.
- **Keep it env-driven and graceful forever** — never hard-code a Yarms endpoint or require
  Yarms creds to function.
- **Ship a one-page eject note per deliverable** so "take it in-house" is a tested handoff, not a vibe.

## Model routing resolution order
For any LLM call the effective model is resolved as:
1. `model_registry[taskKey].model` (if present) — set by hand,
2. else the caller's explicit `model` / `*_MODEL` env — the repo default,
3. else the library default (`claude-sonnet-4-6`).

So changing a task's model is a single Registry row update, and every client
picks it up on its next call (within the cache TTL) — no redeploy.

## Distribution
`yarms-core` is consumed as a **public GitHub dependency pinned to a commit**
(`"yarms-core": "github:yarmsco/yarms-core#<sha>"` in each consumer's package.json), so a
consumer moves only when its pin is bumped. Runtime secrets are never in the package — the
consuming app provides `USAGE_SUPABASE_*` etc. via its own env.

## Build sequence
1. **Foundation** *(here)* — package + `logger` + registry-driven `llm` + `registry` +
   `schema.sql`; dogfood on `yarms_co_portal`.
2. ~~**Eval capture**~~ + ~~**Model Efficiency Loop**~~ — built, then removed 2026-11-02
   (unreliable, unused; `eval_samples` dropped, v0.3.0).
4. **Bug + Improvement reviews**, then **Daily build report**.
