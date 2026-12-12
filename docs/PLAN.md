# CIVIC-KALKI — Plan

Date: 11 Nov 2026. Deadline: **Sat 14 Nov 2026**. Evidence for every item is in `docs/ASSESSMENT.md`.

## Non-negotiables

- The metadata-driven thesis stays: new capabilities must not need new tables, pages or controllers.
- Existing tests keep passing. Tests are run locally before each commit.
- **Runs locally.** The project is demoed on one machine and is not deployed.
- Small reversible slices; no rewrite, no change of framework or language.

`CLAUDE.md` now says "Runs locally" (changed 11 Nov 2026).

## Status

| Tier | Slices | Status |
|---|---|---|
| 1 | DR1 | **Done** 11 Nov (see "DR1 notes") |
| 1 | B1 | **Done** 11 Nov: compare-and-set on status inside the transaction, 409 for the loser |
| 1 | B2 | **Done** 11 Nov: rules fire inside the approval transaction; children carry `source_entity_id` and `source_rule_id` (unique together) |
| 1 | S1 | **Done** 11 Nov |
| 1 | S2 | **Done** 11 Nov |
| 1 | A1 | **Done** 11 Nov: `services/aiClient.js`, 15 s timeout, retry on parse failure only, model from `GEMINI_MODEL` |
| 1 | A2 | **Done** 11 Nov: the client-built report is labelled "Deterministic summary — not AI output"; real reports are labelled "AI-generated". The no-key fallback now lists only the record's own fields (decision 7). **Tier 1 complete.** |
| 2 | R1 | **Done** 11 Nov: PDF and Excel built in the browser from the on-screen table, libraries loaded on click |
| 2 | N1 | **Done** 11 Nov: header bell fed by `GET /entities/notifications`, derived from `AuditLog` and workflow metadata; `NotificationRule.notify_role` overrides recipients; nothing stored |
| 2 | V1 (2D diagram and table) | **Done** 11 Nov: layered SVG and rules table on the Modules page, from `GET /forms/metadata`. **Tier 2 complete.** Checked by deploying a module with a rule through the No-Code Builder screens |
| — | T1 (CI) | **Done** 11 Nov: backend job (Postgres service, migrate, schema-drift check, seed, tests) and frontend build job, on every push and on pull requests to main. **Not yet seen running on GitHub:** this fork has no workflow runs at all, so Actions needs enabling in the repository's Actions tab. The same steps pass locally on an empty database |
| 3 | B7 | **Done** 11 Nov: lineage reads the B2 source link; exact-match audit fallback only for records created before it |
| 3 | V1 (3D) | **Done** 11 Nov: "View in 3D" toggle, 3D code loaded on click, offered only with WebGL, width ≥ 768 px and reduced motion off; pauses off screen; falls back to 2D below 30 fps. Frame rate was measured only in a headless browser, not on the demo laptop |
| 3 | V2 | **Done (chart and table)** 11 Nov: "Civic activity across wards" on the director dashboard, bars plus sortable table, from reports that opt in through their `ReportMaster` configuration. **3D columns not built**; not on the Governance page |
| 3 | F3 | **Done** 11 Nov: global focus-visible ring, reduced-motion block, byte-order marks removed, damaged characters repaired in 12 files |
| — | Demo rehearsal fixes | **Done** 11 Nov: the No-Code Builder wizard could not get past step 4 (its inline handlers used names that were not global); fixed and clicked through to a deployed module with a rule. Two published Civic Buzz posts are seeded so the page is not empty without AI |
| — | Product-readiness review | **Done** 12 Nov: see `docs/READINESS_REVIEW.md`. No code changed. Open blocker: AI has never been run with a real Gemini key |
| — | Interface redesign | **Done** 12 Nov, by request: design system (`frontend/src/theme.css`, tokens in `style.css`), homepage 3D scene from real metadata (`components/civicScene.js`), five role-specific home pages (`pages/dashboard.js`), shorter navigation, working mobile menu. The citizen home page's invented sample data was removed. No API, permission or workflow changed |
| — | Review fixes, batch 1 | **Done** 12 Nov: `npm run ai:check`; review bugs 1, 2, 10, 11, 12 fixed (one commit each) |
| — | Review fixes, batch 2 | **Done** 12 Nov: review bugs 3, 4, 8 fixed (one commit each). Bugs 5, 6, 7, 9 are not fixed; see "Known limitations" |
| — | Civic assistant rebuild | **Done** 13 Nov, by request: conversation engine in code (`services/agentFormFiller.js`), understanding layer with AI and a rules fallback (`services/agentIntentRouter.js`), services and required details from metadata, filing through the workflow engine; chat page and home card updated. Not run with a real Gemini key |
| — | Role gating | **Done** 13 Nov, by request: Civic Reports card on a record for director/admin only; Governance Intelligence director/admin only (403 for others); Civic Buzz create, upvote and follow for citizens only (403 for others, controls hidden). Rules in [`docs/ROLE_MATRIX.md`](ROLE_MATRIX.md) |
| — | Write guard (audit findings 1–4) | **Done** 13 Nov, by request: one guard (`assertCanWriteEntity` → `canActorWrite` in `services/workflowEngine.js`) on entity edit/delete, values and files: coordinator area scope (403), status lock (409 once approved/rejected/deleted, or past draft when it is not the caller's workflow turn), audit row with old/new values (`AuditLog.changes`, new nullable column) in the same transaction. Delete is now a workflow transition to `deleted`. Tests: `backend/tests/writeGuard.test.js` |
| — | Auth hardening (audit findings 5–7) | **Done** 13 Nov, by request: `/translate` stays open to signed-out visitors (public pages); max 100 texts × 2000 chars, language-code check, 60 req/min per signed-in user or per IP when signed out (429); the language selector sends batches of 100. A token whose user was deleted gets 401. `checkRole` always compares whole role names (jurisdiction routes passed a string). Tests: `backend/tests/authGuards.test.js` |
| — | Case panel layout | **Done** 13 Nov, by request: verdict banner first (rule-based suggestion, coloured go / review / stop / idle, buttons inline), four counts (required items, flags, similar nearby, days in status), AI summary as bullets, then checklist (missing first) beside flags and similar cases. `days_in_status` and `days_since_filed` added to the panel response. Layout only; no rule or AI change |
| — | Civic assistant: human voice, location and photo | **Done** 13 Nov, by request: after the ward the assistant asks once for the exact spot (landmark/street, or "use where I am") and once for a photo (both skippable, with chips). Rules still decide every question; AI may only reword it (`services/agentVoice.js`) and the wording is discarded unless it still asks the same question, keeps every choice, makes no promise, uses no system word, invents no number and makes no claim about people or seriousness the resident did not make. AI-worded replies carry `voice: "ai"` and an "AI-worded" label in the chat. Known gap: the database still has pre-seed service descriptions, which weakens service matching without AI (7 agent tests) |
| — | Civic assistant: gaps closed | **Done** 18 Nov, by request: a double tap on "yes" filed two records; a filing flag now sends the second a "sending it now" reply (test fails without the guard). Every question and the summary carry `progress` (service, the summary's plain rows, required items left), shown as a live card above the chat. Camera button (`capture="environment"`: rear camera on phones, file picker on desktop). Photos are shrunk in the browser to at most 1600 px JPEG before upload; a 10.5 MB phone-size photo became 0.9 MB (it was over the 10 MB server limit before). Driven in Chromium end to end: pothole, three answers, camera photo, Send, record filed to the Kothrud coordinator. Not run with a real Gemini key |
| — | Civic assistant: area, title, speed | **Done** 19 Nov, by request. **Area:** asked openly ("Which area or neighbourhood is this in?") with no list of this city's names; if the phone shared a position inside a covered area, that area is offered with "Somewhere else" (declining is remembered); the covered areas are listed only after an answer that matches none. A country or state with nothing under it is no longer offered (a test had left one in a demo database; that test now cleans up). **Title:** the record's title names the problem and the area ("Food issue in Kothrud"), not the first line; openings like "I want to lodge a complaint regarding" are removed. With AI, a title is suggested in the background and used only if it passes checks (no complaining phrasing, system words, promises, invented numbers, claims or personal names); it is labelled "What (title worded by AI)" and the record is filed under exactly the title shown. **Speed:** an answer that is exactly an offered choice, "skip" or an area name needs no AI call; rewording is used only for replies in the resident's own words and waits at most 2.5 s (`AI_VOICE_BUDGET_MS`); the title never delays a question (summary waits at most 2.5 s, `AI_TITLE_WAIT_MS`). Measured with a 1 s AI stub: whole report 10.0 s / 10 AI calls before, 3.0 s / 4 after; each tapped answer 2 s before, under 10 ms after. Not measured with a real Gemini key |
| — | Civic assistant: tested with a real Gemini key | **Done** 19 Nov. Five citizen conversations run through the real engine twice. Rules only: 2 of 5 reach the summary (an everyday "the light outside my house…" was routed to job postings; Hinglish and answers in own words get stuck). With AI: 5 of 5, 1-4 questions, AI titles. Found and fixed with the real model: dates invented without today's date (prompt now has it); severity guessed from the description (a judgement field is now taken only from the citizen's own answer); AI failures were silent (now logged); a chat AI call could wait 15 s (now `AGENT_AI_TIMEOUT_MS`, default 8 s); a choice answered in own words stayed stuck while the AI was paused (now read by AI anyway); `gemini-3.5-flash-lite` often answers 503 "overloaded", so `GEMINI_FALLBACK_MODEL` retries once on another model. Measured: model median about 0.9 s, spikes 5-9 s; a full report 5-10 s with AI, taps instant |
| — | Civic assistant: what a coordinator needs | **Done** 19 Nov, by request. A topic alone ("a complaint regarding water") now gets one question first: what exactly is happening; the answer becomes the complaint details (the service-confirming "yes" is no longer added). Form metadata says what the assistant asks: `options.chat = { ask, order, question }` on a parameter. The Grievance form asks, after the problem questions and the photo and each skippable: since when (`date_of_incident`), who is affected (new optional field `affected_scope`), a call-back number (`reporter_phone`); kind and severity have plain wording. Dates like "since 2 days", "since Monday", "2 din se" are read without AI. A description given as a choice answer is kept as detail. Area names forgive spacing and small typos ("shivaji nagar"); a near miss asks "Did you mean…?". An optional detail is never inferred from a single shared word ("outside my building" is a place). A service description that is not an action is not read out as one. **Existing databases need `npm run demo:reset`** for the new form field and descriptions; do not re-run `npm run seed` on a database with real records: it deletes their answers (seed.js step 4) |
| — | Civic assistant: home card fixes | **Done** 19 Nov, from a real-key test on the home card. AI rewording now gets the bare question and its acknowledgement replaces the engine's lead (it said sorry twice before). The home card handles the "Add a photo" and "Use where I am" chips like the chat page (it sent `__attach_photo` as text); a picked photo is shrunk and sent at once; the engine never files a chip's internal value as words. New `npm run assistant:upgrade`: brings an existing database's assistant settings up to date (descriptions, field chat settings where none, new fields, module settings rows) without deleting anything; admin-edited settings are kept; idempotent. `seed.js` now runs only when started directly |
| — | Civic assistant: edit the summary | **Done** 19 Nov, by request: "Edit details" on the summary card (both chat screens) turns it into inputs (title, area, exact spot, each detail; dropdowns for choices, a date picker, text boxes). Only changed values are sent (`edits` on `POST /agent/chat`); the server checks each like a chat answer, applies what passes, explains what does not, and shows the updated summary. A title typed by the citizen is filed exactly as written. Nothing is sent until "Send it". Shared editor `frontend/src/components/summaryEditor.js`. Checked in the browser on the home card and the chat page |
| — | Coordinator case panel | **Done** 13 Nov, by request: replaces "Civic Intelligence Analysis" on the record page. Checklist, flags (rules in `DashboardMaster` `case_flag_config`), similar cases and one suggested workflow action are rule-based (`services/casePanel.js`); the only AI output is a 2-3 line brief, grounded, cached per state of the record. Area-scoped. Suggestions audited in `AIExecutionLog`. No new tables. Not run with a real Gemini key |
| — | Self-hosted model (experimental, branch only) | **Removed** 30 Nov, by request. It had added `AI_PROVIDER=openai` (any OpenAI-compatible server: vLLM on Modal or Ollama), a Modal deploy script and its tests; it was never run with a real model. `services/aiClient.js` and `scripts/aiCheck.js` are back to their earlier versions: Gemini only |
| — | Civic assistant on LangGraph, slice G1 | **Done** 30 Nov, by request (plan and reasons: [`docs/AGENT_GRAPH_PLAN.md`](AGENT_GRAPH_PLAN.md), an agreed exception to "no change of framework"). LangGraph.js added; `AGENT_ENGINE=graph` sends `POST /agent/chat` through `understand → file_request → finish`, where `file_request` is today's engine unchanged. Default stays classic. Whole assistant suite passes through the graph. Adds no npm audit findings. Next: G2 status mid-conversation |
| — | Civic assistant on LangGraph, slice G2 | **Done** 30 Nov, by request: `check_status` node (`AGENT_ENGINE=graph`). "My requests" or a reference ("what about PR-00032?") is answered mid-conversation by rules, with the record's last workflow step; the half-filled report is kept and its question asked again. Owner or area-allowed staff only. Bug fixed in the classic engine too: a correction starting "update it…" at the summary card got a status list. Next: G3 escalate |
| — | Civic assistant: any place in India (L1) | **Done** 30 Nov, by request. A place that is not one of our area names ("Karve Nagar", "near FC Road") is looked up on OpenStreetMap (Nominatim, `services/locator.js`) and matched to our jurisdictions, most specific first: covered ward, else city, else state; ancestors must agree. A ward keeps its name as the record's area; a city or state does too if an area coordinator is assigned to it, otherwise the record goes to the general coordinator. The summary shows the place, "Goes to" and "map data © OpenStreetMap contributors"; the citizen still confirms. A phone position the browser could not name is reverse-looked-up once. Also on the summary card's area edit. Deterministic, not AI; only the place text or coordinates are sent; one request per second, cached; off, down or slow (3 s) = the area list as before. Off in tests unless a test turns it on. Tests: `backend/tests/locator.test.js` (stand-in server). **Not run against the real Nominatim** (blocked in the build sandbox). For India-wide routing, run `npm run import:geo:osm` once (see the next row) |
| — | Jurisdictions from OpenStreetMap; general coordinator routing | **Done** 30 Nov, by request. **Import:** `npm run import:geo:osm` (`backend/scripts/importGeoOsm.js`) builds India → states → districts, cities and towns from OpenStreetMap (Overpass), English names, OSM id kept in `code` so re-runs rename instead of duplicating; existing rows with the same name are reused; `--state`, `--dry-run`, `--no-towns`. Replaces `import:geo` for the assistant: that package lacks current names (no Gurugram or Prayagraj). **Routing fix (also a pre-existing bug):** a record keeps an area name only when an area coordinator is assigned to it (case-insensitive); otherwise its area is empty and it goes to the general coordinator, with the jurisdiction and place still saved. Before, a record under a named area with no area coordinator (in the demo: Aundh, Shivajinagar, Hadapsar) could be reviewed by no coordinator. Reports that group by area show these as Unassigned. Tests: `backend/tests/importGeoOsm.test.js` (fake Overpass), routing cases in `backend/tests/locator.test.js`. **Not run against the real Overpass** (blocked in the build sandbox) |
| — | Fix: "karvenagar" filed as Karimnagar | **Done** 30 Nov, from a real test on the team's laptop. After `import:geo` added 4,242 city names, the assistant's spelling rule (two letters off allowed) matched "its in karvenagar, pune" to Karimnagar, Telangana, and never asked OpenStreetMap. Now typo matching and "did you mean" run only on a short area list (60 or fewer, `FUZZY_MAX_AREAS`); a long list takes exact names only, and a name found in two places is not guessed; the rest goes to the OpenStreetMap lookup, which checks that city and state agree. The AI is no longer shown a partial list of areas. Filler words are removed before searching ("its in karvenagar, pune" → "karvenagar, pune"). Tests in `backend/tests/locator.test.js` |
| — | Fix: "karvenagar, pune" filed under Anandnagar | **Done** 30 Nov, from a real test with OpenStreetMap. Nominatim's first answer was the Karvenagar Flyover, whose address named Anandnagar, not Pune. Now: five answers are asked for and an area (suburb, neighbourhood, village, town, city…) wins over a road or shop; a city the citizen typed ("…, pune") wins over another place the answer sits in, unless the answer is inside that city; the area answer is no longer also kept as the exact spot, so "where exactly?" is asked. Tests in `backend/tests/locator.test.js` |
| — | Fix: "bibewadi pune" not taken | **Done** 30 Nov, from a real test. (1) With AI on, the answer to "which area?" was read as more complaint detail ("I have added that to the details") and never looked up; an area answer is now never added to the description. (2) Nominatim does not forgive spelling (OpenStreetMap has Bibwewadi); when the map finds nothing but the citizen named a city we have, the record goes to that city with their words kept as the spot, and the reply says so. "X area in Y" is searched as "X, Y". Tests in `backend/tests/locator.test.js` (the first reproduces the screenshot's reply without the fix) |
| — | Places with typos: Photon and AI spelling | **Done** 30 Nov, by request. Search order (`locator.lookup`): Nominatim (exact) → Photon (`photon.komoot.io`, same OpenStreetMap data, typo-tolerant, India bounding box, one request per second) → an AI spelling suggestion (`services/placeSpelling.js`, via the existing fail-closed `askJson`) that is used only if Nominatim or Photon then finds it. Any result that is not an exact name match must look like what was typed (a few letters off, scaled to length) and is offered as "Did you mean …?" with Yes/No; the AI one is labelled "spelling suggested by AI, checked on OpenStreetMap". No falls back to the city the citizen named. The summary card's area edit never guesses. `PHOTON=off`, `AI_PLACE_SPELLING=off` switch them off. Tests in `backend/tests/locator.test.js` (stand-in Nominatim and Photon, AI suggestion replaced). **Not run against the real Photon or with a real AI key** |
| — | Fix: title "Pothole spotted today in Pune" | **Done** 30 Nov, from a real test. Titles no longer carry when it was seen ("spotted", "noticed", "today", "yesterday"…): removed from rule titles, and an AI title containing them is not used (the AI prompt says so too); the date is its own field. The title names the neighbourhood found on the map ("in Bibwewadi"), not only the jurisdiction that handles it ("Pune"). The exact spot drops a leading "its" ("near vit college"). Tests in `backend/tests/locator.test.js` |
| — | Civic assistant on LangGraph, slice G3 (escalate) | **Done** 30 Nov, by request (`AGENT_ENGINE=graph`). "Escalate PR-00032", "nothing has happened yet" or "follow up" → the citizen's own request takes the move its module's workflow gives the citizen from its status (nothing named "escalate" in code). Asks "Which one?" when several qualify and always "Shall I escalate…? yes/no" (LangGraph interrupt, in-memory checkpoint, 30 min, no new tables); re-checked, then `executeWorkflowTransition` (permission, audit, approval history, notifications). Configuration: Grievance `submitted→escalated` (citizen), `escalated→approved/rejected` (director, admin), added by seed.js and `npm run assistant:upgrade`; `escalate_after_days` in the module's assistant settings (default 3; kept when the ask switches are saved). The director's queue shows escalated records (workflow-driven feed); "With the director" counts and the status label include them. A status answer says when a request can be escalated. Mid-report, the report is kept and resumed ("Now, back to your report.", also replacing G2's awkward "Back to your report a problem… report"). **Existing databases: run `npm run assistant:upgrade`.** Tests: `backend/tests/agentEscalate.test.js` |
| — | Escalation wait on the Modules page | **Done** 30 Nov, by request. Assistant settings panel: "Citizens may escalate after [ ] days without a decision" (empty = default 3, 0 = at once), with a note when the module's workflow gives citizens no such move. `GET /forms/assistant/:id` adds `escalation { after_days, set, workflow_allows }`; `PUT` accepts `asks.escalate_after_days` (0-365 whole days, or null for the default) and refuses anything else with a 400. Admin/director only, as before. Tests in `backend/tests/assistantSettings.test.js`; checked in Chromium (saved 0 on Grievance) |
| — | Reference numbers visible | **Done** 30 Nov, from a real test ("I can't see complaint numbers anywhere"). Every row on the home pages (citizen's "Your requests", coordinator and director lists) starts with its reference (PR-00027), and the record page shows it beside the status, with a hint that it can be quoted to the assistant. Before, it appeared only on the full records list and the chat's "Sent" card. Checked in Chromium as the demo citizen |
| — | Civic assistant on LangGraph, slice G4 (several jobs) | **Done** 30 Nov, by request (`AGENT_ENGINE=graph`). "What is the status of PR-00012 and there is a pothole outside my building" → the status answer and the report's first question in one reply; "escalate PR-00027 and what about PR-00031?" → "Shall I escalate…?", then after yes (or no) the status too. Rules only (`services/agentJobs.js`); a message with one job is handled exactly as before. Next: G5, the real-model run |
| — | Civic assistant on LangGraph, slice G5 (test run) | **Script done** 30 Nov: `npm run assistant:eval` runs ten scripted citizen conversations (everyday words, Hinglish, own words for a choice, a neighbourhood not on the list, topic only, and five multi-job or typo cases) through the graph with Gemini (if `.env` has a key), and prints and saves a results table (`backend/eval-results/`, not committed). Reports stop at the summary card and escalations are answered "no": checked that a run adds no records, history or audit rows. Rules-only baseline here: 10 of 10, median reply 13 ms. **The Gemini run is still to be done on the team's laptop** |
| — | G5 first Gemini run, and fixes from it | **Done** 30 Nov, team laptop: 10 of 10 passed with Gemini + OpenStreetMap, but Gemini was mostly unavailable (`gemini-3.5-flash-lite` busy; the fallback model answered 429 "exceeded your current quota" from conversation 4), so most replies came from the rules; Gemini's effect is not measured yet. Bugs it found, fixed: (1) Hinglish "paani nahi aa **raha**" filed under the town Raha: with a long place list, names shorter than 6 letters are taken only from an answer to "which area?"; (2) "karvenagar" again became the Karvenagar Flyover (OpenStreetMap writes "Karve Nagar"): when Nominatim finds only a road or building, Photon is asked for the area and its answer is used if it matches the spelling; a title names the area a road sits in, not the road; (3) long rule titles lose a trailing duration ("…in our lane for a week and it stinks" → "…in our lane"); short ones keep it. Test script: an "AI failures" column and `--pause=N` between conversations. **Rerun with Gemini after its quota resets** |
| — | First login after `npm run dev` failed | **Done** 11 Dec, by request. Cause: `npm run dev` started Vite and printed the URL at once, while the backend could take seconds to load; a login in that gap reached no backend, the Vite proxy answered an empty 500 and the page said "Invalid server response". `scripts/dev.js` now starts the frontend only after the backend answers `/health`. A response without JSON now says "Cannot reach the CIVIC-KALKI server" instead (`frontend/src/api.js`). Backend tests pass |
| — | Resolution steps after approval (R-FIX) | **Done** 11 Dec, by request: Grievance goes on after approval (start work → fixed with a note → citizen confirms or reopens). See "Resolution steps" |
| — | Proof of fix photo (R-FIX 2) | **Done** 11 Dec, by request: "Mark as Fixed" requires a photo; the citizen sees note and photo before confirming. Generic "step fields". See "Proof of fix" |
| — | Assistant icons | **Done** 11 Dec, by request: emojis in the civic assistant (home card chips, floating bar, Assistant page, the server's "Use where I am" / "Add a photo" chips) and the language menu replaced with Lucide SVG icons (ISC licence, `lucide` npm package, only the icons used are bundled) through `frontend/src/components/icons.js`. The server now sends chip labels without emoji; the page adds the icon by chip value. Then the rest of the app: Create Civic Meme, Governance Intelligence badges, case panel verdict and checklist marks, Module Builder icon picker (now icon keys drawn by `capabilityIcon`; emoji stored in older data still map to the same icons), close buttons, Civic Buzz upvoted/following, pinned areas, home workflow steps. Checked in the browser for every role: no emoji on screen. Left on purpose: code comments and the emoji-to-icon table in `utils/terminology.js` (reads older data) |
| — | Staff do not file records | **Done** 11 Dec, by request: "Start Civic Action" / "Start New Initiative" on All records, and each module's start button on Modules, show for citizens only. Every module's workflow lets only the citizen send a draft (draft → submitted), so for staff these made drafts that could never be sent. Checked in the browser for all five roles. Then, also by request: `GET /entities/entity-types` returns `can_start` per module for the caller (a form, and a workflow step out of draft for their role; never Civic Campaign, which is filed through Civic Buzz). The Modules page shows a start button only where it is true, and a citizen's form-page dropdown lists only those modules, so Donation Transaction and Civic Campaign are no longer offered; an old link to one opens the first module they can file. New `tests/canStart.test.js` |
| — | Civic Buzz: photo of the situation | **Done** 11 Dec, by request: the Civic Buzz creator has a Photo step (Type, Issue, **Photo**, Style, Caption, Preview): take a live photo (in-page camera where the browser allows it, else the phone camera) or upload one (JPEG, PNG, WebP); it is resized to 1600 px in the browser, which also drops metadata such as GPS, and becomes the card background behind the chosen caption. Optional: without one the card keeps the plain background. Cards now render as JPEG (a photo card as PNG was several MB); `/buzz/upload-image` alone accepts up to 8 MB of JSON (everything else keeps 1 MB) and only PNG / JPEG / WebP whose bytes match the type (no SVG). Checked in the browser with a fake camera and an upload; tests in `tests/buzz.test.js` |
| — | Civic Buzz: card images not showing | **Done** 11 Dec, reported by the user: published cards showed alt text instead of the image. Cause: the server stores `/uploads/…`, which in the browser only the `/api` prefix reaches (the bare path returned the app page). `mediaUrl()` in `frontend/src/api.js` now resolves it in the feed, detail window, carousel, post page and share/download. Also: an uploaded card is shown whole in a square frame without the caption drawn over it a second time; and the "image failed" fallback put an SVG with double quotes inside a double-quoted attribute, which leaked text such as "CIVIC KALKI" /&gt;" onto the page (now escaped, and tried once) |
| — | Governance Intelligence page simplified | **Done** 11 Dec, by request. Same `ws-` building blocks as the staff home pages, titled "Donation checks": a focus box ("N donations need attention", most serious first), four numbers instead of six, one row per donation with its problems in plain words and what to do, the five checkpoints with waiting days, and the stakeholder notes and exact evidence folded under "More detail" for auditors. The AI summary shows only when AI ran, labelled. Each exception from the server now also carries `entity_id`, `entity_name`, `entity_stage` and, for the waiting checks, `age_days`, so the page links to the record instead of parsing the evidence text. The data is still the 18 simulated donations from `seed.js` (no way to file a real donation yet) |
| 3 | Remaining Should/Could items (F2, B3, B4, M1, G2, B5, B6, F1), V2 3D columns | On hold until the review findings are decided |

## Resolution steps (R-FIX, agreed 11 Dec)

Problem: a Grievance ends at "approved". Nobody records that the work was done, and the citizen cannot say whether it was fixed.

Plan, as WorkflowMaster rows for Grievance (no new tables, pages or controllers):

| From | To | Who | Note |
|---|---|---|---|
| approved | in_progress | coordinator_area, coordinator_general | |
| in_progress | resolved | coordinator_area, coordinator_general | required: what was done |
| resolved | closed | citizen (owner) | |
| resolved | reopened | citizen (owner) | required: what is still wrong |
| reopened | in_progress, resolved | coordinator_area, coordinator_general | resolved needs a note |

Engine changes, justified: "approved" was hard-coded as terminal, so the rows above could never run; now the configured rows decide. A note is required for `rejected`, `resolved` and `reopened`, enforced server-side. Records at a step after approval stay public (public list, map, location, meme eligibility) and locked, and escalation is not offered for them. "After approval" is worked out per module from its own WorkflowMaster rows (`services/publicStages.js`, reloaded before each request), not from status names: Donation Transaction also ends at `closed` but is never approved, so it stays private. A name list would have published it; an existing test caught that. `npm run assistant:upgrade` adds the rows to an existing database.

**Done 11 Dec.** Checked in the browser end to end on record #22 (coordinator verifies, director approves, coordinator starts work and marks it fixed with a note, citizen confirms). New `tests/resolution.test.js`; all backend tests pass. The bell's text still uses raw status names ("in_progress" → "resolved"), and the citizen reads the fix note in the Activity log tab.

Not in this slice: proof photo on "resolved", auto-close when the citizen does not answer, resolution steps for other modules and the Module Builder.

## Proof of fix (R-FIX 2, agreed 11 Dec)

Problem: "Mark as Fixed" needs only a note, so there is no proof, and the citizen sees the note only in the activity log.

Plan, no new tables, pages or controllers:
- **Step fields**, a generic engine capability: a form field with `options.step = { status, required, accept }` is filled in by whoever takes the workflow move into `status`, not when the record is filed. It is left out of the filing form, the assistant and the case-panel checklist.
- Grievance gets one, `proof_of_fix_photo` ("Proof of Fix (Photo)") in Evidence → Attachments: required for `resolved`, JPEG/PNG/WebP only. `npm run assistant:upgrade` adds it to an existing database.
- `POST /entities/:id/transition` also accepts multipart (`photos`). The files, their FileRepository rows, the field value and the transition commit in one transaction; refused without a required photo or with another file type. Upload settings move from `routes/file.js` to `services/uploadStorage.js` so both use the same folder, size and type limits.
- `GET /entities/:id/workflow` gives, per allowed move, the step fields it needs, and, to the owner and staff only, the latest step's note and photos. The record page asks for the photo in "Mark as Fixed" and shows note and photos to the citizen above "Yes, It Is Fixed" / "Not Fixed: Reopen". Photos stay owner-and-staff only, like other attachments.

**Done 11 Dec.** Checked in the browser on a new Kothrud grievance: "Mark as Fixed" is refused without a photo, the photo previews before sending, and the citizen sees the note and photo above "Yes, It Is Fixed" / "Not Fixed: Reopen". `tests/resolution.test.js` now covers missing and wrong-type photos (nothing kept on disk), the saved files and audit row, who sees the photos, and that the proof field is not part of filing. A non-allowed file type on any upload is now a 400 with its message instead of a 500.

## Civic Buzz: admin-only review (agreed 11 Dec)

Decision (user, 11 Dec): posts and memes go public directly (they pass the safety checks when made); only the admin reviews them afterwards and takes down what should not stay, or restores it.

Plan, no new tables, pages or controllers:
- `POST /buzz/:id/moderate` (admin only): `take_down` (published → hidden, note required, kept as the admin's BuzzReport) or `restore` (hidden → published; the post's reports are cleared as reviewed). `GET /buzz?review=1` (admin only): hidden and reported posts with report count and reasons. Hidden posts are readable by their author and the admin only (before: also coordinators and director). The 3-report auto-hide stays as a safety net; the admin sees those posts under Review.
- Meme Studio moderation (`/meme/campaigns` list, publish / reject / hold, photos and impact of unpublished memes) becomes admin only; coordinators lose it. `npm run assistant:upgrade` removes the coordinator moderation rows of Civic Campaign; seeding creates admin rows only.
- Civic Buzz page: "Review" chip and Take down / Restore on cards, admin only. Admin home links to it; the coordinators' broken "Civic Buzz review" link is removed.
- Residents: "Create Civic Meme" on a record opens the working Civic Buzz creator linked to that record; the homepage "Open Civic Buzz Studio" link goes to Civic Buzz. The Meme Studio (submissions shown nowhere) is no longer linked.

**Done 11 Dec.** Checked in the browser: the admin takes a post down (refused without a note), finds it under Review with the note, and restores it; coordinators and residents see no review controls, and `?filter=review` gives them the normal feed; the resident's "Create Civic Meme" opens the creator with the record preselected. Also fixed: the Civic Buzz page attached another click handler each time the list reloaded, so after switching tabs one Upvote click was sent several times. New tests in `tests/buzz.test.js` ("Admin-only review").

## Admin adds users with a role (agreed 11 Dec)

Problem: the admin can change an existing user's role but cannot create an account; staff accounts had to sign up as citizens first.

Plan, no new tables or pages: `POST /admin/users` (admin only) creates an account with name, email, role and, for an area coordinator, a ward. The role and area rules are the ones "Change Role / Area" already applies, moved into `services/accounts.js` and used by both; sign-up uses the same email and password rules. The server generates a strong temporary password, returns it once, and stores only its hash; the admin passes it on and the person changes it on their Profile page. Users and roles page: "Add user" button, form with the same role and area fields, then the temporary password shown once with a copy button.

**Done 11 Dec.** Checked in the browser: the admin adds an Area Coordinator for Kothrud (refused without a ward), gets a 14-character temporary password once, sees them in the list, a second account with the same email is refused, and the new person signs in and lands on "My desk" for Kothrud. New `tests/adminUsers.test.js`. Also: the per-request reload of `services/publicStages.js` no longer turns a database outage into a 500 on every route; it keeps the last answer (never loaded: "approved" alone is public).

## Email notifications (agreed 11 Dec)

Decision: email first, not SMS. Every account has an email (the login); SMS needs a paid gateway, phone numbers the accounts do not have, and DLT registration of sender and templates in India.

Plan, no new tables (the schema already has NotificationRule and EmailTemplate, unused until now):
- Recipients are the bell's: the "who is told" rule moves out of `services/notificationFeed.js` into one function used by the bell and by email (NotificationRule roles when the step has rows, else the record's owner and the roles that act next, area-scoped; never the actor).
- Content: a built-in plain-language message per step (with the note and a link), or the step's EmailTemplate (`{{placeholders}}`) when a NotificationRule names one.
- `services/mailer.js` (nodemailer): SMTP when `SMTP_HOST` is set in `backend/.env`; otherwise each email is written to `backend/outbox/` (git-ignored), so nothing leaves the machine; in tests, kept in memory.
- Sent after the step commits; a mail failure is logged and never blocks or rolls back the step.
- Not in this slice: SMS, per-user opt-out, emails for records the rule engine creates.

**Done 11 Dec.** Checked in the app with no SMTP configured: the coordinator's check wrote emails for the resident and every director and admin; the director's approval for the resident and the Kothrud coordinator only; no actor emailed themselves; each `.eml` opens as a plain-text and HTML message with a link to the record. New `tests/emailNotify.test.js` (recipients, the "marked as fixed" message, an EmailTemplate replacing the built-in message, an unreachable SMTP server not blocking the step). README: "Email notifications".

## Tier 1 — correctness and a demo that cannot fail

Recommended order: DR1 first (it gives every later slice a working local test loop), then B1, B2, S1, S2, A1, A2.

| ID | Slice | Depends on | Effort | Done when |
|---|---|---|---|---|
| DR1 | **Demo readiness** (below) | — | M | A fresh clone reaches a logged-in dashboard with one command |
| B1 | Idempotent approval: validate inside the transaction, write with `updateMany where {entity_id, status: previous}`, return 409 when nothing changed | DR1 | S | 20 parallel approvals give exactly 1 success and 1 `ApprovalHistory` row |
| B2 | Atomic, idempotent rule firing: pass the transaction into `checkAndFireRules`; link each child to its source and rule with a unique pair | B1, decision 1 | M | Re-firing 10 times creates no extra entity; a forced rule failure leaves the status unchanged |
| S1 | Require login and role on metadata mutations (entity types, rules, forms), ownership on values and files, login on translate; ignore client `status` on create | DR1, decision 2 | M | New tests: anonymous and citizen callers get 401/403 on each route; existing suites pass |
| S2 | Anonymous reads return only public approved items without emails; audit requires login; cap `limit` at 100 | S1 | S | No `email` key in any anonymous response |
| A1 | `services/aiClient.js`: 15 s timeout, one retry on parse failure only, model name from env | — | S | With the network off, every AI action returns its labeled fallback within 20 s |
| A2 | Confirm how the client-side templated report at `entityDetail.js:651` is labelled; label it "Deterministic summary" or remove it | — | S | No non-AI text appears under an AI label |

### DR1 — Demo readiness

1. **One-command setup from a fresh clone.** Root `package.json` scripts: `setup` (install backend and frontend, `prisma migrate deploy`, `seed`, demo users) and `dev` (backend and frontend together).
2. **Seeded demo accounts** for citizen, area coordinator, director and admin, reusing `backend/scripts/seed-demo-users.js`. The coordinator's `assignedArea` must match the area of the seeded demo entities so the approval chain works on the first try.
3. **Reset script** `npm run demo:reset`: removes all entities, values, audit, approval history, AI logs and Buzz rows, keeps metadata, then reseeds. Replaces the name-pattern cleanup in `cleanAndSeedDemoData.js`.
4. **README "Run locally"** section: prerequisites, the two commands, accounts, reset, switching database.
5. **`docs/DEMO_SCRIPT.md`**: the click path for each deliverable, with an **AI-down path** (unset the key or disconnect: the assistant points to the manual form, the director report shows the deterministic label, governance runs in deterministic-only mode).
6. **Verify in a fresh clone** in an empty directory, following only the README.

**DR1 notes (done 11 Nov 2026).** Test baseline before any change: 185 of 198 passing; after DR1: 198 of 198, with no Gemini key. Corrections to this plan found while doing it:

- The migrations did not reproduce the schema (`JurisdictionMaster`, `Entity` coordinates and jurisdiction, `EntityType.location_visibility`, `AIExecutionLog.analysis_type` had been applied with `db push`). Added `20261111000000_schema_catch_up`, written so it is a no-op where the change already exists.
- `npm ci` failed in `backend/` (lockfile out of sync) and `npm test` never exited (agent session timer). Both fixed.
- The tests depended on things only the shared database had: a Gemini key in the environment (Buzz suite now sets a dummy one; the SDK is mocked), the Civic Campaign module (`seedMeme.js`, now part of `seed:all`) and a "Kothrud" locality (now in `seedDemoData.js`). Test 3.13 read campaign impact anonymously although the route requires a moderator; it now signs in as admin.
- "Park Renovation Request" exists only in the shared database, not in `seed.js`; the demo records use Movement and Grievance.
- `seed.js` rebuilds the forms of the seven core modules on every run, which deletes the field values of existing records in those modules. It must not be run against a database whose records matter. The README says so; the reset script refuses Supabase hosts.
- AI-down today: the assistant does not point to the manual form (it answers "I'm not sure I understood that"). A1 must add that. The director report shows a client-built summary under an AI heading, which is A2.
- Not verified: the Docker path of `npm run setup` (no Docker daemon in the session that built it; the compose file passes `docker compose config`). Setup was verified against a Postgres already listening on localhost:5432.
- The location test left behind an entity type it created (`loc-auth-…-PublicType`); it now removes it.

**S1 notes (done 11 Nov 2026).** Metadata mutations (entity types, rules, forms, sections, subsections, parameters) need admin or director. Entity create, update and delete, values and file upload and delete need a signed-in caller; values and files also need the owner or a staff role, and an entity with no owner (for example one created by a rule) can be changed by staff only. No existing test relied on anonymous writes.

- Client `status` on create: the manual form sends `status: 'submitted'`, so ignoring it outright would leave every form submission as a draft. The server now starts every entity as `draft` and honours a requested status only if the module's workflow lets the caller move their own draft there. `approved` and the like are ignored.
- **`POST /translate` stays anonymous (decision 4).** The language selector is on the home, login and signup pages, so requiring login would silently switch off translation before sign-in. It changes no data.
- **View and click counters stay anonymous (decision 5):** (`POST /buzz/:id/event`, `POST /meme/campaigns/:id/event`) are anonymous by design, deduplicated, and covered by existing tests. They are the one exception to "every write requires login".
- For S2: uploaded files are readable by anyone through `GET /files/entity/:id`, `GET /files/:fileId` and the static `/uploads` path.

**S2 notes (done 11 Nov 2026).** Anonymous `GET /entities` returns approved records only, whatever filter is sent. Owner email goes only to staff and to the owner. Audit and lineage need login. Anonymous reads of values and files work only for approved records. `limit` is capped at 100. A test walks the public read endpoints and fails on any `email` key.

- Anonymous `GET /entities/:id` on a record that is not approved returns 404, the same answer as a missing record (decision 6). The two assertions in `locationAndAuth.test.js` that expected 200 were updated.
- Not changed: files under the static `/uploads` path are readable by anyone who has the file name (names carry a random suffix). Any signed-in citizen can still read any other citizen's record by id; the plan only scopes anonymous reads.

**Database and venue network.** If the database stays on Supabase, every request depends on venue Wi-Fi, and `backend/db.js` waits up to 30 s before failing. Smallest fallback: a `docker-compose.yml` with Postgres and a `backend/.env.local.example` whose `DATABASE_URL` points at it; the same migrations and seed run unchanged. Gemini, map tiles and translation still need a network, so the demo script covers them: AI-down path above, and the map shown only if tiles load.

## Tier 2 — the visible missing deliverables

| ID | Slice | Depends on | Effort | Done when |
|---|---|---|---|---|
| R1 | PDF and Excel export of any report, generated in the browser from the result already on the page (`jspdf` + `jspdf-autotable`, `write-excel-file`), loaded on click | — | S | Both files open with the same rows as the on-screen table |
| N1 | In-app notifications as a derived feed from `AuditLog` and `ApprovalHistory`, matched to `NotificationRule.notify_role`, shown in a header bell in `components/layout.js`; no new table | B1 | M | Citizen sees each status change; coordinator and director see items entering their queue |
| V1 (2D) | Rule and dependency graph as a layered SVG diagram plus a table of rules, from `GET /forms/metadata`, mounted in the Modules page | — | M | Deploying a module with a rule in Module Builder adds a node and an edge without a code change |

Alternatives considered for R1: server-side `pdfkit`/`exceljs` (needs a new controller); print stylesheet plus CSV (not a real Excel file).

**Then T1 — CI:** install, run backend tests against a Postgres service container, build the frontend. Effort S.

## Tier 3 — after the above is solid

| ID | Slice | Depends on | Effort | Priority |
|---|---|---|---|---|
| V1 (3D) | "View in 3D" toggle on the rule graph | V1 (2D) | M | Should |
| V2 | Civic activity across wards: chart and table first, then 3D columns | V1 (3D) | M | Should |
| B3 | One user lookup per request instead of up to four | — | S | Should if the database is remote, otherwise Could |
| B4 | Indexes on `Entity(entity_type_id, status)`, `WorkflowMaster(entity_type_id)`, rule `(source_entity_type_id, event)`; cache the campaign type id | — | S | Could |
| B7 | Lineage from the B2 source link instead of string matching | B2 | S | Should |
| F2 | Shared `escapeHtml`, utility classes replacing inline styles on the three heaviest pages, one loading/empty/error component | — | M | Should |
| F3 | Reduced-motion block, focus-visible styles, encoding cleanup | — | S | Should |
| B6 | Short in-process cache for form and module metadata | — | S | Could (only helps with a remote database) |
| B5 | Reports and governance: aggregate in the database instead of loading every row | — | M | Could (demo data is small; the benefit was memory on a small host) |
| F1 | Route-level code splitting | — | S | Could (no benefit on localhost; the 3D and export libraries are already loaded on demand inside V1 and R1) |
| M1 | Move the `'Civic Campaign'` and `linked_movement_id` special cases into metadata | B2 | M | Could |
| G2 | N-level approvals from `ApprovalMatrix` | B1 | M | Could |

### 3D design (V1 3D, V2)

No new pages: both are widgets declared by `DashboardMaster.display_type` and mounted in existing pages.

| | Rule and dependency graph | Civic activity across wards |
|---|---|---|
| Shows | Entity types as nodes (size = entity count, colour = domain); rules as directed edges (solid = auto-approve, dashed = pending); click opens the module | One column per ward: height = open items, colour = share awaiting approval; click filters the list |
| Data | Existing `GET /forms/metadata` | A `ReportMaster` row (group by area, count) through existing `/reports/:id/execute` |
| Lives in | Modules page | Director dashboard and Governance page |
| 2D fallback | The Tier 2 SVG diagram | Chart.js bar chart; Leaflet circles where coordinates exist |
| Accessible equivalent | Table of rules | Sortable table of wards and counts |

- **Library:** `3d-force-graph` for the graph (layout, picking and camera controls included), plain three.js, which it already brings, for the ward columns. Alternatives: deck.gl (needs a basemap and ward geometry the data does not have); react-three-fiber (would force a framework change).
- **Loading:** the 2D view always renders first. The toggle dynamically imports the 3D chunk.
- **Fallbacks:** 3D is offered only with WebGL available, viewport ≥ 768 px and reduced-motion off. Rendering pauses when the widget is off screen. The table stays in the DOM for screen readers.
- **Budget on the demo laptop:** 3D chunk loads in under 1 s, holds ≥ 30 fps, otherwise the toggle is hidden. Page interactions respond in under 200 ms.

## Civic assistant: market-ready roadmap (agreed 19 Nov)

Principle: **code** holds only what must be the same everywhere (safety rules, the conversation engine, parsers); **configuration** holds what is asked and where it goes; the **AI** only understands and words, and never decides filing, routing, seriousness or completeness.

| # | Slice | Done when |
|---|---|---|
| A1a | Field roles (`options.chat.role`: description, photo, severity, person_name, contact_phone) and a per-module `assistant_config` row (`DashboardMaster`, like `case_flag_config`: ask area, exact spot, photo). The engine uses them; name-guessing remains only for forms without roles | **Done** 19 Nov: a module built with odd field names files through chat by its roles; with area/spot/photo off it asks none of them and files with no area (general coordinator queue); Citizen Passport's profile photo is no longer taken for a problem photo. Seeded roles on Grievance, Movement, Citizen Passport |
| A1b | No-Code Builder: per field "ask in chat", question, role; per module area/spot/photo | **Done** 19 Nov: Builder step 2 has a "Civic assistant" row per field (role, ask in chat, wording) and module switches (area, exact spot, photo); Phone and Photo/File field types added; the sample Pune-sector "Area" dropdown replaced by a Description field. Server checks the same rules (`services/assistantSettings.js`: role fits type, one field per role, question ≤ 300 chars). Created a module in the browser and filed one through chat with its own questions |
| A1c | Edit an existing module's chat settings: routes in the existing form controller, a panel on the existing Modules page | **Done** 19 Nov: `GET/PUT /forms/assistant/:entityTypeId` (admin, director; same checks as the Builder; one transaction; choices on a field are kept). "Assistant settings" on each module card opens a panel on the Modules page. Checked in the browser: an admin changed the Grievance severity wording and it was stored; a citizen sees no button. Tests: the changed wording is used on the next conversation; a bad change saves nothing; citizens get 403 |
| A2 | Replies in the citizen's language: language packs for the fixed sentences, AI replies in the citizen's language | **Assistant part done 19 Nov** (`services/agentLanguage.js`): the reply language is the script the citizen types in, else the language picked in the app; with AI, reply text, chip labels and summary labels are translated (chip values and answers never), cached per language; a translation that changes a number or reference, or is in another script, is not shown. Translated bubbles are marked `notranslate`. Without AI the English reply is shown and the page translator handles it as before. Checked with the real key in the browser: a Marathi report asked in Marathi, chips still fill the form. A Marathi conversation is asked and answered in Marathi. **Decision 19 Nov:** page translation keeps the unofficial endpoint (`translate.googleapis.com … client=gtx`, `routes/translate.js`) for the demo phase; replace it (language files for fixed text, Gemini or Google Cloud Translation for changing text) before any sale or real deployment |
| A3 | AI reads the photo: describes it and suggests a category, which the citizen confirms | A pothole photo alone produces a correct draft |
| A4 | Area aliases on jurisdictions | "SB Road" files under Shivajinagar |
| A5 | First turn in one AI call; typing indicator | First reply measured faster with a real key |
| A6 | Duplicate check before filing ("someone reported this nearby") | Test with a similar case |
| A7 | A release check of ~30 real conversations (en/hi/mr) against the real AI | Completion rate, questions per report and time reported |

## Dropped

| ID | Item | Reason |
|---|---|---|
| H1 | Uploads to Supabase Storage | Local disk is fine for a local demo |
| G1 | Persisting agent sessions across restarts | Was justified by cold starts |
| B8 | Response compression | No benefit on localhost |
| D1 | Framework or language migration | No deliverable is blocked by the current stack |
| D2 | Redis, job queue, websockets, email delivery | Not needed at demo scale |
| D3 | Server-side PDF/Excel; deck.gl ward map | New controllers or missing geometry |

## Realistic cut for Sat 14 Nov

Tier 1 and Tier 2 are roughly three working days in small slices. If time runs short, the order of sacrifice is: V2, V1 3D, then N1. Tier 1 is not cut.

## Decisions needed

1. **Schema for B2.** Add two nullable columns to `Entity` (`source_entity_id`, `source_rule_id`, unique together), no new table? Recommended: yes. Without it, idempotent rule firing, lineage and the graph all rest on matching text in audit rows.
2. **Anonymous access (S1, S2).** Recommended: every write requires login; anonymous visitors can read only public approved items, without emails. Any test that relied on anonymous writes is updated to log in first.
3. **Demo database.** Recommended: local Postgres as the primary on demo day, Supabase kept as the backup, both seeded from the same scripts.

## Known limitations

- **Civic memes (found 11 Dec, not fixed):** (1) No moderation screen: the API has `GET /meme/campaigns` and `POST /meme/campaigns/:id/transition` for coordinators, but no page uses them, and the coordinator home page's "Civic Buzz review" link (`/buzz?tab=review`) opens the public feed. Submitted memes cannot be published from the app. (2) Meme categories (`services/memeConfig.js`: potholes, garbage…) never match Grievance categories (Infrastructure, Sanitation…), so `/meme/my-issues` and `/meme/eligibility` reject every real record and "Create Civic Meme" on a record opens an unlinked studio. Since 11 Dec the studio is offered to citizens only: the record-page button (citizens, public records) and the homepage link (citizens and signed-out visitors, like Civic Buzz "Create Post") are hidden from staff, and staff who open `/meme/studio` go to their home page.

From `docs/READINESS_REVIEW.md` (bug numbers are the review's). These are known and deliberately not fixed before the demo.

| Review bug | Limitation | What it means in practice |
|---|---|---|
| 5 | **There is no resolution step.** A record's workflow ends at "approved". Nothing records that the problem was fixed, by whom, or when. | Say "approved", not "resolved". **Can a resolve step be added as workflow metadata only? No.** A `WorkflowMaster` row `approved → resolved` is ignored: `services/workflowEngine.js` treats "approved" as a terminal state and refuses any move out of it (checked 12 Nov). It needs that one code change, and "approved" is also the only status treated as public and as the trigger for rules. |
| 6 | **The general coordinator has no work a citizen can create.** They handle records with no ward, and the form now requires a ward (bug 3 fix), so only a record with no area reaches them: for example one created by a rule from a source that has no area. | Leave the general coordinator out of the demo. The approval itself works on such a record. |
| 7 | **Two entries on the Reports page are wrong.** "Unreconciled Transactions" shows 18 meaningless rows where 8 are expected: the report engine ignores its filter and the page can only draw grouped counts. "Governance Exception Config" is a configuration row listed as a report. | Do not open these two reports. The other six are correct and export correctly. |
| 9 | **A rejected record is a dead end.** The citizen cannot correct and resubmit it, and the reason is shown only in the activity log tab. | If a rejection is shown in the demo, open the activity log to show the reason; file a new request to continue. |

Also still true:

- Free-text fields can contain personal details a citizen typed in; only fields recognised as contact, identity or attachment fields are withheld from public output.
- Staff of any ward can open any record if they know its id (lists are scoped; direct links are not).
- Deployed modules cannot be edited or removed from the app.
- The ward activity widget has no 3D columns.
- GitHub Actions has not been seen running on the fork.

## Working agreement

Added 11 Nov 2026 so that future sessions inherit it. The repository was checked against the assessed commit `21534dc`: the code is identical, and the Tier 1 file and line references in `docs/ASSESSMENT.md` hold.

### Context

- The project is NOT deployed. It is demoed locally on one laptop.
- Deadline: Saturday 14 November 2026.
- Stack (keep all of it): Express 5, Prisma 6, Postgres, JWT in an httpOnly cookie, Gemini via `@google/generative-ai`, Jest + Supertest; frontend is vanilla JS + Vite 5 with Leaflet, Chart.js and i18next.
- The assessment session ran nothing: no dependencies were installed and there was no database. Install, set up a database, and run the full test suite to get a baseline before the first code change.
- If the environment cannot run Postgres or reach npm, say so and stop. Do not mock the database to get green. Never run reset or destructive scripts against the Supabase database.
- Secrets (`DATABASE_URL`, Gemini key) come from environment variables. Never ask for them in chat and never commit them.

### Non-negotiables

- The metadata-driven thesis stays: new capabilities must not need new tables, pages or controllers unless justified in writing first.
- Existing tests keep passing. Run the tests locally before every commit. Never skip, disable or weaken a test to get green.
- Runs locally.
- No rewrite and no change of framework or language.
- AI output is fail-closed, labeled AI vs deterministic, and humans confirm consequential actions.
- No secrets in the repo.
- Small reversible slices: one slice per commit, pushed after each. Update the status table in this file when a slice is done.
- Do not open a pull request unless asked.

### Do not do

- H1 (uploads to cloud storage), G1 (persisting agent sessions), B8 (response compression): dropped.
- B5, B6 and F1 are Could only; do not start them before Tier 2 is finished.
- No Redis, job queue, websockets, email delivery, server-side PDF/Excel, deck.gl, React or TypeScript.
- Nothing justified only by hosting, cold starts or memory limits.

### Decisions

1. **B2 schema:** add two nullable columns to `Entity` (`source_entity_id`, `source_rule_id`, unique together). No new table. APPROVED.
2. **Anonymous access:** every write requires login; anonymous visitors can read only public approved items, without emails. Tests that relied on anonymous writes are updated to log in first. APPROVED.
3. **Demo database:** local Postgres is the primary for the demo; Supabase is the backup; both use the same migrations and seed. APPROVED.
4. **Translate:** `POST /translate` stays anonymous, because the language selector runs on the home, login and signup pages. APPROVED 11 Nov.
5. **Anonymous counters:** the Buzz and Meme view and click counters stay anonymous; they are the one exception to decision 2. APPROVED 11 Nov.
6. **Anonymous detail read:** `GET /entities/:id` returns 404 to anonymous visitors unless the record is approved. APPROVED 11 Nov.
7. **Deterministic report fallback:** with no AI key the director report lists only the record's own fields; the fixed "root cause", "risk" and "recommendation" text is removed. APPROVED 11 Nov.
