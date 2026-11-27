# Project: Pantry Pal

<!-- Example input for hack-setup. Team Lantern is fictional. -->

## Brief

Pantry Pal helps neighborhood food banks rescue surplus groceries. Stores post
surplus, volunteers see pickups on a map, and an assistant suggests routes and
drafts pickup messages. Donations are processed in-app.

## Team

| Name | Login | Role | Owns |
|---|---|---|---|
| Ada Reyes | lantern-ada | Lead, backend | contracts/, api/ |
| Ben Okafor | lantern-ben | Frontend | web/ |
| Cleo Marsh | lantern-cleo | ML and assistant | ml/ |
| Dara Lin | lantern-dara | Infra and payments glue | infra/, scripts/ |

## Shared contracts and hot files

| Path | Kind | Owner | Notes |
|---|---|---|---|
| contracts/api.ts | contract | lantern-ada | Request and response types shared by api/ and web/ |
| contracts/events.ts | contract | lantern-ada | Pickup event schema |
| package.json | hot | lantern-dara | Root workspace manifest |

## Phases

| Phase | Name | Goal |
|---|---|---|
| 1 | Core loop | A store can post surplus and a volunteer can claim a pickup |
| 2 | Sponsor features | Map view, assistant, and donations work end to end |

## Test commands

| Area | Paths | Command |
|---|---|---|
| contracts | contracts/ | `npm test --workspace contracts` |
| api | api/ | `npm test --workspace api` |
| web | web/ | `npm test --workspace web` |
| ml | ml/ | `cd ml && python -m pytest -q` |
| infra | infra/, scripts/ | `bash -n scripts/*.sh` |

## Requirements

### REQ-1: Stores can post surplus
- Area: api
- Phase: 1
- Files: api/surplus/, contracts/api.ts
- Acceptance: `npm test --workspace api -- surplus` passes and POST /surplus returns 201
- Tasks:
  - Surplus types in the shared contract | area: contracts | files: contracts/api.ts
  - POST and GET /surplus routes | files: api/surplus/

### REQ-2: Volunteers claim pickups
- Area: web
- Phase: 1
- Files: web/pickups/
- Depends on: REQ-1
- Acceptance: Playwright spec `pickups.spec.ts` passes

### REQ-3: Map of nearby pickups
- Area: web
- Phase: 2
- Files: web/map/
- Integrations: maps
- Acceptance: The map shows pins for open pickups within 5 km, using live tiles

### REQ-4: Route and message assistant
- Area: ml
- Phase: 2
- Files: ml/assistant/, api/assistant/
- Integrations: llm
- Depends on: REQ-1
- Acceptance: `pytest ml/assistant` passes; a sample request returns a route and a draft message

### REQ-5: In-app donations
- Area: api
- Phase: 2
- Integrations: pay
- Acceptance: A test-mode donation succeeds and the webhook marks it paid
- Tasks:
  - Donation checkout route | files: api/donations/, contracts/api.ts
  - Payment webhook handler | area: infra | files: infra/webhooks/

## Architecture

- `web/` is a Next.js app that calls `api/` over REST using types from `contracts/`.
- `api/` is a Node service that stores surplus and pickups in SQLite.
- `ml/assistant/` is a Python service the API calls for routes and message drafts.
- External services: Northwind Maps (tiles and geocoding), Quillstack AI (LLM),
  Ledgerly Pay (donations and webhooks).
