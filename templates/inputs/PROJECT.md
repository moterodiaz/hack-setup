# Project: <Project name>

<!-- hack-setup input. Fill each section; keep the headings. Tables and "- Key: value" bullets are parsed.
     See examples/PROJECT.md in the team-repo-setup npm package for a complete example. -->

## Brief

<Two or three sentences: who it is for, what it does, what the demo shows.>

## Team

<!-- Login is the GitHub login. Owns lists paths (end directories with /). Area owners are
     derived from these paths. -->

| Name | Login | Role | Owns |
|---|---|---|---|
| <Name> | <github-login> | <Lead, backend> | contracts/, api/ |

## Shared contracts and hot files

<!-- Kind is "contract" (shared types or schemas; changes land first in their own PR) or "hot"
     (a file many tasks touch, such as a root manifest). Both need an exclusive claim. -->

| Path | Kind | Owner | Notes |
|---|---|---|---|
| contracts/api.ts | contract | <github-login> | Types shared by api/ and web/ |

## Phases

| Phase | Name | Goal |
|---|---|---|
| 1 | Core loop | <The smallest end-to-end demo> |
| 2 | Sponsor features | <Sponsor integrations working end to end> |

## Test commands

<!-- One row per area. CI runs an area's command only when files under its paths change. -->

| Area | Paths | Command |
|---|---|---|
| contracts | contracts/ | `npm test --workspace contracts` |
| api | api/ | `npm test --workspace api` |

## Requirements

<!-- One "### REQ-<id>: Title" per requirement. Optional "Tasks:" splits it into several PRs:
     "Title | area: x | files: a/, b.ts | depends: REQ-1 | integrations: key | acceptance: ..." -->

### REQ-1: <First requirement>
- Area: api
- Phase: 1
- Files: api/feature/
- Acceptance: `npm test --workspace api -- feature` passes
- Depends on: none
- Integrations: none

## Architecture

<Bullets describing components, how they talk, and external services. The final
architecture-diagram task checks these against the merged code.>
