# Hackathon: <Event name>

<!-- hack-setup input. Never put credential values here; only secret NAMES.
     See examples/HACKATHON.md in the team-repo-setup npm package for a complete example. -->

## Channels

| Channel | Where | Use |
|---|---|---|
| Team chat | <where your team talks> | Quick human coordination |
| Message board | Pinned GitHub issue (created by hack-setup) | Agent claims, questions, handoffs |

## Sponsor tracks

<!-- Criteria are separated by semicolons. Integrations are keys from the section below. -->

| Track | Sponsor | Criteria | Integrations |
|---|---|---|---|
| <Track name> | <Sponsor> | <criterion one>; <criterion two> | <key> |

## Integrations

<!-- One "### <key>" per sponsor product or credential. Each becomes a Phase 0 issue for its owner.
     Secrets: NAME -> destination(s). Verify: a command that exits 0 when access works; it may use
     the secret as an environment variable. -->

### <key>
- Name: <Product name>
- Sponsor: <Sponsor>
- Owner: <github-login>
- Track: <Track name>
- Access:
  - <How to get an account or credits>
- Secrets:
  - <PRODUCT_API_KEY> -> GitHub Actions secret, api/.env.local
- Setup:
  - Run `tools/task secret <PRODUCT_API_KEY>` and paste the key at the hidden prompt
- Verify: `curl -fsS -o /dev/null -H "Authorization: Bearer $<PRODUCT_API_KEY>" https://api.example.com/v1/ping`
- Mock: <optional: what the code does without the key>

## Deadlines

| Milestone | When |
|---|---|
| Phase 1 | <ISO date, e.g. 2026-01-10T18:00:00Z> |
| Submission | <ISO date> |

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
