# hack-setup plan: Pantry Pal

Hackathon: Civic Build Weekend.
Team: 4. Requirements: 11. Preview only; nothing was changed.

## First hour
| Person | Can start now | Prerequisites they own |
|---|---|---|
| Ada Reyes (@lantern-ada) | task:REQ-1:1, task:REQ-1:2 | pay |
| Ben Okafor (@lantern-ben) | task:REQ-6, task:REQ-7 | maps |
| Cleo Marsh (@lantern-cleo) | task:REQ-8, task:REQ-9 | llm |
| Dara Lin (@lantern-dara) | task:REQ-10, task:REQ-11 | - |

## Guesses to confirm
- Guess: nearby map pins help volunteers choose a useful pickup.
- Guess: a suggested route and draft message reduce coordination time.
- Guess: volunteers need to revisit recent route suggestions.

## Team and areas
| Area | Paths | Owner | Test command |
|---|---|---|---|
| contracts | `contracts/` | @lantern-ada | `npm test --workspace contracts` |
| api | `api/` | @lantern-ada | `npm test --workspace api` |
| web | `web/` | @lantern-ben | `npm test --workspace web` |
| ml | `ml/` | @lantern-cleo | `cd ml && python -m pytest -q` |
| infra | `infra/`, `scripts/` | @lantern-dara | `bash -n scripts/*.sh` |
| docs | `README.md`, `docs/` | unowned | - |

## Hot files (exclusive claim)
| Path | Kind | Owner |
|---|---|---|
| `contracts/api.ts` | contract | @lantern-ada |
| `contracts/events.ts` | contract | @lantern-ada |
| `package.json` | hot | @lantern-dara |

## Milestones
- Phase 0: Prerequisites
- Phase 1: Core loop (due 2027-03-14T18:00:00-04:00)
- Phase 2: Sponsor features (due 2027-03-15T09:00:00-04:00)
- Phase 3: Final docs and submission (due 2027-03-15T15:00:00-04:00)

## Labels
`task`, `prereq`, `blocked`, `in-progress`, `pause`, `verified`, `needs-human`, `board`, `final`, `area:contracts`, `area:api`, `area:web`, `area:ml`, `area:infra`, `area:docs`, `phase:0`, `phase:1`, `phase:2`, `phase:3`

## Message board
- One pinned issue "Message Board", created or reused.

## Phase 0: prerequisites
| Issue | Owner | Secrets (names) | Verify | Unblocks |
|---|---|---|---|---|
| Prereq: Northwind Maps API access and secrets (Best use of location data) | @lantern-ben | `NORTHWIND_MAPS_KEY` | yes | task:REQ-3 |
| Prereq: Quillstack AI API access and secrets (Most useful AI assistant) | @lantern-cleo | `QUILLSTACK_API_KEY` | yes | task:REQ-4 |
| Prereq: Ledgerly Pay (test mode) access and secrets (Fintech for good) | @lantern-ada | `LEDGERLY_SECRET_KEY`, `LEDGERLY_WEBHOOK_SECRET` | yes | task:REQ-5:1, task:REQ-5:2 |

