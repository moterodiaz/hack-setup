// Tests for reading PROJECT.md and HACKATHON.md: what the plan takes from them, the errors and warnings with their lines,
// the texts that show the plan, and the command `plan` with the starter files and the example.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPlan } from '../lib/model.js';
import { renderPlan, taskBody, prereqBody, boardBody, finalBody } from '../lib/render.js';
import { generateFiles } from '../lib/generate.js';
import { withHash } from '../lib/apply.js';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readFile = (name) => fs.readFileSync(path.join(pkg, name), 'utf8');

function runPlan(folder, ...options) {
  const files = ['--project', `${folder}/PROJECT.md`, '--hackathon', `${folder}/HACKATHON.md`];
  const args = ['bin/hack-setup.js', 'plan', ...files, ...options];
  return spawnSync(process.execPath, args, { cwd: pkg, encoding: 'utf8', timeout: 15000 });
}

// Two files without a mistake. Most tests change one place in them; the lines in the messages count from here.
const PROJECT = `# Project: Books

## Team

| Name | Login | Role | Owns |
|---|---|---|---|
| Alice Smith | alice | Backend | api/ |
| Bob Jones | bob | Frontend | web/ |

## Test commands

| Area | Paths | Command |
|---|---|---|
| api | api/ | npm test |
| web | web/ | npm test |

## Requirements

### REQ-1: List of books
- Area: api
- Goal: Readers find a book.
- Acceptance: the list has ten books
- Tasks:
  - Read the books | files: api/read.js
  - Count the books | files: api/count.js

### REQ-2: Page
- Area: web
- Phase: 1
- Goal: Readers see the list.
- Acceptance: the page shows ten books
- Depends on: none
- Integrations: none
- Tasks:
  - Show the list | files: web/list.js
  - Show a book | files: web/book.js
`;
const HACKATHON = `# Hackathon: Book Days

## Integrations

### maps
- Name: City Maps
- Owner: alice
- Secrets: MAPS_KEY
- Verify: curl https://maps.example/ping

## Deadlines

| Milestone | When |
|---|---|
| Phase 1 | 2027-01-10T18:00:00Z |
| Submission | 2027-01-11T18:00:00Z |

## Automation

- Reviewer: claude
- Fixer: claude
`;
const NOW = new Date('2027-01-01T00:00:00Z');
const LAST_LINE = '  - Show a book | files: web/book.js\n';
const FIELDS = 'Area, Phase, Goal, Description, Acceptance, Acceptance check, Files, Paths, Depends on, Depends, '
  + 'Integrations, Integration, Tasks';
const SECRET_FORM = 'write a secret as NAME -> GitHub Actions secret, web/.env.local (a name in capital letters, then GitHub or '
  + 'settings files). Never write its value here; type it later with tools/task secret NAME';
const KEY_FOUND = 'this looks like the value of a key. Take it out and write only the name of the secret; type the value later '
  + 'with tools/task secret NAME';
const taken = (key) => `cannot be named ${key}; choose another name `
  + '(GH_TOKEN, ONLY and names that start with GITHUB_ are taken at GitHub)';
const MERGE_OPEN = 'a merge is not finished here: keep what is right and take out the lines <<<<<<<, ======= and >>>>>>>';
const RANDOM = 'a1B2'.repeat(10);
const HEX = '9f86d081884c7d659a2feaa0c55ad015';

// The plan after one change: `from` has to stand in one of the two files, `to` takes its place.
function planWith(from, to) {
  assert.ok(PROJECT.includes(from) !== HACKATHON.includes(from), `not in exactly one of the files: ${from}`);
  return buildPlan(PROJECT.replace(from, () => to), HACKATHON.replace(from, () => to), { now: NOW });
}

test('the two files without a mistake give no error, no warning and four tasks', () => {
  const plan = buildPlan(PROJECT, HACKATHON, { now: NOW });
  assert.deepEqual([plan.errors, plan.warnings], [[], []]);
  assert.deepEqual(plan.tasks.map((task) => task.key), ['task:REQ-1:1', 'task:REQ-1:2', 'task:REQ-2:1', 'task:REQ-2:2']);
});

