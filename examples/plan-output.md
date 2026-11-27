# hack-setup plan: Pantry Pal

Hackathon: Civic Build Weekend. Team: 4. Requirements: 5. Preview only; nothing was changed.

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
- Phase 1: Core loop (due 2026-03-14T18:00:00Z)
- Phase 2: Sponsor features (due 2026-03-15T09:00:00Z)
- Phase 3: Final docs and submission (due 2026-03-15T15:00:00Z)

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
| task:REQ-1:1 | REQ-1: Surplus types in the shared contract | contracts | 1 | `contracts/api.ts` | - | - | @lantern-ada |
| task:REQ-1:2 | REQ-1: POST and GET /surplus routes | api | 1 | `api/surplus/` | - | - | @lantern-ada |
| task:REQ-2 | REQ-2: Volunteers claim pickups | web | 1 | `web/pickups/` | task:REQ-1:1, task:REQ-1:2 | - | @lantern-ben |
| task:REQ-3 | REQ-3: Map of nearby pickups | web | 2 | `web/map/` | - | maps | @lantern-ben |
| task:REQ-4 | REQ-4: Route and message assistant | ml | 2 | `ml/assistant/`, `api/assistant/` | task:REQ-1:1, task:REQ-1:2 | llm | @lantern-cleo |
| task:REQ-5:1 | REQ-5: Donation checkout route | api | 2 | `api/donations/`, `contracts/api.ts` | task:REQ-1:1 (shared files) | pay | @lantern-ada |
| task:REQ-5:2 | REQ-5: Payment webhook handler | infra | 2 | `infra/webhooks/` | - | pay | @lantern-dara |

## Final phase (phase 3, depends on all feature tasks)
- final:architecture: Final: README architecture diagram
- final:sponsors: Final: Sponsor integration section

## Automation
- Reviewer: greptile (greptile-apps[bot]). Fixer: claude. Merge: squash, one at a time, head SHA pinned.
- Required check: `ci`. Max fix attempts per PR: 5. Stale claims released after 3 h.
- Sweeper: `*/15 * * * *`. Progress summary: `0 */3 * * *`.
- Responder: `claude -p` every 4 min.

## Files written into the target repo
- `.github/ISSUE_TEMPLATE/message-board.md`
- `.github/ISSUE_TEMPLATE/prereq.md`
- `.github/ISSUE_TEMPLATE/task.md`
- `.github/hack/changed-areas.sh`
- `.github/hack/merge-gate.sh`
- `.github/hack/post-merge.sh`
- `.github/hack/pr-lib.sh`
- `.github/hack/preflight.sh`
- `.github/hack/push-guard.sh`
- `.github/hack/route.sh`
- `.github/hack/sweep.sh`
- `.github/workflows/hack-ci.yml`
- `.github/workflows/hack-pipeline.yml`
- `.github/workflows/hack-sweeper.yml`
- `.github/workflows/hack-verify.yml`
- `.hack/adapters/README.md`
- `.hack/status.template.md`
- `devlog/README.md`
- `devlog/_template.md`
- `tools/board`
- `tools/lib/hack-common.sh`
- `tools/respond`
- `tools/task`
- `tools/wt`
- `.hack/config`
- `.hack/team.tsv`
- `.hack/areas.tsv`
- `.hack/hot.tsv`
- `.hack/integrations.tsv`
- `AGENTS.md`
- `.gitignore`

## Repository settings applied
- Allow auto-merge, allow "Update branch", delete branches on merge.
- Protect `main`: require `ci` on up-to-date branches, require resolved conversations, no force pushes, no deletions, admins included.
