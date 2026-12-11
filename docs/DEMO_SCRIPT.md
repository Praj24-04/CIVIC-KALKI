# CIVIC-KALKI — Demo script

Last checked 11 Nov 2026 on a local Postgres with no Gemini key. Every section below was walked through in a browser (headless Chromium), including deploying a module with a rule in the No-Code Builder. Not checked: anything that needs a real Gemini key, the map, translation, and the 3D view's frame rate on the demo laptop; rehearse those once on the laptop.

## What changed in the interface (12 Nov)

The interface was redesigned: new colours and type, a 3D model of the installation on the public homepage, and a different home page for each role. Menu names are shorter (**My desk**, **Approvals**, **Platform**, **All records**, **Modules**, **Module builder**, **Reports**, **Users and roles**; for citizens **Near me**, **My requests**, **Help**). The steps below use the new names. The staff home pages have a **Review next** / **Decide next** button that opens the record that has waited longest.

## Demo constraints

From the readiness review. Follow these and nothing in the script hits a known gap.

1. **Test AI with the real key first:** `npm run ai:check` on the demo laptop. If it says NOT READY, either fix what it names (usually `GEMINI_MODEL`) or remove the key and use the AI-down path.
2. **Always choose a ward** when filing (India → Maharashtra → Pune → Kothrud). The form now refuses a partial location, with a message.
3. **Approval is not the end for a grievance.** After approval the Kothrud coordinator can **Start Work**, then **Mark as Fixed** (a note and a photo of the finished work are required; have a photo ready on the demo laptop); the citizen sees the note and photo in **The team says this is fixed** and answers **Yes, It Is Fixed** or **Not Fixed: Reopen**. Initiatives still end at approval.
4. **Do not open** the reports "Unreconciled Transactions" or "Governance Exception Config".
5. **Leave the general coordinator out.** Nothing a citizen files reaches that role.
6. **A rejected request cannot be resubmitted.** Show the reason in the activity log if you demo a rejection.
7. **Rehearse on a database you will reset.** A module deployed in rehearsal stays until the database is rebuilt; `npm run demo:reset` keeps modules.
8. If the venue network is poor, remove the Gemini key and use the AI-down path; with a key but no network the director's report now also falls back to the labeled deterministic summary.

Changed since the review, and safe to show: the record a rule creates is now "submitted" in its own workflow and appears in the Kothrud coordinator's queue, so it can be processed like any other; the director's and admin's bells show only real records.

## Before the demo

1. `npm run demo:reset` — the record ids below assume a fresh reset.
2. `npm run dev`, then open <http://localhost:5173>.
3. Decide whether AI is on: with `GEMINI_API_KEY` set in `backend/.env` and a working network, follow the main path. Otherwise follow the **AI-down path** at the end.

All accounts use the password `Password123`.

| Role | Email |
|---|---|
| Citizen | `citizen@example.com` |
| Area coordinator (Kothrud) | `coordinator_area@example.com` |
| Director | `director@example.com` |
| Admin | `admin@example.com` |

Seeded records after a reset:

| Id | Record | Area | Status |
|---|---|---|---|
| 20 | Safe Streets Pune (initiative) | Kothrud | submitted |
| 21 | Kothrud Park Greenery Restoration (initiative) | Kothrud | submitted |
| 22 | Damaged Streetlights on Kothrud Boulevard (problem) | Kothrud | submitted |
| 23 | Kothrud Lake Clean-up Drive (initiative) | Kothrud | coordinator approved |
| 24 | Aundh Community Park Upgrade (initiative) | Aundh | coordinator approved |
| 25–27 | Shivajinagar records | Shivajinagar | approved / submitted |

Ids 1–19 are the "Seeded Movement" draft and the 18 simulated donation transactions used by Governance Intelligence.

## 1. Citizen: assistant and metadata form

1. Sign in as the citizen. The dashboard lists their own records.
2. The assistant is the first card on the citizen home page (also **Assistant** in the menu). Type "There's a pothole outside my building". It asks only what is missing (kind of problem, how serious, which area; tap a suggestion or type), reads it back, and files it when you say yes, giving a reference such as PR-00028 and who looks at it next. This works with no AI key; with a key it asks fewer questions. Say "actually it is critical" at any point to change an answer.
3. **Initiatives → Start a Civic Initiative** (`/entities/new`) is the manual form. Choose a capability: the fields come from that module's form metadata. Set the area to **Kothrud** so the demo coordinator can act on it, then submit.