// A mistake, the change that makes it, and everything that the plan reports: first its errors, then its warnings.
for (const [name, from, to, ...messages] of [
  ['a field with an unknown name', '- Integrations: none', '- Notes: later',
    `PROJECT.md:33: unknown field "Notes" (known: ${FIELDS})`],
  ['a mistake below a comment of two lines', '- Integrations: none', '<!-- not\nyet -->\n- Notes: later',
    `PROJECT.md:35: unknown field "Notes" (known: ${FIELDS})`],
  ['a field under another name', '- Integrations: none', '- Description: a page',
    'PROJECT.md:33: field "Description" appears twice (before as "Goal" in line 30)'],
  ['a column under another name', '| Name | Login | Role |', '| Name | Login | GitHub |',
    'PROJECT.md:5: column "GitHub" appears twice (before as "Login")'],
  ['an unknown column', '| When |\n|---|---|\n| Phase 1 | 2027-01-10T18:00:00Z |',
    '| When | Place |\n|---|---|---|\n| Phase 1 | 2027-01-10T18:00:00Z | Hall 1 |',
    'HACKATHON.md:13: unknown column "Place" (known: milestone, what, name, when, date, due)'],
  ['a cell too many', '2027-01-11T18:00:00Z |', '2027-01-11T18:00:00Z | Hall 1 |', 'HACKATHON.md:16: row has more cells than its header'],
  ['a table without the line below its header', 'When |\n|---|---|\n', 'When |\n', 'HACKATHON.md:13: this table has no separator row'],
  ['a bullet that is no field', '- Integrations: none', '- think about it',
    'PROJECT.md:33: unexpected bullet in requirement REQ-2'],
  ['a bullet above the first requirement', '### REQ-1:', '- later\n\n### REQ-1:', 'PROJECT.md:19: unexpected bullet in Requirements'],
  ['a bullet beside a table', '\n## Requirements', '\n- later\n\n## Requirements', 'PROJECT.md:17: unexpected bullet in Test commands'],
  ['a bullet above the first integration', '### maps', '- later\n\n### maps', 'HACKATHON.md:5: unexpected bullet in Integrations'],
  ['a bullet below a task', LAST_LINE, `${LAST_LINE}    - with its cover\n`, 'PROJECT.md:37: unexpected bullet in requirement REQ-2'],
  ['a numbered item', '- Integrations: none', '1. later', 'PROJECT.md:33: unexpected numbered item in requirement REQ-2'],
  ['a table in a requirement', '- Integrations: none', '| Phase | 1 |', 'PROJECT.md:33: unexpected table row in requirement REQ-2'],
  ['a ### heading beside a table', '\n## Requirements', '\n### Helpers\n\n## Requirements',
    'PROJECT.md:17: unexpected ### heading "Helpers" in Test commands'],
  ['a requirement without its number', '### REQ-2: Page', '### Page',
    `PROJECT.md:27: requirement heading "Page" must be "REQ-<id>: <title>" (known fields: ${FIELDS.toLowerCase()})`,
    'warning: Bob Jones: fewer than two things to start on'],
  ['a requirement below the architecture and one below the brief', LAST_LINE,
    `${LAST_LINE}\n## Architecture\n\nTwo parts.\n\n### REQ-AUTH: Login\n- Area: web\n\n## Brief\n\n### req-4 - Map\n`,
    'PROJECT.md:47: REQ-4 belongs below ## Requirements, not below ## Brief',
    'PROJECT.md:42: REQ-AUTH belongs below ## Requirements, not below ## Architecture'],
  ['the same requirement twice', '### REQ-2: Page', '### REQ-1: Page', 'PROJECT.md:27: Requirement REQ-1 is defined twice'],
  ['no requirement', PROJECT.slice(PROJECT.indexOf('### REQ-1:')), '',
    'PROJECT.md: no requirements found (use "### REQ-1: Title" under "## Requirements")',
    'warning: HACKATHON.md:15: Deadline "Phase 1": no matching milestone',
    'warning: Alice Smith: fewer than two things to start on', 'warning: Bob Jones: fewer than two things to start on'],
  ['no area', '- Area: web\n', '', 'PROJECT.md:34: REQ-2, task 1: no Area', 'PROJECT.md:35: REQ-2, task 2: no Area'],
  ['an unknown area, shown once for both tasks', '- Area: web', '- Area: site',
    'PROJECT.md:28: area "site" is not in the Test commands table'],
  ['unknown integrations, shown once for both tasks', '- Integrations: none', '- Integrations: maps\n  - pay, cards',
    'PROJECT.md:33: unknown integration "pay"', 'PROJECT.md:33: unknown integration "cards"',
    'warning: Bob Jones: fewer than two things to start on'],
  ['an unknown area and an unknown integration of one task', 'api/count.js', 'api/count.js | area: site | integrations: cards',
    'PROJECT.md:25: area "site" is not in the Test commands table', 'PROJECT.md:25: unknown integration "cards"'],
  ['no acceptance check', '- Acceptance: the page shows ten books\n', '',
    'PROJECT.md:34: REQ-2, task 1: no Acceptance check', 'PROJECT.md:35: REQ-2, task 2: no Acceptance check'],
  ['a phase with more than a number', '- Phase: 1', '- Phase: 1 (hours 0-12)',
    'PROJECT.md:29: REQ-2: phase "1 (hours 0-12)" is not a number'],
  ['phases: one twice, one without a number and one that is missing', '## Requirements',
    '## Phases\n\n| Phase | Name |\n|---|---|\n| 2 | Core |\n| 2 | Polish |\n| later | Rest |\n\n## Requirements',
    'PROJECT.md:22: phase 2 is defined twice', 'PROJECT.md:23: phase row has no phase number',
    'PROJECT.md:37: REQ-2: phase 1 does not exist (phases: 2)'],
  ['an unknown requirement, shown once for both tasks', '- Depends on: none', '- Depends on: REQ-9',
    'PROJECT.md:32: depends on unknown requirement REQ-9'],
  ['an unknown task, shown once for both tasks', '- Depends on: none', '- Depends on: REQ-1:9',
    'PROJECT.md:32: depends on unknown task REQ-1:9'],
  ['a requirement that waits for itself', '- Depends on: none', '- Depends on: REQ-2', 'PROJECT.md:32: REQ-2: depends on itself'],
  ['a task that waits for an unknown task and for itself', 'web/book.js', 'web/book.js | depends: REQ-1:9, REQ-2:2',
    'PROJECT.md:36: REQ-2, task 2: depends on unknown task REQ-1:9', 'PROJECT.md:36: REQ-2, task 2: depends on itself'],
  ['tasks that wait for each other', '  - Show the list | files: web/list.js\n  - Show a book |',
    '  - Show the list | files: web/list.js | depends: REQ-2:2\n  - Show a book | depends: REQ-2:1 |',
    'Dependency cycle: task:REQ-2:1 -> task:REQ-2:2 -> task:REQ-2:1', 'warning: Bob Jones: fewer than two things to start on'],
  ['a task field with an unknown name', 'files: web/book.js', 'files: web/book.js | phase: 2',
    'PROJECT.md:36: unknown task field "phase: 2" (known: area, files, paths, depends, integrations, acceptance)'],
  ['the same task field twice', 'web/book.js', 'web/book.js | files: web/cover.js', 'PROJECT.md:36: task field "files" appears twice'],
  ['task fields that are not separated with |', 'Show a book | files: web/book.js', 'Show a book (area: web; files: web/book.js)',
    'PROJECT.md:36: task field name in title; separate fields with " | "',
    'warning: PROJECT.md:36: REQ-2, task 2: no Files declared; overlap checks cannot protect it'],
  ['a task beside the word Tasks', '- Tasks:\n  - Show the list', '- Tasks: Show the page\n  - Show the list',
    'PROJECT.md:34: REQ-2: write each task as a bullet below "Tasks:"'],
  ['a mistake in the second of two tasks with the same title', 'Show a book | files: web', 'Show the list | files: /web',
    'PROJECT.md:36: path "/web/book.js" must be relative to the repository',
    'warning: PROJECT.md:36: files do not match an area, hot file, or docs/'],
  ['a wrong path for a whole requirement, shown once', '- Integrations: none', '- Files: ../web/',
    'PROJECT.md:33: path "../web/" must be relative to the repository'],
  ['two paths with "and"', 'web/book.js', 'web/book.js and web/cover.js', 'PROJECT.md:36: separate paths with a comma'],
  ['a path with a space', 'web/book.js', 'web/my book.js',
    'PROJECT.md:36: path "web/my book.js" contains a space; rename the file or use a wildcard'],
  ['a team without people', PROJECT.slice(PROJECT.indexOf('| Alice'), PROJECT.indexOf('\n## Test commands')), '',
    'PROJECT.md: the Team table is empty'],
  ['a login with a space', '| bob |', '| bob jones |',
    'PROJECT.md:8: team member "Bob Jones" has an invalid GitHub login "bob jones"'],
  ['the same login twice', '| bob |', '| Alice |', 'PROJECT.md:8: login "Alice" appears twice in the team table'],
  ['an open question as login', '| bob |', '| <person 1?> |',
    'PROJECT.md:8: the GitHub login of "Bob Jones" is still missing (got <person 1?>)'],
  ['a question mark as login', '| bob |', '| ? |', 'PROJECT.md:8: the GitHub login of "Bob Jones" is still missing'],
  ['no login', '| bob |', '|  |', 'PROJECT.md:8: the GitHub login of "Bob Jones" is still missing'],
  ['the same area twice', '| web | web/ | npm test |', '| web | web/ | npm test |\n| Web | app/ | npm test |',
    'PROJECT.md:16: area "web" is defined twice'],
  ['an area without paths', '| web | web/ | npm test |', '| web | web/ | npm test |\n| docs |  | true |',
    'PROJECT.md:16: area "docs" has no paths'],
  ['the same hot file twice', '## Requirements', '## Hot files\n\n| Path |\n|---|\n| a.json |\n| a.json |\n\n## Requirements',
    'PROJECT.md:22: path "a.json" appears twice in hot files'],
  ['a code fence that never ends', LAST_LINE, `${LAST_LINE}\n\`\`\`\nsome code\n`, 'PROJECT.md:38: unclosed code fence',
    'warning: PROJECT.md:38: unexpected text in requirement REQ-2'],
  ['a comment that never ends', LAST_LINE, `${LAST_LINE}\n<!-- a note\n## Notes\n`, 'PROJECT.md:38: unclosed comment'],
  ['a deadline without a time zone', '2027-01-10T18:00:00Z', '2027-01-10T18:00:00',
    'HACKATHON.md:15: Deadline "Phase 1": "2027-01-10T18:00:00" is not a date with a time zone, like 2027-04-18T09:00:00-07:00'],
  ['a deadline in words', '2027-01-10T18:00:00Z', 'Jan 10, 2027 18:00 -05:00',
    'HACKATHON.md:15: Deadline "Phase 1": "Jan 10, 2027 18:00 -05:00" is not a date with a time zone, like 2027-04-18T09:00:00-07:00'],
  ['the same milestone twice', '| Submission |', '| Phase 1 |', 'HACKATHON.md:16: milestone "Phase 1" is defined twice'],
  ['a track with an unknown integration', '## Deadlines',
    '## Tracks\n\n| Track | Integrations |\n|---|---|\n| Best map | cards |\n\n## Deadlines',
    'HACKATHON.md:15: track "Best map": unknown integration "cards"'],
  ['a track without a name', '## Deadlines', '## Tracks\n\n| Track | Sponsor |\n|---|---|\n|  | City Maps |\n\n## Deadlines',
    'HACKATHON.md:15: track row has no name'],
  ['an integration without an owner', '- Owner: alice\n', '', 'HACKATHON.md:5: Integration "maps": no Owner'],
  ['an owner with a name instead of a login', '- Owner: alice', '- Owner: Alice Smith',
    'HACKATHON.md:7: Integration "maps": invalid owner login "Alice Smith"'],
  ['texts in the list of secrets that can be a value, none of them shown', 'Secrets: MAPS_KEY', 'Secrets:\n  - MAPS_KEY=swordfish -> .env\n'
    + '  - MAPS_KEY: SWORDFISH\n  - swordfish\n  - -> .env\n  - MAPS_KEY -> GitHub (swordfish)\n  - MAPS_KEY -> my swordfish/.env\n'
    + '  - MAPS_KEY -> .env:swordfish',
    ...[9, 10, 11, 12, 13, 14, 15].map((line) => `HACKATHON.md:${line}: ${SECRET_FORM}`)],
  ['names that a secret cannot have at GitHub; one that starts with GITHUB_ is right in a settings file', 'Secrets: MAPS_KEY',
    'Secrets:\n  - GH_TOKEN -> .env\n  - MAPS_KEY, ONLY\n  - GITHUB_KEY\n  - GITHUB_KEY -> .env, GitHub\n  - GITHUB_KEY -> github/.env',
    ...['GH_TOKEN', 'ONLY', 'GITHUB_KEY', 'GITHUB_KEY'].map((key, i) => `HACKATHON.md:${i + 9}: a secret ${taken(key)}`)],
  ['the value of a key beside the name of its secret, one error for both mistakes', 'Secrets: MAPS_KEY', `Secrets: MAPS_KEY=sk-${RANDOM}`,
    `HACKATHON.md:8: ${KEY_FOUND}`],
  ['the values of two keys, each in a comment', '## Team', `<!-- sk_live_${RANDOM} -->\n<!-- rk_test_${RANDOM} -->\n## Team`,
    `PROJECT.md:3: ${KEY_FOUND}`, `PROJECT.md:4: ${KEY_FOUND}`],
  ['a merge that is not finished', '## Team', '## Brief\n<<<<<<< HEAD\nA list.\n=======\nTwo lists.\n>>>>>>> main\n## Team',
    `PROJECT.md:4: ${MERGE_OPEN}`],
  ['a merge of which only the end is left', '## Team', '## Brief\nA list\n=======\n>>>>>>> main\n## Team', `PROJECT.md:6: ${MERGE_OPEN}`],
  ['a check with two lines', '- Verify: curl https://maps.example/ping', '- Verify:\n  ```\n  make\n  make check\n  ```',
    'HACKATHON.md:9: Verify must be one line; write a longer command into a script and call that'],
  ['a setting with two lines', '- Fixer: claude\n', '- Fixer: claude\n- Fix command:\n```\ntrue\nAGENT_CMD=touch x;\n```\n',
    'HACKATHON.md:22: Fix command must be one line; write a longer command into a script and call that'],
  ['an unknown fixer', '- Fixer: claude', '- Fixer: me',
    'HACKATHON.md:21: Automation: Fixer must be claude, command, or none (got "me")'],
  ['a Fix secret with a name that is taken at GitHub', '- Fixer: claude',
    '- Fixer: command\n- Fix command: ./fix.sh\n- Fix secret: GITHUB_TOKEN',
    `HACKATHON.md:23: Automation: Fix secret ${taken('GITHUB_TOKEN')}`],
  ['settings that cannot work', '- Reviewer: claude\n- Fixer: claude\n', '- Project board: acme/1\n- Reviewer: me\n- Fixer: command\n'
    + '- Merge method: fast\n- Max fix attempts: 0\n- Stale claim hours: 0\n- Sweep cron: hourly\n- Summary cron: "0 9 * * *"\n'
    + '- Fix secret: swordfish\n',
    'HACKATHON.md:20: Automation: Project board is no longer supported; remove the field',
    'HACKATHON.md:21: Automation: Reviewer must be greptile, claude, or none (got "me")',
    'HACKATHON.md:22: Automation: Fixer "command" needs a "Fix command"',
    'HACKATHON.md:28: Automation: Fix secret must be only the name of a secret, such as OPENAI_API_KEY; type its value later with '
      + 'gh secret set NAME',
    'HACKATHON.md:23: Automation: Merge method must be squash, merge, or rebase',
    'HACKATHON.md:24: Automation: Max fix attempts must be 1-20',
    'HACKATHON.md:25: Automation: Stale claim hours must be at least 1',
    'HACKATHON.md:26: Automation: Sweep cron must be five fields like */15 * * * *, without quotation marks (got hourly)',
    'HACKATHON.md:27: Automation: Summary cron must be five fields like 0 9 * * *, without quotation marks (got "0 9 * * *")'],
  ...['every 15 minutes or so', '61 * * * *', '0 25 * * *', '0 9 32 * *', '0 9 * 13 *', '0 9 * * 7', '0 9 * * weekdays', '0 9 MON * *',
    '0 9 * *'].map((cron) => [`the schedule ${cron}`, '- Fixer: claude\n', `- Fixer: claude\n- Sweep cron: ${cron}\n`,
    `HACKATHON.md:22: Automation: Sweep cron must be five fields like */15 * * * *, without quotation marks (got ${cron})`]),
]) {
  test(`error: ${name}`, () => {
    const plan = planWith(from, to);
    assert.deepEqual([...plan.errors, ...plan.warnings.map((text) => `warning: ${text}`)], messages);
    assert.ok(!/swordfish/i.test(JSON.stringify(plan)), 'the plan shows what can be the value of a key');
  });
}

