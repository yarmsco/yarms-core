# Build_Things — Engineering Standards & Go-Live Runbook (Yarms Co.)

The **single cross-project source of truth** for how we build here. Two halves:

1. **The standards** (the contract) — the rules *every* repo obeys, always. Apply from
   day one; don't rediscover them per project. (Hardened while building `yarms_co_portal`;
   this file exists so that pain never has to be repeated.)
2. **The go-live runbook** — empty repo → live, monitored cloud service. What you actually
   execute when standing up a new project or onboarding a client.

The **platform machine-layer** (the learning loops that turn this contract into automated
enforcement) lives with its code in **`yarms-core/ARCHITECTURE.md`** — read that for the
Registry / Control Plane mechanics. This file is the human contract;
`yarms-core` is the machine enforcement of the parts that learn.

---

## North star

**Build it right, not fast.** Correctness, quality, and rigor over speed. Surface
flaws before they compound. Verify with real runs — never ship on "it should work."
This is the explicit, repeated preference: high quality is the point, not velocity.

---

## The stack in four principles

1. **Own the brain.** The agent code — personas, reasoning, context, memory, judgment —
   lives in *your* codebase and is never swapped. This is the differentiated product.
2. **The model is a swappable dependency.** Agents call a thin **model router** (the Vercel
   AI SDK), never a specific vendor. Today it's Claude; switching to Gemini/GPT is a config
   change (add the provider key + change the factory), not a rewrite. *This is the
   differentiator vs. anyone who just wires up one vendor's chatbot GUI.*
3. **One owned, cloud-based stack.** Everything runs on infrastructure you own and operate
   (Railway + Supabase). No state on laptops; swap machines or add teammates freely.
4. **Keep it code-first and lean.** This team builds its own integrations and runs
   scheduling in code — so there's **no n8n / no-code layer** (it'd only re-plumb working
   code). Fewer vendors, more control.

### The layers

| Layer | Tool (now) | Swappable to | Notes |
|---|---|---|---|
| Clients | Any laptop + GitHub org | — | Hold no state. Onboard = invite + clone. |
| **Brain** | **Your agent code** | never swapped | The product. Calls the model *through the router*, never a vendor directly. |
| **Model** | **Claude** (the current Sonnet or Opus, chosen per task) via the **Vercel AI SDK** router | Gemini · GPT · any | Provider is a one-line change; the SDK normalizes the rest. Anthropic **prompt caching**: the router marks every system prompt cacheable (yarms-core `llm`, yarms_agents `modelClient`; `cache: false` opts out), so a repeat send costs ~10% of the input price. Keep the system prompt byte-identical across calls and put per-call data in the messages. *(Until 2026-11-18 only personal_os cached.)* Cost-route simple tasks to a cheaper tier by choice, task by task (see Model choice, below). |
| **Data** | **Supabase** (managed Postgres) | any Postgres host | Postgres + JSONB; Storage for documents. QB tokens live here too (row + locking) for the client agents. |
| **Compute** | **Railway** | Render · Fly.io · VPS | Always-on services + **cron in code** (`node-cron` / Railway cron). Right shape for persistent Slack bots + long agent turns (serverless is *not* — ephemeral, time-limited). |

**No n8n.** Scheduling is cron-in-code; integrations are hand-built; QuickBooks
(judgment-heavy) stays in code with the Postgres-row+locking token fix rather than an n8n
connector. n8n would only earn its place with non-technical teammates or a flood of simple
SaaS glue — not this team.

### The trap to avoid

**Don't build the logic *inside* a vendor's product** (Claude Desktop, Skills, Projects,
built-in connectors, or a no-code GUI). That moves the brain into a house you don't own and
nothing ports to another model. Always call the model *as an API* from your own code,
through the router.

