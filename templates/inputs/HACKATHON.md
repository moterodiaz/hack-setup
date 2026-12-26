# Hackathon: <Event name>

<!-- Keep secret names only. Integration fields: Name, Owner, Access, Secrets, Setup, Verify, Mock, Docs. -->

## Sponsor tracks

<!-- Criteria use semicolons. -->

| Track | Sponsor | Criteria | Integrations |
|---|---|---|---|
| <Track name> | <Sponsor> | <criterion one>; <criterion two> | <key> |

## Integrations

<!-- One integration per ### heading. Secrets may use NAME -> destinations; defaults are GitHub Actions secret and .env.local.
     Verify may start with manual. -->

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

<!-- Defaults: Reviewer claude, Fixer claude, Claude model sonnet. Optional: Fix secret, Fix command,
     Merge method, Max fix attempts, Stale claim hours, Sweep cron, Summary cron. -->

## Responder

<!-- Agent command defaults to: claude -p --restricted --tools "Read,Glob,Grep" --strict-mcp-config -->
- Poll minutes: 4
