# Hackathon: Civic Build Weekend

<!-- Example input for hack-setup. Every sponsor and team here is fictional.
     Never put credential values in this file, only their names. -->

## Channels

| Channel | Where | Use |
|---|---|---|
| Team chat | #team-lantern on the event chat server | Quick human coordination |
| Message board | Pinned GitHub issue (created by hack-setup) | Agent claims, questions, handoffs |
| Mentors | #mentors on the event chat server | Sponsor and mentor help |

## Sponsor tracks

| Track | Sponsor | Criteria | Integrations |
|---|---|---|---|
| Best use of location data | Northwind Maps | Meaningful use of maps; accuracy; polish | maps |
| Most useful AI assistant | Quillstack AI | Real user value; responsible use; demo quality | llm |
| Fintech for good | Ledgerly Pay | Working payment flow; social impact; security | pay |

## Integrations

### maps
- Name: Northwind Maps API
- Sponsor: Northwind Maps
- Owner: lantern-ben
- Track: Best use of location data
- Access:
  - Sign up at the sponsor booth link and create a project
  - Enable the Tiles and Geocoding APIs
- Secrets:
  - NORTHWIND_MAPS_KEY -> GitHub Actions secret, web/.env.local
- Setup:
  - Run `tools/task secret NORTHWIND_MAPS_KEY` and paste the key at the hidden prompt
  - Run `tools/task secret NORTHWIND_MAPS_KEY --local web/.env.local`
- Verify: `curl -fsS -o /dev/null -H "Authorization: Bearer $NORTHWIND_MAPS_KEY" https://api.northwind-maps.example/v1/ping`
- Mock: web/map/mock-tiles.ts serves static tiles when the key is missing

### llm
- Name: Quillstack AI API
- Sponsor: Quillstack AI
- Owner: lantern-cleo
- Track: Most useful AI assistant
- Access:
  - Redeem the event credit code in the Quillstack console
- Secrets:
  - QUILLSTACK_API_KEY -> GitHub Actions secret, ml/.env.local
- Verify: `curl -fsS -o /dev/null -H "Authorization: Bearer $QUILLSTACK_API_KEY" https://api.quillstack.example/v1/models`

### pay
- Name: Ledgerly Pay (test mode)
- Sponsor: Ledgerly Pay
- Owner: lantern-ada
- Track: Fintech for good
- Access:
  - Create a test-mode account; no business verification needed
- Secrets:
  - LEDGERLY_SECRET_KEY -> GitHub Actions secret, api/.env.local
  - LEDGERLY_WEBHOOK_SECRET -> GitHub Actions secret, api/.env.local
- Verify: `curl -fsS -o /dev/null -u "$LEDGERLY_SECRET_KEY:" https://api.ledgerly.example/v1/balance`

## Deadlines

| Milestone | When |
|---|---|
| Phase 1 | 2026-03-14T18:00:00Z |
| Phase 2 | 2026-03-15T09:00:00Z |
| Submission | 2026-03-15T15:00:00Z |

## Automation

- Reviewer: greptile
- Fixer: claude
- Merge method: squash
- Max fix attempts: 5
- Stale claim hours: 3
- Sweep cron: */15 * * * *
- Summary cron: 0 */3 * * *

## Responder

- Agent command: claude -p
- Poll minutes: 4