> Two roles for "Claude," don't conflate: (1) **Claude the model** — the current runtime
> brain, behind the router, *swappable*; (2) **Claude Code** — the dev tool used to *build*
> the stack, not part of the runtime.
>
> **Claude Code runs unattended in three places, all on the dev-tool side of that line:**
> the **Security Audit** (below), which inspects our own code and produces findings,
> the **Code Review Agent**'s second agent (2026-12-27), which reads its fixes and changes nothing, and
> the **Build Agent** (2026-12-11, `yarms-control-plane` `build-fix.yml`), which writes a
> fix JY already approved in the portal (JY: "if anything is marked as do or fix, it should
> actually just run"). All work on our own code, serve no client and produce no business
> output, which is why they may call Claude Code directly rather than through the router.
> The Build Agent's merge is gated in code, not by the model: the repos' free tests and a
> second, read-only review must pass; database schema, secrets and deploy config wait for
> JY's Merge button in #bugs-and-improvements. A build runs until it is done, carrying its
> work from run to run, with no spend limit (JY, 2026-12-25: "prioritize getting the jobs done
> fast and well, then we can reconsider costs"). A team member starts builds on
> the close tasks they decide. Any new unattended Claude Code use needs the same test, not
> these precedents.

---

## Ownership & client model

- **You own the factory; the client owns their goods.** Yarms owns/operates the infra
  (Railway, Supabase, the agent engine); the client always owns *their* accounts + data
  (QuickBooks company, files), connected via revocable credentials.
- **One shared multi-tenant stack** — not a new stack per client. Each client is
  config/rows keyed by client + `realmId`. NYFTA is just a tenant whose QB row carries its
  own app credentials.
- **Engine + per-client config packs.** Generic reusable engine; each client's specifics
  (personas, prompts, config) in a separable layer → a future handoff is a bounded,
  quotable job.
- **No lock-in.** A client can take their code in-house. `yarms-core` is designed as
  infrastructure (a dependency like `express`), not a closed service — env-driven, no
  hard-coded "phone home," degrades to a no-op without central creds. See
  `yarms-core/ARCHITECTURE.md` → *Portability* for the non-negotiable rules that keep this
  true (client code in its own portable repo; use `yarms-core` only at the edges).
- **Contract posture:** Yarms owns the engine (licensed while engaged); client owns bespoke
  config + data; handoff is a scoped, billable transition fee against a per-client
  extraction manifest. *(Lawyer reviews the actual language.)*

---

## Stack & patterns — apply to every new project

1. **Secrets → Doppler. No local `.env`.**
   Doppler project name = repo/folder name. Secrets live in the **`prd`** config
   (what Railway reads, and what we run locally against). Link the folder with
   `doppler setup`; run everything via `doppler run -- <cmd>`. Reuse shared creds by
   copying from existing Doppler configs (e.g. `ANTHROPIC_API_KEY`; the **Yarm**
   `SLACK_BOT_TOKEN` lives in `yarms_agents/prd`; `USAGE_SUPABASE_*` in personal_os/nyfta).
   Railway gets `prd` through Doppler's Railway sync, targeted at **the service, never
   Shared**. A Shared-targeted sync reports success while the service never sees a
   value; that is how yarms_agents lost the Rho token on 2026-09-30. Never hand-set a
   Railway variable. After adding a secret, confirm Railway has it (`railway variables
   --json`, names only) before relying on a cloud run. **No dead IDs** (JY, 2026-11-13:
   "I don't want Doppler IDs stored that nothing points to"): when a resource is retired
   or moves into the client registry, remove the code that reads it, then the var from
   every Doppler config, then check Railway. Claude may write Doppler itself (JY,
   2026-11-12: "you always have that permission").
   **Client financial API keys are read-only** (bank, card, Ramp: no write scopes; JY,
   2026-11-12/16). A key that can move money is a blast-radius bug, not a convenience.

2. **LLM calls → the Vercel AI SDK (`ai` + `@ai-sdk/*`).**
   Never wire a single vendor's SDK directly. The model is ONE swappable string
   behind a `*_MODEL` env var (`claude-*` → Anthropic web search, `gemini-*` → Google
   grounding). Model-agnostic is both a Yarms product principle and an internal standard.
   Prefer routing through `yarms-core`'s `llm` layer (resolves the model from the Registry
   by `taskKey`, falling back to the `*_MODEL` env).

3. **Every LLM call logs its usage; the central database prices it.**
   Write the facts of each call (model, input / output / cache-read / cache-write tokens,
   web searches) to the central `usage_log` (`USAGE_SUPABASE_*`) through the repo's usage
   logger: `yarms-core`'s `logger` (portal, control plane), or yarms_agents' own
   `internal_tools/usage/usageLogger.js`. **Never price a call in code**: since 2026-11-07
   the database prices every row (`yarms-core/db/usage_pricing.sql`: `model_prices` + a
   trigger), so a new model or a price change is one row there. Tag
   `client / agent / call_type / model`. Record cache reads and writes separately — the
   SDK's `inputTokens` is the *total*, so a row without the split over-counts ~10×. Each
   call site belongs to a run: `yarms-core`'s `llm` logs every call into the current run
   by itself, and in yarms_agents **each call site logs**; a new caller with no
   `usage_log` row is a bug (2026-11-02 found two). **Any reader of
   `usage_log` paginates** — PostgREST stops at 1,000 rows and October 2026 under-reported
   ~40% because of it. **Cost is JY's to see, not the team's, and stops no work** (JY,
   2026-12-25: "prioritize getting the jobs done fast and well, then we can reconsider
   costs. But that is something that I should be aware of. Not the team"): Yarm and the
   Build Agent have no spend limit, and no price appears in a conversation, a build's
   progress or Slack. He reads it in the portal's Usage tab and the `#usage` post.

4. **Supabase data layer, security-first.**
   Dedicated Supabase project per system (blast-radius isolation). At project
   creation: Data API on, **automatic RLS on**, **auto-expose new tables OFF**. RLS
   on every table; `service_role` = server-only; public/anon keys are
   insert-/least-privilege only with explicit grants. Schema lives in `schema.sql`.
   **Central DB (`rsnny`) DDL is pasted by JY** — no token here can migrate it. Give him
   plain SQL statements only (his SQL tool rejects `do $$` blocks and mangles `$` in
   secrets), shown in the chat text rather than tool output, then verify with the
   service key.

5. **The portal is the cockpit; Slack is the Human-in-the-Loop interface.**
   The portal (`portal.yarms.co`) is where the business is run and seen: state,
   history, artifacts, charts and dashboards — the system of record for our own work
   and every client's. Slack is where a decision comes to a person: approvals,
   questions an agent cannot answer, alerts that need action. A decision made in
   Slack **writes back** to Postgres, so the portal always shows what happened.
   Slack carries three things and no more: **decisions** (an interrupt must ask for
   something); **one root message per close task per month** that shows that task's
   state and ends with ✅ and one line saying what was done (JY, 2026-12-01; mechanics
   in `yarms_agents/AGENT_STANDARDS.md` §5); and the **named report channels a client
   reads** (cash balances, receivables, expense compliance, listed in
   `yarms_agents/CLAUDE.md`). Any other status or reporting belongs in the portal. **JY's direct
   messages with Yarm are a conversation, not a notice** (JY, 2026-12-29: "that way I can use slack on
   my phone"): the portal's Yarm answers what he writes there, and its steps are decided there.
   **Yarm** = business bot (JY, 2026-11-24: "the
   bot is called Yarm, not Yarmy"); **Covey** =
   personal-OS bot (separate bots, same workspace). Notifications are
   **data-event-driven** where possible (DB webhook → handler), not coupled to a
   single entry path. *(Reframed 2026-09-28, JY: "Slack is no longer the cockpit,
   its the Human in the Loop interface. The cockpit is the portal now.")*
   - **Work goes through Yarm in the portal first, not the IDE** (JY, 2026-12-23: "it should
     be the default rule that I want to accomplish as much as possible using the yarm agent
     in the portal, not via IDE"). A client lookup, a question for JY, a decision or the next
     step on a to-do goes into that to-do's Yarm conversation (or a Yarm chat), where he
     finishes it. Claude Code is for building and repairing the system, and for what Yarm
     cannot do yet; say which, and propose that ability as a tool in the portal's
     `src/yarm/tools.js` so the next one runs there. A message Claude Code puts in a Yarm
     conversation says it is from Claude Code, and never states a decision JY has not made.
   - **Never the same prompt in the portal and Slack** (JY, 2026-12-23: "It should be a
     reminder, not a double prompt"). What the portal shows waiting is counted in its side
     menu (Email, Slack, Month Close). A close task's conversation and its decisions live in
     the task pane; Slack gets the root's state, and one tag once a decision has waited 3
     hours: an agent task's reviewer, a person's task's owner, else JY (portal
     `src/close/taskPings.js`, yarms_agents `shared/slackSlim.js`). Drafted email and Slack
     replies never post to Slack.
   - **A decision that does come to Slack finishes in the Slack message** (JY, 2026-12-01/03: "no one should have
     to leave the Slack notification to bring something to completion"): the data, a
     suggested answer with evidence, a picker of every valid option, the answer
     persisted and the run continuing by itself. Label it "Needs your input", never
     "Blocked"; "add it to the config, then re-run" is a dead end and a bug. Mechanics:
     `yarms_agents/AGENT_STANDARDS.md` §5. Exception: sending a client document
     (engagement letter, proposal) happens only in the portal after a person reads it;
     Slack links to it (`yarms_co_portal/ARCHITECTURE.md`, step ④).
   - **Every secondary action is a button or picker** (cancel, change, undo), never a
     typed command (JY, 2026-12-04: "I am never going to remember to type cancel 1").
   - **Never lose an answer** (JY, 2026-12-04): a waiting question persists in the
     database, never a promise in memory, which a deploy drops.

6. **Reuse, don't rebuild.** Pull battle-tested integration clients from existing
   repos (Granola, Google Calendar, the usage logger, QuickBooks) rather than
   reimplementing. Cross-cutting concerns (logging, model routing, signals) come from
   `yarms-core` — never copy-paste them.

7. **Deploy:** Node services → **Railway** (push-to-deploy from `main`, in-process
   `node-cron`); static sites → **Cloudflare Workers**. DNS/custom domains on Cloudflare.
   - **A push waits only while a run longer than the drain window is going** (portal and
     yarms_agents only: nyfta and personal_os have no drain window or lease, so a push
     there kills in-flight work at once). Railway drains the old process for `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` (900 s in both prd
     configs, checked 2026-12-09), and only the `service_leases` holder fires crons, so a
     shorter run finishes; a longer one would be cut off (even a docs-only commit
     redeploys). Before queueing a run to test a
     fix, wait until the *previous* deployment reads REMOVED, not just the new one
     SUCCESS. A push is not a deploy: check `railway deployment list`.
   - **`railway.json` is a record, not the config** (Railway stopped reading config-as-code
     2026-12-01). After any edit, `node yarms-core/scripts/check-railway.js --fix <repo>`.

8. **Gotchas that hold in every repo.**
   - Never gate a GitHub Actions scheduled job on the clock time it runs (it fires hours
     late under load); key on which cron fired (`github.event.schedule`).
   - Never revoke a Google OAuth grant to add a scope: it kills every refresh token on
     that client, silently. `prompt: 'consent'` issues a new token without revoking.
   - One QuickBooks token chain = one service, single instance; never share a chain
     between two services (separate authorizations are fine).
   - This machine has `core.autocrlf=true`: scripted multi-line edits on CRLF files fail
     silently. Normalize, edit, write back the original line endings; never inline
     `node -e` with backticks or backslashes under bash.

### Each project carries

- `ARCHITECTURE.md` — canonical design/vision (**read first**).
- `README.md` — setup/provisioning.
- `schema.sql` — the data model.
- A repo-level `CLAUDE.md` for project-specific conventions (this root file is the
  cross-project layer).
- **A CLAUDE.md says what is true now** (JY, 2026-12-09: "first class and best practice").
  It is loaded whole into every session in that folder, so it holds current rules, where
  things live and live gotchas, tersely. Dated narrative, verifications and superseded
  behaviour go to a `HISTORY.md` beside it (not auto-loaded), never deleted. Where rules
  go: an agent's or repo's behaviour in its own CLAUDE.md (plus a test where possible); a
  client's in the client's file; cross-project in this file; how JY likes Claude to work
  in `~/.claude/CLAUDE.md`. **Enforced, not remembered:** `yarms-core/scripts/check-docs.js`
  fails a commit (shared hooks) and the weekly cloud run (`yarms-control-plane`
  docs-check → #yarms-bugs) when a CLAUDE.md passes 45 KB, a "CLAUDE.md §x" or
  "AGENT_STANDARDS §x" reference points at a section that moved, a registered rules file is
  missing, or code reads a HISTORY.md. A Claude Code hook (`githooks/memory-note-hook.js`)
  reminds Claude, every time it saves a memory note, that the rule goes in the repo too.

### Cloud by default — no accidental local state

Principle 3 ("no state on laptops") is an operational rule, not just a vision line.
**Anything the business depends on — data, agents, scheduled loops — lives in the cloud
(Railway compute + Supabase data). A thing is allowed to live only on the laptop *only if
explicitly agreed*, and if so it goes in the ledger below.** You should never open a local
folder and have to ask "why is this here" — either it's in the ledger, or it's a bug to fix.

- **Data is rows, not files.** Persistent data belongs in Supabase (the local-JSON era is
  over). Flat files in the workspace are a *stopgap until the table + loop exist*, never the
  destination — and they must say so.
- **Scheduled work runs in the cloud.** Any recurring job (audits, reports, the Control
  Plane loops) runs in the cloud (Railway cron in-process, or GitHub Actions for the
  Control Plane loops), so it does **not** depend on this machine being on. If
  a "loop" only runs because the laptop is awake, it isn't done.

**Local-only ledger (the complete list of what's deliberately not in the cloud):**
| Local path | Why it's OK to be local |
|---|---|
| `linkedin_refresh/` | Personal working scratch for a one-time GTM refresh; never a runtime dependency. |
| `.claude/settings.local.json`, `.claude/scheduled_tasks.lock` | This machine's permission decisions and scheduler state; per-machine by definition, and a second machine must not inherit them. **Shared skills are versioned in `yarms-core/skills/`**; `.claude/skills/` holds generated pointers to them (a shared skill is part of the contract, not machine state). |

If something new lands locally and isn't on this list, that's the signal to either move it
to the cloud or add a row here with the reason.

**This contract is versioned, and it lives in `yarms-core`** (2026-09-21). The canonical
file is `yarms-core/WORKSPACE.md`. **Edit it there** — `C:\Build_Things!\CLAUDE.md` is a
generated copy, and the next sync overwrites whatever you type into it:

```
edit yarms-core/WORKSPACE.md
npm --prefix yarms-core run sync:workspace
```

The copy exists because Claude Code loads its standards from `CLAUDE.md` at and above the
working directory, so a session opened in `yarms_agents` never reads this repo — and the
obvious fix, a one-line `@yarms-core/WORKSPACE.md` import, **silently does not work from a
subproject**: an import resolving outside the working directory is gated, so the pointer
loads and its contents do not. No error, no warning, no standards. Tested, not assumed.

Two things keep the copy honest rather than hoping: `yarms-core`'s pre-commit hook refuses
a change to `WORKSPACE.md` while the copy differs, and `npm run verify:workspace` reports drift
if it ever gets past that. The shared skills work the same way — canonical in
`yarms-core/skills/`, with a pointer under `.claude/skills/` so they stay discoverable.

It belongs there because `yarms-core/ARCHITECTURE.md` is the **machine** half of this same
contract — the Registry, the Control Plane, the loops that enforce in code what this file
says in words. One repo now carries the standard and its enforcement, and they version
together.

It was not always so, and the gap is worth remembering: the file that says "no accidental
local state" sat on one laptop, with no history and no second copy, for as long as it had
existed. **A standard that isn't versioned isn't a standard — it's a note.** The same test
applies to anything that joins it: if the only copy is on this machine, it is either in
the ledger above with a reason, or it is a bug to fix.

---

## Quality & review — ongoing, not one-time

- **Verify with real runs / smoke tests** before calling anything done.
- **A test never spends money or posts to Slack** (JY, 2026-09-10: "The API calls ... are
  running up my costs for no reason"). Split suites by cost: `npm test` is hermetic, free
  and silent; anything calling a real model, real Slack or a real prod DB is an opt-in
  `test:live`, run only when the change touches that path. Never set `SLACK_QUIET` in
  `prd`. Before running anything repeatedly under `doppler run` against `prd`, ask what
  it actually calls.
- **depcheck guardrail** — CI fails on unused deps (every repo; add to a new repo with
  `pwsh C:\Users\jyarm\.claude\scripts\add-depcheck-guardrail.ps1 -RepoPath <repo>`,
  which also writes `.github/dependabot.yml` as of 2026-09-13). **The script lives in
  `~/.claude/scripts/`, outside this tree** — a search rooted at `C:\Build_Things!`
  finds nothing and wrongly reads as "deleted". Verify a dep is truly unused before
  deleting.
- **Dependabot — the standing version refresh (every repo, since 2026-09-13).**
  `.github/dependabot.yml` opens **grouped weekly** PRs for GitHub Actions + npm. It
  exists because nothing watched drift: `actions/checkout` and `actions/setup-node` sat
  on **v4 across all eight repos while upstream reached v7**, and **seven** depcheck
  workflows — every repo with a remote — pinned **Node 20, months past its April 2026
  EOL**. The deprecation warning printed on
  every single run the whole time — **a warning pages nobody**, which is precisely why
  the refresh has to be a bot opening PRs rather than a good intention. **It proposes;
  you decide** — Railway auto-deploys
  from `main`, so anything auto-merged would deploy itself unreviewed. Majors are
  deliberately left ungrouped: read the changelog before taking one.
- **Continuous code review: the Code Review Agent** (a weekly `yarms-control-plane` loop
  on GitHub Actions, since 2026-09-28; it replaced the local "audit agent"). Every org repo
  except NYFTA and personal_os is reviewed each week. A second agent that did not write a fix checks it with every
  repo in view, and the repo's tests run; a problem goes back to its author, up to three rounds; **what passes merges by
  itself** and one post in #yarms-bugs says what changed (JY, 2026-12-27: "I am going to approve them all anyway so id
  rather just get a notification that 16 updates were made and heres what they were"). Only database schema, secrets and
  deploy config wait for his Approve in the portal, the same line the Build Agent draws. Mechanics:
  `yarms-control-plane/CLAUDE.md`.
- **Security Audit** (a weekly `yarms-control-plane` loop on GitHub Actions, since
  2026-10-28). Cloudflare's open-source `security-audit` skill, vendored unchanged at a
  pinned commit in `yarms-core/skills/security-audit/` (our rules: `YARMS.md` there), run
  headless by Claude Code. It looks only for real trust-boundary failures, and a separate
  agent tries to disprove every finding before it counts. Each weekly run (Saturday night
  Eastern, Sun 01:00 UTC) audits the one most overdue repo, or none: the portal monthly, `yarms_agents` and NYFTA every two
  months, the rest every four (JY, 2026-10-28: half the first proposal, "too high of an
  expense for a code base that isn't fraught with access points. Maybe as we grow").
  Runs build on each other through `security_audit_runs`, so a repo that has not changed is
  cheap to recheck. The audit changes nothing itself: a **confirmed** finding becomes a fix
  PR that always waits for JY's Approve in the portal, never merged by itself. A finding the source cannot settle goes to Slack as a question.
  The auditor runs with no secrets but the model key, and cannot execute the code it reads.
  It complements the Code Review Agent; it does not replace it. Mechanics:
  `yarms-control-plane/src/security-audit/`.
- **Always the most current model** (JY, 2026-12-25: "everything should default to the most current model usage
  unless otherwise instructed across all of our work"). The current model of each tier is named once, in
  `yarms-core/src/models.js` (`OPUS` where judgment carries the output, `SONNET` for brief and routine work,
  `HAIKU` for bulk sorting); code reads `models.OPUS` behind its `*_MODEL` env var and never spells a model id. When
  a release comes out, Claude moves that file, its `model_prices` row and the repos' pins, after each repo's live
  checks pass on it (a new model can refuse a request the old one took). Which tier a task uses stays a person's
  choice, task by task: every call is tagged in `usage_log`. *(The automated Model Efficiency Loop was removed
  2026-11-02: JY, "not working correctly at all.")*
- **A rule lives in the repo, never only in Claude's memory** (JY, 2026-12-09). Claude
  Code's memory notes sit on one laptop, unversioned, and **no running agent reads
  them**, so a rule recorded only there is followed by nobody and checked by nothing.
  The November 2026 close lookback traced most of its "might hold" findings to exactly
  that. When JY gives a standing rule or decision, it goes into the repo **in the same
  commit** as the change it governs: the agent's own `CLAUDE.md`, `AGENT_STANDARDS.md`,
  a client's `CLAUDE.md` (client facts never in an engine doc), the agent's Decisions
  table, or this file. A memory note may point to it and keep the why and the history,
  never be the only copy. Nothing is lost by this; it is what keeps months of decisions
  from living in one copy on one machine. Month Close Review's lookback and consistency
  check read the repos, so a rule there is one they can check.
- **Guard it now, fix it at the root, fix the class.** A known gap is built into the
  same change, never reported as a caveat (JY, 2026-09-26). A finding caused by another
  agent's output is fixed in the producer, never escalated every period (2026-11-09). A
  rule JY sets on one agent, review or page goes to its siblings in the same commit
  (2026-12-06).
- **Client numbers: zero tolerance** (JY, 2026-10-15). A client-facing number ties to
  QuickBooks in code or the run halts; model text is checked against its own data; labels
  and headers count as data. **Never change a transaction in a frozen year** or override a
  closing date (JY, 2026-12-03): before 1/1/2026 today; the floor moves to 1/1/2027 once
  the December 2026 close is done (JY, 2026-12-09, November lookback C16 a).
- **Client-facing words:** plain language, summary first, no hype (2026-10-01); insights
  over more tabs (2026-10-05); affordances shown, not explained (2026-08-13); say
  "client settings", never "pack", in anything JY, Megan or a client reads (2026-12-03;
  developer docs may name the file `pack.js`, JY 2026-12-09). Brand assets: `yarms.co/brand/` (SVG
  masters).
- **A workbook sent outside is values only and complete** (2026-12-21, after a lender
  file showed #REF! everywhere and lacked the ROAS tab it was for). Build it as a new
  workbook holding only the tabs asked for, paste values, break every link, and before
  sending check that it has no formulas, no external links, no error cells and no
  `####`, that every requested dataset is a tab, and that it matches the source cell for
  cell. Run those checks on the saved file, reopened, never on the open workbook: Excel
  opens a file Google Drive is still syncing as read-only and silently drops the save.
  Never send one tab copied out of a working model: its formulas point back at the model.
  **Formulas only when asked for** (JY, 2026-12-29: "Yarm should be able to build spreadsheets with formulas"): on that
  file's own cells, none reaching another file, and each that covers a figure comes to it to the cent (portal
  `src/comms/worker/formulas.js`).
- **Git: one worktree per session** (JY, 2026-12-09, after three pushes in a day carried
  another session's commits and deployed them). A Claude session that will commit to a repo
  works in its own worktree: `EnterWorktree` (or `git -C <repo> worktree add
  .claude/worktrees/<topic> -b claude/<topic> origin/main`), so every commit on its branch is
  its own; `node_modules` is shared from the main checkout and Doppler's folder scope
  covers it. Ship: `git fetch && git rebase origin/main && git push origin HEAD:main`,
  then remove the worktree. The rule holds in personal_os too, though `install-hooks.js` skips that repo.
  **The shared hooks enforce it** (`yarms-core/githooks`; install
  once per machine and after a new clone: `node yarms-core/scripts/install-hooks.js`):
  pre-push (`scripts/safe-push.js`) refuses a push to main from the shared checkout until
  the pusher has read the commit list (`SAFE_PUSH_CONFIRM=<short sha>`), and refuses a
  portal or yarms_agents push while a dispatched run has gone over 10 minutes
  (`SAFE_PUSH_SKIP_RUNS=1` to override deliberately). Commit your own work; fetch first;
  never revert another session's uncommitted changes. Never
  leave finished commits unpushed or a checkout behind (JY, 2026-12-02): push in the same
  turn unless a run is in flight, or say why.

---

## Go-live runbook → the `go-live` skill

Standing up a new project, or onboarding a client? The step-by-step runbook (repo →
Supabase → model router → secrets → Railway → observability → QuickBooks → verify),
the gotchas learned the hard way, and the new-project checklist now live in
`.claude/skills/go-live/SKILL.md` — loaded when a go-live is happening instead of in
every session. Ask for the go-live runbook and it loads itself.

---

## Daily build log → also the build-in-public feed

Each build day produces a dated entry with two parts:
- **Shipped** — what actually got built/deployed (technical, precise — this is the documentation).
- **Build-in-public** — a short, shareable narrative of the day's progress
  (LinkedIn / newsletter-ready). Outbound-marketing fuel: "building this in the open."

One habit produces both the project record *and* marketing content.

**Where it lives:** a cloud loop, not local files — the nightly daily-build-report loop in
`yarms-control-plane` writes one row per day to the `build_log` table in the central usage
Supabase. That table is the history; there is no local `build-log/` folder. Only the
technical "shipped" half is generated today — the build-in-public narrative is a reserved,
not-yet-generated column. Mechanics: `yarms-control-plane/CLAUDE.md`.