## Feature tasks
| Key | Title | Area | Phase | Files | Depends on | Integrations | Suggested owner |
|---|---|---|---|---|---|---|---|
| task:REQ-1:1 | REQ-1: Surplus types in the shared contract | contracts | 1 | `contracts/api.ts`, `contracts/events.ts` | - | - | @lantern-ada |
| task:REQ-1:2 | REQ-1: POST and GET /surplus routes | api | 1 | `api/surplus/` | - | - | @lantern-ada |
| task:REQ-2 | REQ-2: Volunteers claim pickups | web | 1 | `web/pickups/` | task:REQ-1:1, task:REQ-1:2 | - | @lantern-ben |
| task:REQ-3 | REQ-3: Map of nearby pickups | web | 2 | `web/map/` | - | maps | @lantern-ben |
| task:REQ-4 | REQ-4: Route and message assistant | ml | 2 | `ml/assistant/`, `api/assistant/` | task:REQ-1:1, task:REQ-1:2 | llm | @lantern-cleo |
| task:REQ-5:1 | REQ-5: Donation checkout route | api | 2 | `api/donations/`, `contracts/api.ts` | task:REQ-1:1 (shared files) | pay | @lantern-ada |
| task:REQ-5:2 | REQ-5: Payment webhook handler | infra | 2 | `infra/webhooks/` | - | pay | @lantern-dara |
| task:REQ-6 | REQ-6: Pickup search and filters | web | 1 | `web/search/` | - | - | @lantern-ben |
| task:REQ-7 | REQ-7: Saved pickup filters | web | 1 | `web/saved-filters/` | - | - | @lantern-ben |
| task:REQ-8 | REQ-8: Conversation history | ml | 1 | `ml/history/` | - | - | @lantern-cleo |
| task:REQ-9 | REQ-9: Explain route suggestions | ml | 1 | `ml/explanations/` | - | - | @lantern-cleo |
| task:REQ-10 | REQ-10: Service health checks | infra | 1 | `infra/health/` | - | - | @lantern-dara |
| task:REQ-11 | REQ-11: Deployment runbook | infra | 1 | `infra/runbook/` | - | - | @lantern-dara |

## Final phase (phase 3, depends on all feature tasks)
- final:architecture: Final: README architecture diagram
- final:sponsors: Final: Sponsor integration section

## Automation
- Reviewer: claude (github-actions[bot]). Fixer: claude. Claude model: sonnet. Merge: squash, one at a time, head SHA pinned.
- Required check: `ci`. Max fix attempts per PR: 3. Stale claims released after 3 h.
- Sweeper: `*/15 * * * *`. Progress summary: `0 */3 * * *`.
- Responder: `claude -p --restricted --tools "Read,Glob,Grep" --strict-mcp-config` every 4 min.

## Other commands that run on the computers of the team and in the workflows
```text
Verify maps: curl -fsS -o /dev/null -H "Authorization: Bearer $NORTHWIND_MAPS_KEY" https://api.northwind-maps.example/v1/ping
Verify llm: curl -fsS -o /dev/null -H "Authorization: Bearer $QUILLSTACK_API_KEY" https://api.quillstack.example/v1/models
Verify pay: curl -fsS -o /dev/null -u "$LEDGERLY_SECRET_KEY:" https://api.ledgerly.example/v1/balance
```

## Files written into the target repo
- `.github/ISSUE_TEMPLATE/task.md`
- `.github/hack/ci.sh`
- `.github/hack/claude.sh`
- `.github/hack/facts.graphql`
- `.github/hack/fix.md`
- `.github/hack/fix.sh`
- `.github/hack/post-merge.sh`
- `.github/hack/pr-lib.sh`
- `.github/hack/queue.sh`
- `.github/hack/review.md`
- `.github/hack/review.sh`
- `.github/hack/route.sh`
- `.github/hack/sweep.sh`
- `.github/hack/verdict.jq`
- `.github/workflows/hack-ci.yml`
- `.github/workflows/hack-pipeline.yml`
- `.github/workflows/hack-review.yml`
- `.github/workflows/hack-sweeper.yml`
- `.github/workflows/hack-verify.yml`
- `.hack/adapters/README.md`
- `.hack/status.template.md`
- `tools/board`
- `tools/lib/hack-common.sh`
- `tools/respond`
- `tools/task`
- `tools/test`
- `tools/wt`
- `.hack/config`
- `.hack/team.tsv`
- `.hack/areas.tsv`
- `.hack/hot.tsv`
- `.hack/integrations.tsv`
- `AGENTS.md`
- `.gitignore`
- `CLAUDE.md`

## Repository settings applied
- Branch protection: required check, conversation resolution, no force pushes, no deletions, admins included.
- Delete branches on merge.