for (const key of [
  ...['sk-', 'ghp_', 'ghs_', 'github_pat_', 'xoxb-', 'AIza'].map((start) => start + RANDOM), `AKIA${'Q7'.repeat(8)}`,
  `eyJ${RANDOM}.eyJ${RANDOM}.${RANDOM}`, `-----BEGIN RSA PRIVATE KEY-----\n    ${RANDOM}\n    -----END RSA PRIVATE KEY-----`,
  `MAPS_KEY=${HEX}`, `export MAPS_KEY=${HEX}`, 'MAPS_KEY: 0f8fad5b-d9cb-469f-a165-70867728950e', `DB_PASSWORD = "${HEX}`,
  `\`API_TOKEN\`: ${HEX}`, `**MAPS_SECRET_2:** ${HEX}.${RANDOM}`, 'MAPS_KEY=Zk3/9fQ+8dLw1xYv7RtB2nPq5sUoE4iCgHjKmNaVbXc=',
]) {
  test(`a key that starts with ${key.slice(0, 11)} is an error, and the plan does not show it`, () => {
    const plan = planWith('- Owner: alice', `- Owner: alice\n- Access: ${key}`);
    assert.deepEqual([plan.errors, plan.warnings], [[`HACKATHON.md:8: ${KEY_FOUND}`], []]);
    assert.ok(!JSON.stringify(plan).includes(key.slice(-20)));
  });
}

