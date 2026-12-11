# Role matrix

Who may do what, for the rules that are enforced per role. Every rule here is enforced on the backend; the UI only hides what the backend would refuse.

Roles: `citizen`, `coordinator_area`, `coordinator_general`, `director`, `admin`.

## Civic Reports card on the record page

| Action | Citizen | Area coordinator | General coordinator | Director | Admin |
|---|---|---|---|---|---|
| See the "Civic Reports" card and its Execute buttons on a record | No | No | No | Yes | Yes |

The card is rendered by `frontend/src/pages/entityDetail.js` only for director and admin.

## Case panel on the record page

| Action | Citizen | Area coordinator | General coordinator | Director | Admin |
|---|---|---|---|---|---|
| `GET /entities/:id/case-panel`, `POST .../case-panel/brief`, `POST .../case-panel/suggestion`, `POST /entities/:id/ai-analysis` | 403 | Own area only (403 otherwise) | Records with no area only (403 otherwise) | Yes | Yes |

The suggested action is always one transition the caller is permitted to take; taking it is `POST /entities/:id/transition`, with its own checks. Backend: `assertCasePanelScope` in `backend/services/casePanel.js`. Tests: `backend/tests/casePanel.test.js`.

## Governance Intelligence

| Action | Citizen | Area coordinator | General coordinator | Director | Admin |
|---|---|---|---|---|---|
| Nav item "Governance Intelligence" | No | No | No | Yes | Yes |
| Open `/governance` | Sent to dashboard | Sent to dashboard | Sent to dashboard | Yes | Yes |
| `GET /governance/config` | 403 | 403 | 403 | 200 | 200 |
| `POST /governance/analyze` | 403 | 403 | 403 | 200 | 200 |

Signed-out requests get 401. Backend: `checkRole(['director','admin'])` in `backend/routes/governance.js`. Frontend: `requireRole(['director','admin'])` in `pages/governanceIntelligence.js`; the nav item exists only in the director and admin menus in `components/layout.js`.

## Civic Buzz

| Action | Citizen | Area coordinator | General coordinator | Director | Admin |
|---|---|---|---|---|---|
| Read the feed and posts | Yes | Yes | Yes | Yes | Yes |
| Create a post (`POST /buzz`, `/buzz/upload-image`, `/buzz/captions`) | Yes | 403 | 403 | 403 | 403 |
| Upvote (`POST /buzz/:id/vote`) | Yes | 403 | 403 | 403 | 403 |
| Follow (`POST /buzz/:id/follow`) | Yes | 403 | 403 | 403 | 403 |
| Report a post (`POST /buzz/:id/report`) | Yes | Yes | Yes | Yes | Yes |
| Impact view (`GET /buzz/:id/stats`) | Own posts | Yes | Yes | Yes | Yes |
| Review list (`GET /buzz?review=1`) | 403 | 403 | 403 | 403 | Yes |
| Take down / restore a post (`POST /buzz/:id/moderate`) | 403 | 403 | 403 | 403 | Yes |
| Read a taken-down post (`GET /buzz/:id`) | Own posts | 404 | 404 | 404 | Yes |
| Moderate a Meme Studio campaign (list, publish, reject, hold: `/meme/campaigns`) | 403 | 403 | 403 | 403 | Yes |

- Backend: `checkRole(['citizen'])` on the create, vote and follow routes in `backend/routes/buzz.js`.
- Frontend: Create, Upvote and Follow controls are hidden for every signed-in non-citizen (`canBuzzParticipate()` in `frontend/src/auth.js`). Signed-out visitors still see them and are asked to sign in.
- Posts go public directly (they pass the safety check when made). Only the admin reviews them afterwards: the Review tab on the Civic Buzz page lists reported and taken-down posts; the admin takes a post down (a note is required) or restores it (its reports are cleared as reviewed). Anyone signed in may Report a post; three different reports still hide it automatically, and the admin sees it under Review.
- Residents' "Create Civic Meme" on a public record opens the Civic Buzz creator linked to that record. Staff see no meme or post creation controls.

Tests: `backend/tests/buzz.test.js` ("Role gating", "Admin-only review"), `backend/tests/governanceIntelligence.test.js` ("Security & Access Control").