## 2. Two-level approval, rule, audit

1. Sign in as the area coordinator. The home page ("My desk") says how many records are waiting and lists them, oldest first; **Review next** opens the first one.
2. Open **Safe Streets Pune** (#20) and approve it. Status becomes "Coord Approved".
3. Optional: open **Garbage Accumulation near JM Road Market** (Shivajinagar). The approval is refused because the coordinator is assigned to Kothrud.
4. Sign in as the director. Open #20 and use **Executive Approval (Director)**.
5. The Movement → Grievance rule fires: a new record "Safe Streets Pune - Grievance" appears, linked from #20. It starts as "submitted" in the grievance workflow and is in the Kothrud coordinator's queue.
6. On #20, **Activity & Accountability Log** shows each step with actor and time.
7. The bell in the header: the coordinator and director see records waiting for their review; after the approvals, the citizen sees each status change and the linked record the rule created. Clicking an entry opens the record.

## 3. Module Builder

1. Sign in as the admin. The home page ("Platform") lists the modules, rules and people; **Modules** in the menu shows the same modules as cards.
2. **Build a module** (or **Module builder** in the menu): define a new module (name, sections, fields, workflow, optional rule) and deploy it.
3. **Modules**: the "How modules are linked" diagram now shows the new module, and an arrow for its rule, with the same rule in the table underneath. No code changed.
4. Sign in as the citizen: the new module is offered in the manual form's capability list.

## 4. AI layer

1. As the Kothrud coordinator, open #22. The **Case panel** shows the checklist (from the form's metadata), one raised flag with its source field (Severity = Severe), similar cases and one suggested action. All of that is rule-based. With AI on, a 2-3 line brief written only from the record appears at the top, labeled AI-generated; with AI off the panel says so and the rest is unchanged.
2. Click the suggested action: it opens the normal confirmation. Nothing changes until it is confirmed, and accept / edit / dismiss is logged.
3. Open #27 (Shivajinagar) as the same coordinator: the panel refuses, because the case is outside their area.
4. "Deeper analysis" is collapsed under the panel. It is general AI commentary, not checked against the record; leave it closed unless asked.
5. **Governance Intelligence** shows deterministic findings on the simulated donation data, with the analysis mode labeled at the top.

## 5. Dashboards, reports, Civic Buzz

1. Each role lands on its own dashboard after sign-in.
2. **Reports** runs a report defined in metadata; a record page also offers its module's reports.
3. In the report results, **Download PDF** and **Download Excel** save the rows shown on screen.
4. **Civic Buzz** (citizen): two seeded posts linked to approved records, with upvote and share. Creating a new post needs the AI safety check, so it needs a key.

## 6. Rule graph and ward activity

1. As the admin, **Modules** → "How modules are linked": boxes are modules, arrows are rules (solid = created and approved automatically, dashed = waits for review). Click a box to open that module's records. The table below lists the same rules.
2. **View in 3D** switches the diagram to a 3D view (drag to rotate, scroll to zoom); **View in 2D** switches back. The button is absent on narrow screens, without WebGL, or with reduced motion on; rehearse it on the demo laptop.
3. As the director, the dashboard shows **Civic activity across wards**: one bar per ward (dark part = waiting for approval), with the same figures in a sortable table. Switch the report between grievances and initiatives; select a ward to open its records.

## AI-down path

Use this when there is no Gemini key or the venue network is unreliable. To force it, leave `GEMINI_API_KEY` empty in `backend/.env` and restart `npm run dev`.

| Feature | What happens today | What to do in the demo |
|---|---|---|
| Assistant | Works. It understands by rules instead of AI, so it asks a little more (for example the kind of problem), and offers a choice when a request could mean two things. | Use it as in step 1.2. |
| Director report | With no key, the card is relabelled **Deterministic summary — not AI output** with a "Not AI" badge and a notice, and lists only the record's own fields, with no analysis. With a key but no network, the request fails within 15 s with an error message. | Show the label. |
| Governance Intelligence | Runs and is labeled **DETERMINISTIC ENGINE ONLY**. | Show as is. |
| Civic Buzz / Meme safety and captions | Posting is refused with "Content safety check is temporarily unavailable" (fail-closed). | Show existing posts only. |
| Translation, map tiles | Need a network. | Stay in English; show the map only if tiles load. |

Everything in sections 2, 3 and 5 works with no network at all when the database is local.