// Something to look at, the change that causes it, and all warnings of the plan. There is no error.
for (const [name, from, to, ...warnings] of [
  ['a section that nobody reads', LAST_LINE, `${LAST_LINE}\n## Notes\n\nSome text.\n`,
    'PROJECT.md:38: section "Notes" is not read; nobody will see it in an issue'],
  ['text above the first section', '# Project: Books\n', '# Project: Books\n\nA list of books.\n',
    'PROJECT.md:3: unexpected text in the part above the first section'],
  ['a second title', LAST_LINE, `${LAST_LINE}\n# Notes\n`, 'PROJECT.md:38: unexpected text in requirement REQ-2'],
  ['text above the first requirement', '### REQ-1:', 'Two parts.\n\n### REQ-1:', 'PROJECT.md:19: unexpected text in Requirements'],
  ['a code block that belongs to no field', '### REQ-2: Page\n', '### REQ-2: Page\n```\nsome code\n```\n',
    'PROJECT.md:28: unexpected text in requirement REQ-2'],
  ['a section that is ignored because HACKATHON.md is there', LAST_LINE, `${LAST_LINE}\n## Deadlines for us\n`,
    'PROJECT.md:38: section "Deadlines for us" is ignored because HACKATHON.md is present'],
  ['a section that belongs to PROJECT.md', '## Deadlines', '## Phases\n\n## Deadlines',
    'HACKATHON.md:11: section "Phases" is read only from PROJECT.md'],
  ['a deadline for no phase', '| Phase 1 |', '| Phase 99 |', 'HACKATHON.md:15: Deadline "Phase 99": no matching milestone'],
  ['a deadline in the past', '2027-01-10', '2026-12-10', 'HACKATHON.md:15: Deadline "Phase 1" is in the past'],
  ['a deadline after the last one', '2027-01-10', '2027-01-12', 'HACKATHON.md:16: Deadline "Submission" is out of order'],
  ['an integration without a check', '- Verify: curl https://maps.example/ping\n', '',
    'HACKATHON.md:5: Integration "maps": no Verify command; it can only be verified by hand'],
  ['a pause that is too long', '- Fixer: claude\n', '- Fixer: claude\n\n## Responder\n\n- Poll minutes: 10\n',
    'HACKATHON.md:25: Responder: Poll minutes must be 3-5; using 5'],
  ['an area without a command', '| api | api/ | npm test |', '| api | api/ |  |',
    'PROJECT.md:14: Area api: no Command; its pull requests merge without a test (write true to say so on purpose)'],
  ['an area that nobody owns', '| Backend | api/ |', '| Backend |  |', 'PROJECT.md:14: Area api: nobody owns its paths'],
  ['a requirement without a goal', '- Goal: Readers see the list.\n', '', 'PROJECT.md:27: requirement REQ-2 has no Goal'],
  ['a task without files', ' | files: web/book.js', '',
    'PROJECT.md:36: REQ-2, task 2: no Files declared; overlap checks cannot protect it'],
  ['files in no area', 'web/book.js', 'lib/book.js', 'PROJECT.md:36: files do not match an area, hot file, or docs/'],
  ['files in no area, shown once for both tasks', '- Tasks:\n  - Show the list | files: web/list.js\n  - Show a book | files: web/book.js',
    '- Files: lib/\n- Tasks:\n  - Show the list\n  - Show a book', 'PROJECT.md:34: files do not match an area, hot file, or docs/',
    'Bob Jones: fewer than two things to start on; tasks share lib/'],
  ['a contract of a stranger that no task creates', '## Requirements',
    '## Shared contracts\n\n| Path | Kind | Owner |\n|---|---|---|\n| api/types.ts | contract | carol |\n\n## Requirements',
    'PROJECT.md:21: Hot file api/types.ts: owner @carol is not in the team table',
    'PROJECT.md:21: Hot contract api/types.ts: missing on disk and not listed in a task'],
  ['a person with one task', LAST_LINE, '', 'Bob Jones: fewer than two things to start on'],
  ['a person whose tasks share a file', 'web/list.js\n  - Show a book | files: web/book.js',
    'web/(shop)/list.js\n  - Show a book | files: web/(shop)/list.js',
    'Bob Jones: fewer than two things to start on; tasks share web/(shop)/list.js'],
  ['a person whose tasks share files by wildcard, by folder and in a folder [id], but not app.mjs by a*.js',
    'web/list.js\n  - Show a book | files: web/book.js',
    'web/a*.js, web/map/*.css, web/[id]/*\n  - Show a book | files: web/app.mjs, web/ab*.js, web/map/, web/[id]/page.tsx',
    'Bob Jones: fewer than two things to start on; '
      + 'tasks share web/ab*.js ~ web/a*.js, web/map/ ~ web/map/*.css, web/[id]/page.tsx ~ web/[id]/*'],
]) {
  test(`warning: ${name}`, () => {
    const plan = planWith(from, to);
    assert.deepEqual([plan.errors, plan.warnings], [[], warnings]);
  });
}

