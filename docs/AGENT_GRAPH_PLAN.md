# Civic assistant → LangGraph: plan (approved 30 Nov 2026; G1-G4 done)

Date: 30 Nov 2026. Branch: `claude/beautiful-shannon-docbgm` (main untouched).

## Goal

One conversation can do several jobs in a row: "has my pothole been fixed? no?
then escalate it — and also report a broken streetlight". Later, specialist
agents can be added without rewriting the assistant.

## Why a framework change is justified

`PLAN.md` says "no change of framework". This is an exception asked for by the
team on 30 Nov 2026, for these reasons:

- Today the engine (`services/agentFormFiller.js`, 1,342 lines) is one state
  machine for one job: filing. Status is a single canned reply; there is no
  escalation; one request per conversation.
- Each new job added to that file makes it harder to change safely. A graph
  gives every job its own node, with shared state and clear edges.
- LangGraph's `interrupt()` is a built-in "stop and ask the human" step. That is
  exactly our rule that humans confirm consequential actions.

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | **LangGraph.js** (`@langchain/langgraph`, Node ≥ 18) inside the existing backend, not a Python service | Same language, same process, still runs locally, no new deployment |
| 2 | **Wrap, don't rewrite.** Today's filing engine becomes the `file_request` node unchanged | Its 7 test files and every fix since 13 Nov keep working |
| 3 | **Rules choose first, AI second.** The router tries rules; AI is asked only when rules cannot tell. AI never runs a tool directly | Fail-closed; works with no key and with a small self-hosted model |
| 4 | **Every write pauses for a yes.** Filing and escalating go through `interrupt()`; reads (status) do not | CLAUDE.md: humans confirm consequential actions |
| 5 | **Writes only through `workflowEngine`.** Escalation is a workflow transition the citizen is allowed in `WorkflowMaster` metadata | Metadata-driven; no new permission code |
| 6 | **In-memory checkpointer** (`MemorySaver`), 30-minute expiry like today's sessions | No new tables. A Postgres checkpointer would add tables, so it needs its own written case later |
| 7 | **No new routes or pages.** Same `POST /agent/chat`, same reply shapes, behind `AGENT_ENGINE=graph` (default stays `classic`) | Instant rollback; frontend unchanged |
| 8 | **Multi-agent comes last**, and only once one graph works | Each extra agent adds AI calls and latency |

## The graph

```
 citizen message
       │
   [understand]  rules → AI if unsure → list of jobs, e.g. [status, escalate, file]
       │
   [next_job] ──── none left ───► [reply]
       │
 ┌─────┼──────────────┬──────────────────┐
[check_status]   [escalate]          [file_request]   (today's engine)
   read only    interrupt: "Escalate   interrupt: summary card
                 #CK-12? yes/no"        "Send it?"
       └─────────────┴──────────────────┘
                     │
                 back to [next_job]
```

## Slices (each ends with all tests passing)

| ID | Slice | Done when |
|---|---|---|
| G1 | Add LangGraph.js; graph with `understand → file_request → finish` that wraps today's engine; `AGENT_ENGINE` switch | **Done 30 Nov.** `services/agentGraph.js`; the chat route uses the switch. `tests/agentGraph.test.js` reruns all 76 civic assistant tests through the graph: all pass. No checkpointer yet (the engine keeps its own sessions); added in G3 |
| G2 | `check_status` node: the citizen's records, plus one record by reference ("what about PR-00012?") with its last workflow step | **Done 30 Nov.** `services/agentStatus.js` (rules, read only). A half-filled report keeps its draft and its question (or summary card) is asked again. A reference shows only to its owner or staff allowed by area rules; others get "could not find". Fixed in both engines: "update it, the area is …" at the summary card was answered with a status list. Tests: `backend/tests/agentGraphStatus.test.js` |
| G3 | `escalate` node: offers only the transitions `WorkflowMaster` allows the owner; asks yes/no; runs through `workflowEngine`; audited | **Done 30 Nov.** `services/agentEscalate.js`; graph pauses with LangGraph `interrupt()` ("Which one?", always "Shall I escalate…? yes/no") on an in-memory checkpointer, one thread per user and chat, 30 min, deleted when the turn ends. Grievance rows `submitted→escalated` (citizen) and `escalated→approved/rejected` (director, admin) in seed.js and `npm run assistant:upgrade`. Offered after `escalate_after_days` (module assistant settings, default 3). Others' records: "could not find"; a module without the row: "cannot be escalated". Director's queue picks it up from the workflow. Tests: `backend/tests/agentEscalate.test.js` |
| G4 | Several jobs in one message, done in order, each confirmed | **Done 30 Nov.** `services/agentJobs.js` splits by rules at "and", "also", "then", ";" or a sentence end, only where the jobs differ ("garbage and a bad smell" stays one report; "…and when will it be fixed?" stays with its status question). Graph: `understand → next_job → job → next_job … → finish`. Status and escalation run first as written, the report last; an escalation's yes/no pauses the queue and the rest runs after the answer; one reply per turn. Mid-report, a short leftover ("severe") answers the report. Tests: `backend/tests/agentJobs.test.js` |
| G5 | Real-model run: the five conversations plus five multi-job ones, with Gemini and the self-hosted model | **Script ready 30 Nov:** `npm run assistant:eval` (`backend/scripts/assistantEval.js`) runs ten scripted conversations through the graph with whatever AI `.env` switches on and prints a table (pass, turns, questions, not understood, AI-worded replies, AI title, reply times); nothing is filed or changed. Rules-only baseline in the build sandbox (no AI, no location lookup): 10 of 10, median reply 13 ms. **Real Gemini run: pending, on the team's laptop** |
| G6 (later) | Specialist agents (e.g. a duplicate finder before filing) as subgraphs | Only if G5 shows the need |

## Risks

- **Size:** adds a dependency (`@langchain/langgraph` and `@langchain/core`). Checked with the secret scan and `npm audit` before merging.
- **Escalation needs metadata:** if no module's workflow allows a citizen to escalate, G3 needs a metadata row. That is configuration, not code.
- **Small models are weaker at choosing jobs:** decision 3 keeps rules in charge, so a weak model gives the rules-only result instead of a wrong action.
