# Project: <Project name>

<!-- Replace everything in <...>, then run: npx team-repo-setup plan
     It changes nothing and names the mistakes it finds. -->

## Brief

<Two or three sentences: who it is for, what it does, what the demo shows.>

## Team

<!-- Owns paths; write folders with a trailing /. Use real GitHub logins. -->

| Name | Login | Role | Owns |
|---|---|---|---|
| <Name> | <github-login> | <Lead, backend> | contracts/, api/, web/ |

## Shared contracts and hot files

<!-- Kind is "contract" (shared types or schemas; a task that names one runs before the others
     in its phase that share a file with it) or "hot" (a file many tasks touch, such as a root manifest).
     Both need an exclusive claim. -->

| Path | Kind | Owner | Notes |
|---|---|---|---|
| contracts/api.ts | contract | <github-login> | Types shared by api/ and web/ |

## Phases

| Phase | Name | Goal |
|---|---|---|
| 1 | Core loop | <The smallest end-to-end demo> |
| 2 | Polish | <What makes the demo convincing> |

## Test commands

<!-- One row per area. Command true means tests are intentionally not needed. -->

| Area | Paths | Command |
|---|---|---|
| contracts | contracts/ | `npm test --workspace contracts` |
| api | api/ | `npm test --workspace api` |
| web | web/ | `npm test --workspace web` |

## Requirements

<!-- Requirement fields: Area, Phase, Goal, Files, Acceptance, Depends on, Integrations, Tasks.
     For Tasks, separate fields with " | ": area, files, depends, integrations, acceptance.
     Every task names its own files, because tasks that share a file or folder run one after the other. -->

### REQ-1: <First requirement>
- Area: api
- Phase: 1
- Goal: <Why this matters, in one or two sentences. Start an assumption with Guess:>
- Acceptance: `npm test --workspace api -- feature` passes
- Depends on: none
- Integrations: none
- Tasks:
  - <Short title> | files: api/store.js | acceptance: `npm test --workspace api -- store` passes
  - <Short title> | area: web | files: web/list.js | depends: REQ-1:1 | acceptance: <what a person sees>

## Architecture

<Bullets describing components, how they talk, and external services. The final architecture-diagram task checks these against the merged code.>