// Another way to write something, and what the plan takes from it. There is neither an error nor a warning.
const secretsOf = (plan) => plan.integrations[0].secrets;
const USUAL_PLACES = ['GitHub Actions secret', '.env.local'];
const PLACES = ['GitHub', 'GitHub secret', 'github secrets', 'api/.env.local', '.dev.vars', 'config/prod.env', 'web/my.vars',
  'app/local.properties', 'ios/Keys.xcconfig', 'api/secrets.toml'];
const NO_KEYS = ['MAPS_KEY=$MAPS_KEY', 'MAPS_KEY="$OTHER_KEY_2026_VALUE"', 'MAPS_KEY=<your key from step 2>', 'MAX_TOKENS=4096',
  'MAPS_KEY: https://console.example.com/apis/credentials/v2', 'API key: https://docs.example.com/2027/getting-started',
  '`curl "https://api.example.com/v1?key=$MAPS_KEY"`', 'TOKEN_FILE=web/config/tokens-v1.json', 'SECRET_NAME=books-prod-maps-2026',
  'Token: https://example.com/abc123def456', 'TOKEN: https://example.com/abc123def456', 'API key: see the page of the service',
  'MAX_TOKENS: 128k', `git checkout ${HEX}`, 'with MAPS_KEY: /api/v2beta/places answers 200', 'MAPS_KEY=apps/web3client/.env.local is read',
  'REFRESH_TOKEN: /auth/oauth2callback works', 'API_KEY: src/app/api/v1beta/route.ts'];
for (const [name, from, to, valueOf, expected] of [
  ['a heading that goes on after the name of its section', '## Team', '## Team members (first draft)',
    (plan) => plan.team.map((member) => member.login), ['alice', 'bob']],
  ['a table row without any text', '| Bob Jones |', '|  |  |  |  |\n| Bob Jones |',
    (plan) => plan.team.map((member) => member.login), ['alice', 'bob']],
  ['a section that stands there twice', '### REQ-2: Page', '## Requirements\n\n### REQ-2: Page',
    (plan) => plan.project.requirements.map((requirement) => requirement.id), ['REQ-1', 'REQ-2']],
  ['two sections with settings', '- Fixer: claude\n', '\n## Automation\n\n- Fixer: none\n',
    (plan) => [plan.config.reviewer, plan.config.fixer], ['claude', 'none']],
  ['### headings in the architecture', LAST_LINE,
    `${LAST_LINE}\n## Architecture\n\nTwo parts.\n\n### REQ-1 and REQ-2 share the data\n\n### Req-res: how requests flow\n\nBooks.\n`,
    (plan) => plan.project.architecture, 'Two parts.\n\n### REQ-1 and REQ-2 share the data\n\n### Req-res: how requests flow\n\nBooks.'],
  ['two tables in one section', '| web | web/ |', '\n| Paths | Area | Command |\n|---|---|---|\n| web | web |',
    (plan) => plan.areas.slice(0, 2).map((area) => [area.name, area.paths]), [['api', ['api/']], ['web', ['web/']]]],
  ['a comment with a code fence', '## Team', '## Brief\n\n<!--\n```\nold text\n```\n-->\nBooks for all.\n\n## Team',
    (plan) => plan.project.brief, 'Books for all.'],
  ['a code block inside a longer one', '## Team', '## Brief\n\n````\n```\n## Notes\n```\n````\n\n## Team',
    (plan) => plan.project.brief, '````\n```\n## Notes\n```\n````'],
  ['the section Channels, and takes nothing from it', '## Deadlines', '## Channels\n\n- Chat: #books\n\n## Deadlines',
    (plan) => 'channels' in plan.hackathon, false],
  ['a field name in bold', '- Goal: Readers see', '- **Goal:** Readers see',
    (plan) => plan.project.requirements[1].goal, 'Readers see the list.'],
  ['a goal in two lines', 'Readers see the list.', 'Readers see\n  the list.', (plan) => plan.tasks[3].goal, 'Readers see the list.'],
  ['a task in two lines', 'Show a book |', 'Show a book\n    and its cover |',
    (plan) => plan.tasks[3].title, 'REQ-2: Show a book and its cover'],
  ['a command in a code block', '- Verify: curl https://maps.example/ping\n', '- Verify:\n  ```bash\n  make check\n  ```\n',
    (plan) => plan.integrations[0].verify, 'make check'],
  ['tasks that are not indented', '  - Show the list | files: web/list.js\n  -', '- Show the list | files: web/list.js\n-',
    (plan) => plan.tasks.length, 4],
  ['a | inside backticks', 'Show a book |', 'Run `a | b` | acceptance: it prints `x | y` |',
    (plan) => [plan.tasks[3].title, plan.tasks[3].acceptance], ['REQ-2: Run `a | b`', 'it prints `x | y`']],
  ['a \\| in a cell', '| Frontend |', '| Front \\| end |', (plan) => plan.team[1].role, 'Front | end'],
  ['an @ before a login', '| bob |', '| @bob |', (plan) => plan.team[1].login, 'bob'],
  ['a title with a colon', 'Show a book |', 'Map: the next shop |', (plan) => plan.tasks[3].title, 'REQ-2: Map: the next shop'],
  ['paths of folders, files without a dot and wildcards', 'web/book.js', 'web/x, ./web/y/, web/[...id], Dockerfile, web/*.ts',
    (plan) => plan.tasks[3].files, ['web/x/', 'web/y/', 'web/[...id]/', 'Dockerfile', 'web/*.ts']],
  ['paths in backticks, one with a comma in its name', 'web/book.js', '`web/a.js`, `web/{b,c}.js`, `web/d.js, web/e.js`',
    (plan) => plan.tasks[3].files, ['web/a.js', 'web/{b,c}.js', 'web/d.js', 'web/e.js']],
  ['two owners of one area: its tasks go to the one with fewer tasks', '| Backend | api/ |', '| Backend | api/, web/ |',
    (plan) => [plan.areas[1].owners, ...plan.start.map((person) => person.ready)],
    [['alice', 'bob'], ['task:REQ-1:1', 'task:REQ-1:2'], ['task:REQ-2:1', 'task:REQ-2:2']]],
  ['an area with a long path, whose label may have 100 characters', '| web | web/ |', `| web | web/, web/${'x'.repeat(100)}/ |`,
    (plan) => Math.max(...plan.labels.map((label) => label.description.length)), 100],
  ['the criteria of a track', '## Deadlines', '## Tracks\n\n| Track | Criteria |\n|---|---|\n| Best map | useful; clear |\n\n## Deadlines',
    (plan) => plan.tracks[0].criteria, ['useful', 'clear']],
  ['an owner in other letters', '- Owner: alice', '- Owner: Alice', (plan) => plan.start[0].prereqs, ['maps']],
  ['Secrets: none', 'Secrets: MAPS_KEY', 'Secrets: none', secretsOf, []],
  ['two secrets in one line', 'Secrets: MAPS_KEY', 'Secrets: MAPS_KEY, MAPS_ID',
    secretsOf, [{ name: 'MAPS_KEY', dest: USUAL_PLACES }, { name: 'MAPS_ID', dest: USUAL_PLACES }]],
  ['two secrets with their places', 'Secrets: MAPS_KEY', `Secrets:\n  - MAPS_KEY -> ${PLACES.join(', ')}\n  - \`MAPS_ID\`: \`web/.env\``,
    secretsOf, [{ name: 'MAPS_KEY', dest: PLACES }, { name: 'MAPS_ID', dest: ['web/.env'] }]],
  ['names that only look like a key', 'web/book.js',
    'ml/sk-learn-classifier-model.py, web/task-management-dashboard-2.js, web/network_test_configuration.js', (plan) => plan.tasks[3].files,
    ['ml/sk-learn-classifier-model.py', 'web/task-management-dashboard-2.js', 'web/network_test_configuration.js']],
  ['lines about a key without its value', '- Owner: alice', ['- Owner: alice\n- Setup:', ...NO_KEYS].join('\n  - '),
    (plan) => plan.integrations[0].setup, NO_KEYS],
  ['a command without the characters that hide or turn text in a terminal', 'curl https://maps.example/ping',
    'curl a.example\t\x1b[1K\0\b\v\x1f\x7f\x9f\u202a\u202e\u2066\u2069./check.sh', (plan) => plan.integrations[0].verify,
    'curl a.example\t[1K./check.sh'],
  ...['*/15 * * * *', '0 9 * * MON-FRI', '0 9 * * 1-5', '30 8,20 1 JAN *'].map((cron) => [
    `the schedule ${cron}`, '- Fixer: claude\n', `- Fixer: claude\n- Sweep cron: ${cron}\n`, (plan) => plan.config.sweepCron, cron]),
  ['the login of the reviewer Greptile', '- Reviewer: claude', '- Reviewer: greptile',
    (plan) => plan.config.reviewerLogin, 'greptile-apps[bot]'],
  ['the usual command of the responder', '- Fixer: claude\n', '- Fixer: claude\n\n## Responder\n\n- Agent command: claude -p\n',
    (plan) => plan.config.agentCommand, 'claude -p --restricted --tools "Read,Glob,Grep" --strict-mcp-config'],
  ['other commands of the responder', '- Fixer: claude\n',
    '- Fixer: claude\n\n## Responder\n\n- Agent command:\n  ```sh\n  codex exec\n  ```\n- Context command: `tools/context`\n',
    (plan) => [plan.config.agentCommand, plan.config.contextCommand], ['codex exec', 'tools/context']],
  ['two guesses in one line', 'Readers see the list.', 'They see it. Guess: ten are enough. A fact. Guess: they scroll.',
    (plan) => plan.guesses.map((guess) => [guess.where, guess.text]),
    [['PROJECT.md:30', 'Guess: ten are enough.'], ['PROJECT.md:30', 'Guess: they scroll.']]],
  ['a guess with dots in numbers and names', 'Readers see the list.', 'Guess: 0.11 more, see https://a.example/b.html and c.csv.',
    (plan) => plan.guesses.map((guess) => guess.text), ['Guess: 0.11 more, see https://a.example/b.html and c.csv.']],
  ['a guess over two lines, and what ends a guess', '## Team', '## Brief\n\nGuess: one\ngoes on. Two.\nGuess: two\n\nGuess: three\n'
    + '- Guess: four\n1. Guess: five\n| Guess: six\n\nGuess: seven\n```\nGuess: code\n```\nGuess: eight\n## Team',
    (plan) => plan.guesses.map((guess) => guess.text.replace('Guess: ', '')),
    ['one goes on.', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']],
]) {
  test(`reads ${name}`, () => {
    const plan = planWith(from, to);
    assert.deepEqual([plan.errors, plan.warnings], [[], []]);
    assert.deepEqual(valueOf(plan), expected);
  });
}

// What the four tasks wait for after a change. The first two belong to REQ-1, the others to REQ-2.
for (const [name, from, to, ...deps] of [
  ['a whole requirement', 'Depends on: none', 'Depends on: REQ-1',
    [], [], ['task:REQ-1:1', 'task:REQ-1:2'], ['task:REQ-1:1', 'task:REQ-1:2']],
  ['one task, named by the requirement in small letters', 'Depends on: none', 'Depends on: req-1:2', [], [], ['task:REQ-1:2'], ['task:REQ-1:2']],
  ['one task, named by the task', 'web/book.js', 'web/book.js | depends: REQ-1:2', [], [], [], ['task:REQ-1:2']],
  ['an earlier task that may change the same file', 'web/book.js', 'web/*.js', [], [], [], ['task:REQ-2:1']],
  ['a task of an earlier phase with the same file', 'api/count.js', 'web/list.js\n- Phase: 2', [], ['task:REQ-2:1'], [], []],
  ['a later task with the same file that also changes a contract', LAST_LINE, '  - Show a book | files: web/list.js, web/types.ts\n\n'
    + '## Shared contracts\n\n| Path | Kind |\n|---|---|\n| web/types.ts | contract |\n', [], [], ['task:REQ-2:2'], []],
  ['one task only, when that one already waits for the task with the same file', 'web/list.js\n  - Show a book | files: web/book.js',
    'web/list.js | depends: REQ-1:1\n  - Show a book | files: api/read.js | depends: REQ-2:1', [], [], ['task:REQ-1:1'], ['task:REQ-2:1']],
  ['a later task with the same file, when it asks for that', 'web/list.js\n  - Show a book | files: web/book.js',
    'web/list.js | depends: REQ-2:2\n  - Show a book | files: web/list.js', [], [], ['task:REQ-2:2'], []],
]) {
  test(`waits for ${name}`, () => {
    const plan = planWith(from, to);
    assert.deepEqual(plan.errors, []);
    assert.deepEqual(plan.tasks.map((task) => task.deps), deps);
  });
}

test('a requirement whose phase is not readable belongs to phase 1', () => {
  assert.equal(planWith('- Phase: 1', '- Phase: later').project.requirements[1].phase, 1);
});

test('a heading that does not start with the name of a section is not read', () => {
  const plan = planWith('## Team', '## The team');
  assert.deepEqual(plan.team, []);
  assert.ok(plan.warnings.includes('PROJECT.md:3: section "The team" is not read; nobody will see it in an issue'));
});

// The phases are 0 for the prerequisites, 1, 10, and 11 for the submission.
for (const [milestone, days] of [
  ['Phase 1', ['', '2027-01-10', '', '2027-01-11']],
  ['Phase 10', ['', '', '2027-01-10', '2027-01-11']],
  ['Polish', ['', '', '2027-01-10', '2027-01-11']],
]) {
  test(`the deadline "${milestone}" belongs to exactly one phase`, () => {
    const phases = '## Phases\n\n| Phase | Name |\n|---|---|\n| 1 | Core |\n| 10 | Polish |\n\n## Requirements';
    const project = PROJECT.replace('## Requirements', phases);
    const plan = buildPlan(project, HACKATHON.replace('| Phase 1 |', `| ${milestone} |`), { now: NOW });
    assert.deepEqual(plan.warnings, []);
    assert.deepEqual(plan.milestones.map((phase) => phase.day), days);
  });
}

for (const [name, now, ...settings] of [
  ['a week before the end', '2027-01-04T18:00:00Z', 48, '0 * * * *', '0 13 * * *'],
  ['less than a week before the end', '2027-01-04T18:00:01Z', 48, '*/15 * * * *', '0 13 * * *'],
  ['the last three days', '2027-01-10T00:00:00Z', 3, '*/15 * * * *', '0 */3 * * *'],
]) {
  test(`settings for ${name}`, () => {
    const { config } = buildPlan(PROJECT, HACKATHON, { now: new Date(now) });
    assert.deepEqual([config.staleClaimHours, config.sweepCron, config.summaryCron], settings);
    assert.equal(config.maxFixAttempts, 3);
  });
}

test('without HACKATHON.md its sections are read from PROJECT.md', () => {
  const sections = HACKATHON.replace('# Hackathon: Book Days\n', '').replace('Fixer: claude', 'Fixer: none');
  const plan = buildPlan(PROJECT + sections, null, { now: NOW });
  assert.deepEqual([plan.errors, plan.warnings], [[], []]);
  assert.deepEqual([plan.integrations[0].key, plan.config.fixer], ['maps', 'none']);
  assert.equal(plan.hackathon.name, '');
  assert.ok(!renderPlan(plan).includes('Hackathon:'));
});

test('without HACKATHON.md the messages about its sections name PROJECT.md', () => {
  const sections = HACKATHON.replace('# Hackathon: Book Days\n', '').replace('alice', 'carol').replace('Phase 1', 'Phase 9');
  const plan = buildPlan(PROJECT + sections.replace('2027-01-11T18:00:00Z', 'soon'), null, { now: NOW });
  assert.deepEqual([...plan.errors, ...plan.warnings], [
    'PROJECT.md:42: Integration "maps": owner @carol is not in the team table',
    'PROJECT.md:51: Deadline "Submission": "soon" is not a date with a time zone, like 2027-04-18T09:00:00-07:00',
    'PROJECT.md:50: Deadline "Phase 9": no matching milestone',
  ]);
});

test('the final task about sponsors needs a sponsor track and waits for the diagram', () => {
  const track = '## Sponsor tracks\n\n| Track | Sponsor |\n|---|---|\n| Best map | City Maps |\n\n## Deadlines';
  const keysOf = (plan) => plan.finals.map((task) => task.key);
  const withTrack = planWith('## Deadlines', track);
  assert.deepEqual(keysOf(withTrack), ['final:architecture', 'final:sponsors']);
  assert.ok(withTrack.finals[1].deps.includes('final:architecture'));
  assert.ok(finalBody(withTrack, withTrack.finals[1]).includes('`gh pr list --state merged --limit 200 --json number,title,body`'));
  const plan = buildPlan(PROJECT, HACKATHON, { now: NOW });
  assert.deepEqual(keysOf(plan), ['final:architecture']);
  assert.deepEqual(plan.finals[0].deps, plan.tasks.map((task) => task.key));
});

// The issue of the integration, after a change of its line "Verify".
for (const [name, verify, expected] of [
  ['shows the address of the documentation', 'Verify: true\n- Docs: https://maps.example/docs',
    /\n## Integration\n`maps`: City Maps\nDocs: https:\/\/maps\.example\/docs\n\n## Owner\n/],
  ['has no line about documentation without an address', 'Verify: true', /\n## Integration\n`maps`: City Maps\n\n## Owner\n/],
  ['asks for a check by hand', 'Verify: manual look at the map', /Manual check[^]*--manual/i],
  ['names each secret and its places', 'Verify: true', /\n\| `MAPS_KEY` \| GitHub Actions secret, \.env\.local \|\n/],
  ['shows what to do without it', 'Verify: true\n- Mock: a picture of the city', /\n## Fallback\na picture of the city\n/],
]) {
  test(`the issue of an integration ${name}`, () => {
    const plan = planWith('Verify: curl https://maps.example/ping', verify);
    assert.match(prereqBody(plan, plan.prereqs[0]), expected);
  });
}

test('the issue of a task starts with its key, names its files and shows the numbers of the issues that it waits for', () => {
  const plan = planWith('- Depends on: none\n- Integrations: none', '- Depends on: REQ-1:2\n- Integrations: maps');
  const text = taskBody(plan, plan.tasks[2], (key) => ({ 'task:REQ-1:2': 12, 'prereq:maps': 7 })[key]);
  assert.ok(text.startsWith('<!-- hack-setup:key=task:REQ-2:1 -->\n'), text);
  assert.ok(text.includes('\n## Files\n- `web/list.js`\n\n'), text);
  assert.ok(text.includes('\n## Depends on\n- #12 REQ-1: Count the books (declared)\n\n'), text);
  assert.ok(text.includes('\n## Integrations\n- maps (prereq #7 must be verified)\n\n'), text);
});

test('the plan shows its errors and warnings', () => {
  const text = renderPlan(planWith('- Integrations: none', '- Integrations: cards'));
  assert.ok(text.includes('\n## Errors (fix these before apply)\n- PROJECT.md:33: unknown integration "cards"\n\n'), text);
  assert.ok(text.includes('\n## Warnings\n- Bob Jones: fewer than two things to start on\n\n'), text);
});

test('the plan shows the text of the Verify, Fix and Context commands, the name in Fix secret, and the Claude model when it is used', () => {
  const settings = '- Fixer: command\n- Fix command: `./fix.sh | tee log`\n- Fix secret: FIX_KEY\n\n## Responder\n\n- Context command: ./facts';
  const text = renderPlan(planWith('- Fixer: claude', settings));
  const commands = ['Verify maps: curl https://maps.example/ping', 'Fix command: ./fix.sh | tee log', 'Fix secret: FIX_KEY',
    'Context command: ./facts'];
  assert.ok(text.includes(`\n\`\`\`text\n${commands.join('\n')}\n\`\`\`\n`), text);
  const hasModel = (automation) => renderPlan(planWith('- Reviewer: claude\n- Fixer: claude', automation))
    .includes('. Claude model: sonnet. Merge: ');
  assert.deepEqual(['- Fixer: none', '- Reviewer: none', '- Reviewer: none\n- Fixer: none'].map(hasModel), [true, true, false]);
});

const example = buildPlan(readFile('examples/PROJECT.md'), readFile('examples/HACKATHON.md'), { now: NOW });

test('the plan of the example shows who starts with what, and the guesses', () => {
  const text = renderPlan(example);
  const ada = example.start.find((person) => person.login === 'lantern-ada');
  assert.deepEqual(ada.ready.slice(0, 2), ['task:REQ-1:1', 'task:REQ-1:2']);
  assert.match(text, /Ada Reyes.*task:REQ-1:1/);
  assert.ok(example.start.some((person) => person.login === 'lantern-ben'));
  assert.match(text, /Guesses to confirm/);
  for (const guess of example.guesses) assert.ok(text.includes(guess.text), guess.text);
  assert.ok(example.guesses.length >= 2);
});

test('the texts of the issues have no mark of their own; withHash adds one that stays the same', () => {
  const [task] = example.tasks;
  const body = taskBody(example, task);
  const others = [prereqBody(example, example.prereqs[0]), boardBody(example), finalBody(example, example.finals[0])];
  for (const text of [body, ...others]) assert.ok(!text.includes('hack-setup:hash='));
  const marked = withHash(task.title, body);
  assert.match(marked, /<!-- hack-setup:hash=[a-f0-9]{12} -->$/);
  assert.equal(withHash(task.title, body), marked);
});

test('the untouched starter files: exit code 2, one error for the login and one for each file, no guesses', () => {
  const starterError = (name, ownError) => {
    const lines = readFile(`templates/inputs/${name}`).split('\n').map((text, i) => ({ text, line: i + 1 }));
    const isStarter = ({ text, line }) => /<[a-z][^>]*>/i.test(text) && line !== ownError;
    const starterLines = lines.filter(isStarter).map(({ line }) => line);
    const last = starterLines.pop();
    const orDelete = name === 'HACKATHON.md' ? ', or delete the file when there is no event' : '';
    return `${name}: starter text is still in lines ${starterLines.join(', ')} and ${last}: replace everything in <...>${orDelete}`;
  };
  const { errors, guesses } = JSON.parse(runPlan('templates/inputs', '--json').stdout);
  assert.deepEqual(errors, [
    'PROJECT.md:16: the GitHub login of "<Name>" is still missing', starterError('PROJECT.md', 16), starterError('HACKATHON.md'),
  ]);
  assert.deepEqual(guesses, []);
  assert.equal(runPlan('templates/inputs').status, 2);
});

test('the example has no error and no warning, and plan-output.md is its plan', () => {
  assert.deepEqual([example.errors, example.warnings], [[], []]);
  const files = [...generateFiles(example, { boardIssue: '<board>' }).keys()];
  assert.equal(`${renderPlan(example, { files })}\n`, readFile('examples/plan-output.md'), 'plan-output.md is old. Write it again: '
    + 'node bin/hack-setup.js plan --project examples/PROJECT.md --hackathon examples/HACKATHON.md > examples/plan-output.md '
    + '(after the deadlines of the example, take the warnings about them out)');
});

test('the command prints the plan of the example: as text, or with --json nothing but JSON', () => {
  const text = runPlan('examples');
  assert.equal(text.status, 0, text.stdout.slice(0, 500));
  assert.ok(text.stdout.startsWith(`# hack-setup plan: ${example.project.name}\n`));
  const { status, stdout, stderr } = runPlan('examples', '--json');
  const plan = JSON.parse(stdout);
  assert.deepEqual([status, stderr, plan.errors], [0, '', []]);
  assert.equal(plan.tasks.length, example.tasks.length);
});

test('300 random changes of the example never throw', { timeout: 60000 }, () => {
  const texts = [readFile('examples/PROJECT.md'), readFile('examples/HACKATHON.md')];
  let seed = 42; // always the same, so that a failure can be repeated
  const random = (limit) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * limit);
  };
  for (let i = 0; i < 300; i++) {
    const files = texts.map((text) => text.split('\n'));
    const lines = files[random(5) < 3 ? 0 : 1];
    const kind = random(3);
    const a = random(lines.length);
    const b = random(lines.length);
    if (kind === 0) lines.splice(a, 1);
    if (kind === 1) lines.splice(a, 0, lines[b]);
    if (kind === 2) [lines[a], lines[b]] = [lines[b], lines[a]];
    const [project, hackathon] = files.map((file) => file.join('\n'));
    assert.doesNotThrow(() => buildPlan(project, hackathon, { now: NOW }), `change ${i}: kind ${kind}, lines ${a + 1}, ${b + 1}`);
  }
});
