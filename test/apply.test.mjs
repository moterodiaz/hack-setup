// `apply` from the command line, against the pretend GitHub in test/stub: the lines a person reads, the exit code,
// and what is stored afterwards.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeRepo, run } from './helpers.mjs';
import { issueHash, withHash, originRepo, nextSteps } from '../lib/apply.js';
import { protectionIsWanted } from '../lib/protection.js';

const cli = fileURLToPath(new URL('../bin/hack-setup.js', import.meta.url));

// The smallest plan has three issues: message board, one task, architecture diagram.
const PROJECT = `# Project: Ping

## Team

| Name | Login | Role | Owns |
|---|---|---|---|
| Ada Reyes | lantern-ada | Lead | api/ |

## Requirements

### REQ-1: Ping endpoint
- Area: api
- Phase: 1
- Files: api/
- Acceptance: POST /ping returns pong
`;
const EVENT = '# Hackathon: Ping Day\n';
const DEADLINE = '\n## Deadlines\n\n| Milestone | When |\n|---|---|\n| Phase 1 | 2099-03-14T22:00:00-04:00 |\n';

const SECOND_TASK = `
### REQ-2: Show map
- Area: web
- Phase: 1
- Files: web/
- Acceptance: the map loads
`;

// A second person, a task that waits for another one and for an integration with a secret, and a deadline.
const BIG_PROJECT = `${PROJECT.replace('api/ |\n', 'api/ |\n| Ben Okafor | lantern-ben | Frontend | web/ |\n')}- Depends on: REQ-2
${SECOND_TASK}- Integrations: maps
`;
const BIG_EVENT = `${EVENT}
## Integrations

### maps
- Name: Maps API
- Owner: lantern-ben
- Secrets:
  - MAPS_KEY -> GitHub Actions secret
- Verify: \`true\`
${DEADLINE}`;

const PROTECT = 'Settings: protect main (required check ci, open conversations block a merge, no force push)';
const PROTECTED = 'Settings: main is protected already';
const UP_TO_DATE = 'Push: nothing, the files on the server are up to date';
const PULL_REQUEST = 'Push: a pull request from branch hack-setup';
const PART_OF_IT = 'Part of it is already on GitHub. Run the same command again; it goes on where it stopped.';
const MERGE = 'Merge the setup pull request https://github.com/acme/pantry/pull/4.';
const WAY_BACK = 'git fetch origin main:main && git switch --merge main';
const PULL_MAIN = 'git pull --no-rebase --autostash origin main';
const GO_BACK = `Go back to main: \`${WAY_BACK}\`.`;
const LATER = `After the merge go back to main: \`${WAY_BACK}\`.`;
const NOT_ON_MAIN = 'main does not have the setup as it is here: run `npx team-repo-setup apply --repo acme/pantry --push`, or commit it and '
  + 'open a pull request yourself.';
const WAITS = 'protection is switched on when the setup pull request is merged: run the same command again after that';
const STRICT = 'strict branch protection was changed because the merge queue tests each pull request against the current default branch';
const LATER_AND_RUN = LATER.replace(/\.$/, ', then run `npx team-repo-setup apply --repo acme/pantry --yes` again.');
const SET_TOKEN = 'Set CLAUDE_CODE_OAUTH_TOKEN: `gh secret set CLAUDE_CODE_OAUTH_TOKEN` (value from `claude setup-token`) or set ANTHROPIC_API_KEY.';
const SET_MAPS_KEY = 'Secret MAPS_KEY: run `tools/task secret MAPS_KEY` (stores it in every listed destination).';
const EVERYONE = 'Everyone: `npx team-repo-setup doctor` then `npx team-repo-setup work -- <agent command>`.';

async function fresh(t, { project = PROJECT, event = EVENT, files = {}, state = {} } = {}) {
  const r = await makeRepo({ project, hackathon: event, files: { 'PROJECT.md': project, 'HACKATHON.md': event, ...files }, state });
  t?.after(r.clean);
  return r;
}

function hack(r, args, { node = [], input } = {}) {
  r.change((s) => { s.calls = []; });
  return r.shAsync('node', [...node, cli, ...args], { input });
}
const apply = (r, ...args) => hack(r, ['apply', '--repo', 'acme/pantry', '--yes', ...args]);

// What the last command wrote to the pretend GitHub.
const writes = (r) => r.read().calls.filter((c) => c.method !== 'GET');
const routes = (r) => writes(r).map((c) => `${c.method} ${c.path.replace('repos/acme/pantry', '') || '/'}`);
const warnings = (res) => res.out.split('\n').filter((line) => line.startsWith('warning: ')).map((line) => line.slice(9));
const names = (list) => list.map((x) => x.name).join(' ');
const check = (context, app_id) => ({ context, app_id });

// The command worked, wrote exactly this to GitHub, and showed these lines among others.
function worked(r, res, written, ...lines) {
  assert.deepEqual([res.code, res.err, routes(r)], [0, '', written]);
  const shown = res.out.split('\n');
  assert.deepEqual(lines.filter((line) => !shown.includes(line)), [], `these lines are missing in:\n${res.out}`);
}

// The command stops with this message before it shows or writes anything.
async function refuse(r, message, ...args) {
  const res = await hack(r, ['apply', '--yes', ...args]);
  assert.deepEqual([res.code, res.err, res.out, routes(r)], [1, `hack-setup: ${message}\n`, '', []]);
}

// The same, for a clone where one command helps.
function stops(r, reason, command, ...args) {
  return refuse(r, `${reason}; nothing changed. Run: ${command}, then the same command again`, '--repo', 'acme/pantry', ...args);
}

function put(r, file, text) {
  fs.mkdirSync(path.dirname(path.join(r.clone, file)), { recursive: true });
  fs.writeFileSync(path.join(r.clone, file), text);
}

function edit(r, file, from, to) {
  const text = fs.readFileSync(path.join(r.clone, file), 'utf8');
  assert.ok(text.includes(from), `${file} has no ${from}`);
  put(r, file, text.replace(from, to));
}

// Takes a file out of the manifest: then it is not one of ours any more.
function forget(r, file) {
  const line = FILES['.hack/manifest'].split('\n').find((one) => one.endsWith(`  ${file}`));
  edit(r, '.hack/manifest', `${line}\n`, '');
}

function git(r, ...args) {
  const res = r.git(...args);
  assert.equal(res.code, 0, `git ${args.join(' ')}: ${res.err}`);
  return res.out.trimEnd();
}
const server = (r, ...args) => git(r, '--git-dir', r.bare, ...args);

function commitByHand(r) {
  git(r, 'commit', '-qam', 'by hand');
  git(r, 'push', '-q', 'origin', 'main');
}

// One more commit on a branch on the server, with the files of another one.
function commitOnServer(r, message, files, branch = 'main') {
  server(r, 'update-ref', `refs/heads/${branch}`, server(r, 'commit-tree', `${files}^{tree}`, '-p', branch, '-m', message));
}

// What a first setup leaves behind, made once. Most tests start from a copy of it: the setup is on main and complete.
const first = await fresh();
assert.equal((await apply(first)).code, 0);
commitByHand(first);
assert.equal((await apply(first)).code, 0);
const { gitDir, calls, ...AFTER } = first.read();
const FILES = Object.fromEntries(['.hack/config', '.hack/manifest'].map((f) => [f, fs.readFileSync(path.join(first.clone, f), 'utf8')]));
first.clean();
const applied = (t, state = {}) => fresh(t, { files: FILES, state: { ...structuredClone(AFTER), ...state } });
const PULL = { state: 'open', title: 'Set up', head: { ref: 'hack-setup', repo: { full_name: 'acme/pantry' } }, base: { ref: 'main' } };
const SETUP_PULL = { ...PULL, number: 9 };
const TEMPLATE = '.github/ISSUE_TEMPLATE/task.md';
const UNPROTECTED = { protection: {}, repo: { full_name: 'acme/pantry', default_branch: 'main' } };

test('the stored hash changes with the title and the text, not with line ends or spaces before them', () => {
  const hash = createHash('sha256').update('T\none\n two').digest('hex').slice(0, 12);
  const stored = `one\n two\n<!-- hack-setup:hash=${hash} -->`;
  for (const same of ['one\n two', 'one\r\n two\r\n', 'one  \n two\t\n\n', stored, `${stored}\n`]) {
    assert.equal(issueHash('T', same), hash);
    assert.equal(withHash('T', same), stored);
  }
  for (const [title, body] of [['U', 'one\n two'], ['T', 'one\ntwo'], ['T', 'one\n\n two']]) assert.notEqual(issueHash(title, body), hash);
});

test('the repository is read from every kind of origin address', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hack-setup-origin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  run('git', ['init', '-q', dir]);
  for (const [url, repo] of [
    ['https://github.com/acme/pantry.git', 'acme/pantry'],
    ['https://ada@github.com/acme/pantry.js/', 'acme/pantry.js'],
    ['ssh://git@github.com:22/acme/pantry.git', 'acme/pantry'],
    ['git@github.com:acme/pantry.git', 'acme/pantry'],
    ['work:/acme/pantry', 'acme/pantry'],
    ['/srv/git/acme/pantry.git', ''],
  ]) {
    run('git', ['-C', dir, 'config', 'remote.origin.url', url]);
    assert.equal(originRepo(dir), repo, url);
  }
});

test('protection is right only when everything is as the pipeline needs it', () => {
  const on = { enabled: true };
  const checks = (app_id, strict = false) => ({ required_status_checks: { strict, checks: [check('lint', 7), check('ci', app_id)] } });
  const right = { ...checks(null), enforce_admins: on, required_conversation_resolution: on, allow_force_pushes: { enabled: false } };
  assert.equal(protectionIsWanted(right, 'ci'), true);
  assert.equal(protectionIsWanted(right, 'gate'), false);
  assert.equal(protectionIsWanted(null, 'ci'), false);
  for (const wrong of [
    checks(null, true), checks(15368), { required_status_checks: null }, { required_status_checks: { strict: false } },
    { enforce_admins: null }, { required_conversation_resolution: null }, { allow_force_pushes: on }, { allow_deletions: on },
  ]) assert.equal(protectionIsWanted({ ...right, ...wrong }, 'ci'), false, JSON.stringify(wrong));
});

test('the next steps name only what is still to do', () => {
  const secrets = (...list) => ({ secrets: list.map((name) => ({ name })) });
  const config = { fixer: 'claude', reviewer: 'none', fixSecret: 'FIX_KEY', requiredCheck: 'ci' };
  const plan = { config, integrations: [secrets('MAPS_KEY'), secrets('MAPS_KEY')] };
  const byCommand = { ...plan, config: { ...config, fixer: 'command' } };
  const stored = secrets('ANTHROPIC_API_KEY', 'MAPS_KEY');
  const done = { plan, repo: 'acme/pantry', branch: 'trunk', byKey: new Map(), push: true, protect: true, secrets: stored };
  const pushed = { prNumber: 4, current: 'hack-setup' };
  const [pushIt, goBack, later, laterAndRun] = [NOT_ON_MAIN, GO_BACK, LATER, LATER_AND_RUN].map((line) => line.replaceAll('main', 'trunk'));
  for (const [facts, ...steps] of [
    [{ push: false }, pushIt],
    [{ push: false, current: 'hack-setup' }, pushIt, laterAndRun],
    [{ push: false, setupIsMerged: true }, pushIt], // HACKATHON.md is not on trunk, for example
    [{ push: false, setupIsMerged: true, upToDate: true }],
    [pushed, MERGE, laterAndRun],
    [{ ...pushed, setupIsMerged: true }, MERGE, later],
    [{ ...pushed, protect: false }, MERGE, later],
    [{ ...pushed, protection: AFTER.protection.main, openPulls: 'Open pull requests: #1.' }, 'Open pull requests: #1.', MERGE, later],
    [{ current: 'hack-setup', setupIsMerged: true, upToDate: true }, goBack],
    [{ secrets: null }, SET_TOKEN, SET_MAPS_KEY],
    [{ plan: byCommand, secrets: secrets('CLAUDE_CODE_OAUTH_TOKEN', 'MAPS_KEY') }, 'Set FIX_KEY: `gh secret set FIX_KEY`.'],
    [{ plan: byCommand, secrets: secrets('FIX_KEY', 'MAPS_KEY') }],
  ]) assert.deepEqual(nextSteps({ ...done, ...facts }).split('\n'), ['Next steps:', ...steps, EVERYONE]);
});

describe('apply', { concurrency: 4 }, () => {
  test('a clone that cannot take the commit is told what to do', async (t) => {
    const r = await applied(t);
    const no = (reason, command) => stops(r, reason, command, '--push');
    fs.writeFileSync(path.join(r.dir, 'P.md'), PROJECT);
    const outside = ['--repo', 'acme/pantry', '--push', '--project', '../P.md'];
    await refuse(r, 'input files must be inside the clone when using --push', ...outside);
    const shared = 'git init -q shared && cd shared && touch AGENTS.md && git add . && git commit -qm rules && cd .. && git add shared';
    assert.equal(r.sh('sh', ['-c', `${shared} && ln -sf shared/AGENTS.md .`]).code, 0);
    await refuse(r, "fatal: Pathspec 'shared/AGENTS.md' is in submodule 'shared'", '--repo', 'acme/pantry', '--push');

    git(r, 'switch', '-qc', 'feature');
    await no('--push requires branch main or hack-setup; current branch is feature', 'git switch --merge main');
    git(r, 'switch', '-q', '--detach');
    await no('--push requires branch main or hack-setup; current branch is none (detached HEAD)', 'git switch --merge main');
    git(r, 'switch', '-q', 'main');
    commitOnServer(r, 'by somebody else', 'main');
    await no('origin/main has commits you do not have', PULL_MAIN);
    git(r, 'commit', '-q', '--allow-empty', '-m', 'mine');
    await no('local main has commits origin lacks', 'git push origin main');
  });

  test('a folder Tools stops the setup on a Mac, and the command that is named helps, also when git does not know it yet', async (t) => {
    for (const mv of ['git mv', 'mv']) {
      const r = await fresh(t);
      git(r, 'config', 'core.ignorecase', 'true'); // as on every Mac
      git(r, 'rm', '-rq', 'tools');
      put(r, 'Tools/build.py', '');
      if (mv === 'git mv') git(r, 'add', 'Tools');
      const command = `${mv} Tools Tools.tmp && ${mv} Tools.tmp tools`;
      await stops(r, 'Tools and tools are the same on this disk, and git would leave out our files', command, '--push');
      assert.equal(r.sh('sh', ['-c', command]).code, 0);
      const { code, err } = await apply(r, '--push');
      assert.equal(code, 0, err);
    }
  });

  test('a setup that is under way is not started again, and no older plan takes the issues back', async (t) => {
    const r = await applied(t);
    const no = (reason, command) => stops(r, reason, command, '--push');
    const noWay = async (reason, command) => {
      await no(reason, command);
      await stops(r, reason, command);
    };
    git(r, 'push', '-q', 'origin', 'main:hack-setup');
    await no('origin/hack-setup exists without an open pull request', 'git push origin --delete hack-setup');
    worked(r, await apply(r), []);
    r.change((s) => { s.pulls = [SETUP_PULL]; });
    await noWay('the setup pull request #9 is still open', 'git fetch origin hack-setup:hack-setup && git switch --merge hack-setup');
    git(r, 'branch', 'hack-setup');
    await no('the setup pull request #9 is still open', 'git switch --merge hack-setup');
    git(r, 'switch', '-q', 'hack-setup');
    worked(r, await apply(r), []);
    commitOnServer(r, 'by somebody else', 'hack-setup', 'hack-setup');
    await noWay('origin/hack-setup has commits you do not have', 'git pull --no-rebase --autostash origin hack-setup');
    git(r, 'branch', '-qD', 'main');
    await no('local main has no commits', 'git fetch origin main:main');
    for (const branch of ['main', 'hack-setup']) server(r, 'update-ref', '-d', `refs/heads/${branch}`);
    await no('remote is empty but local commits already exist', 'git push -u origin main');
  });

  test('a plan that is older than the one on main stops, and says how to get the newer one', async (t) => {
    const r = await applied(t);
    git(r, 'rm', '-q', 'HACKATHON.md', 'PROJECT.md');
    put(r, 'docs/PROJECT.md', PROJECT);
    fs.symlinkSync('docs/PROJECT.md', path.join(r.clone, 'PROJECT.md')); // the link stays the same when the plan changes
    git(r, 'add', '.');
    git(r, 'commit', '-qm', 'only one file');
    for (const branch of ['feature', 'hack-setup']) git(r, 'branch', branch);
    git(r, 'switch', '-qc', 'newer');
    edit(r, 'PROJECT.md', 'returns pong', 'returns 200');
    put(r, 'HACKATHON.md', EVENT);
    git(r, 'add', '.');
    git(r, 'commit', '-qm', 'the newer plan');
    git(r, 'push', '-q', 'origin', 'newer:main');
    const older = 'this branch is older than HACKATHON.md and docs/PROJECT.md on origin/main';
    for (const [branch, command, ...args] of [['main', PULL_MAIN], ['feature', PULL_MAIN, '--only', 'tasks'], ['hack-setup', WAY_BACK]]) {
      git(r, 'switch', '-q', branch);
      await stops(r, older, command, ...args);
    }
    r.change((s) => { s.pulls = [SETUP_PULL]; });
    await stops(r, older, PULL_MAIN); // hack-setup is still in use
    git(r, 'checkout', '-q', 'newer', '--', 'docs/PROJECT.md', 'HACKATHON.md');
    worked(r, await apply(r), ['PATCH /issues/2']); // the same files as on main, though not committed here
    git(r, 'reset', '-q', '--hard');
    git(r, 'config', 'core.sshCommand', 'false');
    const reason = 'git cannot reach origin, so it is not clear whether this plan is the newest: fatal: Could not read from remote repository.';
    await stops(r, reason, 'git fetch origin main');
    worked(r, await apply(r, '--only', 'tasks'), []); // this changes no issue that is there
  });

  test('a newer plan that conflicts with the one here changes nothing before a person has solved it', async (t) => {
    const r = await applied(t);
    const ben = r.second('lantern-ben');
    edit(ben, 'PROJECT.md', 'returns pong', 'returns 200');
    ben.git('commit', '-qam', 'by Ben');
    ben.git('push', '-q');
    edit(r, 'PROJECT.md', 'returns pong', 'returns 204');
    await stops(r, 'origin/main has commits you do not have', PULL_MAIN, '--push');
    assert.equal(r.sh('sh', ['-c', PULL_MAIN]).code, 0);
    const { code, err } = await apply(r, '--push');
    assert.deepEqual([code, routes(r)], [1, []]);
    assert.match(err, /\n- PROJECT\.md:15: a merge is not finished here/);
    put(r, 'PROJECT.md', PROJECT.replace('returns pong', 'returns 204'));
    await stops(r, 'a merge is not finished in PROJECT.md: keep what is right there', 'git add PROJECT.md', '--push');
    git(r, 'add', 'PROJECT.md');
    worked(r, await apply(r, '--push'), ['PATCH /issues/2', 'POST /pulls'], PULL_REQUEST);
  });

  test('the setup goes to a pull request, and after the merge the same command protects main', async (t) => {
    // The issues are there, the files not yet: nobody committed the two input files. An older hack-setup has a commit of its own.
    // Git ignores some of our files here (GitHub's own .gitignore for Python does), and the disk cannot mark a program.
    const fail = [{ method: 'POST', match: 'pulls$', status: 502, message: 'try later', times: 1 }];
    const r = await applied(t, { ...UNPROTECTED, fail });
    const ignored = `${fs.readFileSync(path.join(r.clone, '.gitignore'), 'utf8')}lib/\nMANIFEST\nCLAUDE.local.md\n`;
    git(r, 'config', 'core.ignorecase', 'true');
    git(r, 'config', 'core.fileMode', 'false');
    git(r, 'rm', '-rq', '.');
    put(r, 'README.md', '# ping\n');
    put(r, '.gitignore', ignored);
    put(r, 'docs/AGENTS.md', '# Ours\n');
    fs.symlinkSync('docs/AGENTS.md', path.join(r.clone, 'AGENTS.md')); // git stores only the link
    put(r, 'CLAUDE.local.md', 'only for me\n');
    fs.symlinkSync('CLAUDE.local.md', path.join(r.clone, 'CLAUDE.md'));
    git(r, 'add', '.');
    git(r, 'commit', '-qm', 'readme');
    git(r, 'push', '-q', 'origin', 'main');
    git(r, 'switch', '-qc', 'hack-setup');
    git(r, 'commit', '-q', '--allow-empty', '-m', 'own work');
    const older = `hack-setup-${git(r, 'rev-parse', '--short=7', 'HEAD')}`;
    git(r, 'switch', '-q', 'main');
    put(r, 'PROJECT.md', PROJECT);
    put(r, 'HACKATHON.md', EVENT);
    put(r, 'notes.txt', 'staged\n');
    git(r, 'add', 'notes.txt');
    put(r, 'README.md', 'not staged\n');
    put(r, 'idea.txt', 'not known to git\n');

    const stopped = await apply(r, '--push');
    const reason = 'gh api -X POST repos/acme/pantry/pulls --input - failed: gh: try later (HTTP 502)';
    assert.deepEqual([stopped.code, stopped.err], [1, `hack-setup: ${reason}\n${PART_OF_IT}\n`], 'the branch is pushed already');
    const shown = stopped.out.split('\n');
    const push = `${PULL_REQUEST}, with what you have staged: notes.txt`;
    for (const line of [push, `renamed existing hack-setup to ${older}; nothing was lost`]) assert.ok(shown.includes(line), stopped.out);

    const a = await apply(r, '--push');
    const settings = `${PROTECT}, after the setup pull request is merged; delete branches after a merge`;
    worked(r, a, ['POST /pulls', 'PATCH /'], settings, PULL_REQUEST, MERGE, LATER_AND_RUN);
    assert.deepEqual(warnings(a), [WAITS]);
    const request = { title: 'Set up hack-setup', head: 'hack-setup', base: 'main', body: 'Set up the team repository with hack-setup.' };
    assert.deepEqual(writes(r)[0].body, request);
    const pushed = server(r, 'diff', '--name-only', 'main', 'hack-setup').split('\n');
    const setup = ['PROJECT.md', 'HACKATHON.md', '.hack/manifest', 'tools/lib/hack-common.sh', '.github/workflows/hack-ci.yml', 'notes.txt',
      'docs/AGENTS.md'];
    assert.deepEqual(setup.filter((file) => !pushed.includes(file)), []);
    assert.ok(!pushed.includes('CLAUDE.local.md'), 'git ignores it, so it is private');
    assert.match(server(r, 'ls-tree', 'hack-setup', 'tools/task'), /^100755 /);
    assert.equal(git(r, 'status', '--porcelain'), ' M README.md\n?? idea.txt', 'only what is staged goes along');
    assert.equal(git(r, 'log', '-1', '--format=%s', older), 'own work');
    worked(r, await apply(r, '--push'), [], PULL_REQUEST, MERGE, LATER_AND_RUN); // the open pull request is used again

    commitOnServer(r, 'Set up hack-setup (#4)', 'hack-setup');
    server(r, 'update-ref', '-d', 'refs/heads/hack-setup');
    const openPull = { ...PULL, number: 9, head: { ...PULL.head, ref: 'feature' } }; // of the team, named only before the first setup
    r.change((s) => { s.pulls = [{ ...s.pulls[0], state: 'closed', merged: true }, openPull]; });
    const ben = r.second('lantern-ben');
    fs.appendFileSync(path.join(ben.clone, '.gitignore'), 'notes/\n'); // a teammate changes one of the files before the second run
    ben.git('commit', '-qam', 'ignore notes');
    ben.git('push', '-q');
    worked(r, await apply(r, '--push'), ['PUT /branches/main/protection'], UP_TO_DATE, GO_BACK);

    // Whoever stays on hack-setup cannot start a second pull request there: it would conflict in every file.
    fs.rmSync(path.join(r.clone, 'tools/task'));
    await stops(r, 'the setup pull request is merged, and hack-setup lacks the newest commits of main', WAY_BACK, '--push');
    git(r, 'restore', 'tools/task');
    edit(r, 'PROJECT.md', 'returns pong', 'returns 200');
    await stops(r, 'this branch is older than PROJECT.md on origin/main', WAY_BACK, '--push');
    assert.equal(r.sh('sh', ['-c', WAY_BACK]).code, 0);
    assert.equal(git(r, 'status', '--porcelain'), ' M PROJECT.md\n M README.md\n?? idea.txt', 'what is edited comes along');

    git(r, 'restore', 'PROJECT.md');
    git(r, 'mv', 'notes.txt', 'later.txt'); // staged, but no reason for a push
    const b = await apply(r, '--push');
    worked(r, b, [], UP_TO_DATE, PROTECTED, 'Created 0, reused 3, updated 0.');
    assert.doesNotMatch(b.out, /pull request|Go back/);
    assert.equal(git(r, 'status', '--porcelain', '--branch'), '## main...origin/main\n M README.md\nR  notes.txt -> later.txt\n?? idea.txt');

    edit(r, 'PROJECT.md', 'returns pong', 'returns 200');
    worked(r, await apply(r, '--push'), ['PATCH /issues/2', 'POST /pulls'], `${PULL_REQUEST}, with what you have staged: later.txt, notes.txt`);
    assert.equal(server(r, 'diff', '--name-only', '--no-renames', 'main', 'hack-setup'), 'PROJECT.md\nlater.txt\nnotes.txt');
  });

  test('a first run creates everything, the next one protects what was committed by hand, and then nothing changes', async (t) => {
    const everybody = [{ login: 'Lantern-Ada' }, { login: 'lantern-ben' }];
    const r = await fresh(t, { project: BIG_PROJECT, event: BIG_EVENT, state: { collaborators: everybody, labels: [{ name: 'Task' }] } });
    const a = await apply(r);
    assert.equal(a.out, `Repository: acme/pantry
Issues: 5 new or changed
${PROTECT}, after the setup pull request is merged; delete branches after a merge
Push: nothing (no --push)

Created 20, reused 0, updated 2.
  update    .hack/config
warning: ${WAITS}

Next steps:
${NOT_ON_MAIN}
${SET_TOKEN}
${SET_MAPS_KEY}
${EVERYONE}
Message board: issue #1.
`);
    assert.deepEqual([a.code, a.err], [0, '']);
    const { issues, milestones } = r.read();
    assert.deepEqual(issues.map((i) => [i.title, names(i.labels), i.milestone?.title, i.assignees.map((p) => p.login).join(' ')]), [
      ['Message Board', 'board', undefined, ''],
      ['Prereq: Maps API access and secrets', 'prereq phase:0', 'Phase 0: Prerequisites', 'lantern-ben'],
      // GitHub keeps the spelling of a label that was there before.
      ['REQ-2: Show map', 'Task area:web phase:1 blocked', 'Phase 1: Build', ''],
      ['REQ-1: Ping endpoint', 'Task area:api phase:1 blocked', 'Phase 1: Build', ''],
      ['Final: README architecture diagram', 'Task final area:docs phase:2 blocked', 'Phase 2: Final docs and submission', ''],
    ]);
    assert.equal(issues[0].pinned, true);
    assert.match(issues[1].body, /\n## Unblocks\n- #3 REQ-2: Show map\n/);
    assert.match(issues[3].body, /\n## Depends on\n- #3 REQ-2: Show map/);
    for (const i of issues) assert.doesNotMatch(i.body.replace(/<!--.*?-->/g, ''), /(task|prereq|final):[a-zA-Z]/);
    assert.equal(milestones[1].due_on, '2099-03-14T12:00:00Z', 'the day as it is written, not the day in UTC');
    // AGENTS.md comes from another clone in here: only the link can be on main.
    assert.equal(r.sh('sh', ['-c', 'git init -q shared && mv AGENTS.md shared && ln -s shared/AGENTS.md .']).code, 0);
    git(r, 'rm', '-q', '--cached', 'HACKATHON.md'); // forgotten in the commit, and ci works without it
    commitByHand(r);
    const b = await apply(r);
    worked(r, b, ['PUT /branches/main/protection'], 'Issues: 0 new or changed', PROTECT, 'Created 0, reused 5, updated 1.', NOT_ON_MAIN);
    git(r, 'add', 'HACKATHON.md');
    commitByHand(r);
    const c = await apply(r);
    worked(r, c, [], PROTECTED, 'Created 0, reused 5, updated 0.');
    assert.doesNotMatch(c.out, /as it is here/);
  });

  test('a setup on main that lacks something gets no protection before --push has completed it', async (t) => {
    const r = await applied(t, UNPROTECTED);
    git(r, 'config', 'core.fileMode', 'false'); // this disk cannot mark a program, so git takes them for texts
    git(r, 'update-index', '--chmod=-x', 'tools/test');
    commitByHand(r);
    const a = await apply(r);
    worked(r, a, ['PATCH /'], `${PROTECT}, after the setup pull request is merged; delete branches after a merge`, NOT_ON_MAIN);
    assert.deepEqual(warnings(a), [WAITS]);
    worked(r, await apply(r, '--push'), ['POST /pulls', 'PUT /branches/main/protection'], PULL_REQUEST, MERGE, LATER);
    assert.match(server(r, 'ls-tree', 'hack-setup', 'tools/test'), /^100755 /);
  });

  test('before the first setup the question names the open work that the bots and the agents would take over', async (t) => {
    const pull = (number, more) => ({ ...PULL, number, head: { ...PULL.head, ref: `old-${number}` }, ...more });
    const others = [
      pull(41, { draft: true }), pull(42, { base: { ref: 'next' } }), pull(43, { head: { ref: 'theirs', repo: { full_name: 'ben/pantry' } } }),
      { ...SETUP_PULL, number: 44 },
    ];
    const pulls = [...Array.from({ length: 12 }, (_, i) => pull(i + 21)), ...others];
    const byAda = { title: 'REQ-1: Ping endpoint', body: '', user: { login: 'lantern-ada' }, assignees: [] }; // a task has this title too
    const issue = (number, state, name) => ({ ...byAda, number, state, labels: [{ name }] });
    const issues = [issue(2, 'open', 'task'), issue(3, 'open', 'prereq'), issue(4, 'closed', 'task'), issue(5, 'open', 'bug')];
    const r = await fresh(t, { state: { pulls, issues, nextIssue: 45 } });
    git(r, 'rm', '-q', '.github/workflows/hack-ci.yml');
    git(r, 'commit', '-qm', 'no setup yet');
    git(r, 'push', '-q', 'origin', 'main');
    const openPulls = 'Open pull requests: #21, #22, #23, #24, #25, #26, #27, #28, #29, #30 and 2 more. '
      + 'After the merge of the setup the bots test, review, fix and merge them. Put the label pause on those that have to wait.';
    const openTasks = 'Open issues with the label task or prereq: #2, #3. Agents will take them as work. Take the label off where that is wrong.';
    const asked = await hack(r, ['apply', '--repo', 'acme/pantry']);
    assert.deepEqual([asked.code, routes(r), asked.out.split('\n').slice(4)], [1, [], [openPulls, openTasks, '']]);
    git(r, 'config', 'core.sshCommand', 'false'); // without a network there is no newer plan to fear yet
    const { code, out } = await apply(r);
    assert.deepEqual([code, out.split('\n').filter((line) => line.startsWith('Open '))], [0, [openPulls, openTasks, openPulls]]);
    assert.deepEqual(r.read().issues.map((i) => i.number), [2, 3, 4, 5, 45, 46, 47], 'ours are new, beside those written by hand');
  });

  test('changes of the plan go to the issue, changes of the people stay', async (t) => {
    const r = await applied(t);
    r.change((s) => {
      s.issues[0].milestone = s.milestones[0];
      s.issues[1].body = s.issues[1].body.replace(/\n/g, '\r\n'); // the web editor saves it like this
      s.issues[2].labels = [{ name: 'Mine' }, ...s.issues[2].labels.filter((l) => l.name !== 'blocked')];
    });
    worked(r, await apply(r), [], 'Issues: 0 new or changed', 'Created 0, reused 3, updated 0.');
    r.change((s) => {
      s.issues[1].milestone = null;
      s.issues[2].labels = s.issues[2].labels.filter((l) => l.name !== 'phase:2');
    });
    worked(r, await apply(r), ['PATCH /issues/2', 'PATCH /issues/3'], 'Issues: 2 new or changed', 'Created 0, reused 3, updated 2.');
    edit(r, 'PROJECT.md', 'REQ-1: Ping endpoint', 'REQ-1: Pong endpoint');
    edit(r, 'PROJECT.md', 'returns pong', 'returns 200');
    worked(r, await apply(r), ['PATCH /issues/2', 'PATCH /issues/3']);
    const [, task, final] = r.read().issues;
    assert.deepEqual([task.title, task.milestone.title], ['REQ-1: Pong endpoint', 'Phase 1: Build']);
    assert.match(task.body, /\nPOST \/ping returns 200\n/);
    assert.match(final.body, /\n- #2 REQ-1: Pong endpoint\n/);
    assert.equal(names(final.labels), 'Mine task final area:docs phase:2');
  });

  test('issues that are closed, claimed or edited by hand are listed, never changed', async (t) => {
    const r = await applied(t);
    const gone = (number, state) => ({
      ...AFTER.issues[1], number, state, title: `REQ-${number}: Gone`, body: `<!-- hack-setup:key=task:REQ-${number} -->`,
      created_at: '2020-01-01T00:00:00Z',
    });
    r.change((s) => {
      s.issues[0].body += '\nSee you at nine.';
      s.issues[1].state = 'closed';
      s.issues[2].assignees = [{ login: 'lantern-ada' }];
      s.issues.push(gone(7, 'open'), gone(8, 'closed'), { ...gone(9, 'open'), body: null });
    });
    assert.deepEqual(warnings(await apply(r)), ['no longer in PROJECT.md: #7 REQ-7: Gone'], 'the plan has nothing new for the first three');
    edit(r, 'PROJECT.md', '# Project: Ping', '# Project: Pong');
    edit(r, 'PROJECT.md', 'REQ-1: Ping endpoint', 'REQ-1: Pong endpoint');
    const all = [
      'changed in PROJECT.md but edited by hand: #1 Message Board',
      'changed in PROJECT.md but closed: #2 REQ-1: Ping endpoint',
      'changed in PROJECT.md but claimed: #3 Final: README architecture diagram',
      'no longer in PROJECT.md: #7 REQ-7: Gone',
    ];
    const b = await apply(r);
    worked(r, b, [], 'Issues: 0 new or changed');
    assert.deepEqual(warnings(b), all);
    r.change((s) => {
      s.issues[0].body = '<!-- hack-setup:key=board -->\nWritten by version 0.1.0, without a hash.';
      s.issues[2].assignees = [];
      s.issues[2].labels.push({ name: 'in-progress' });
      s.issues.push({ ...s.issues[0], number: 10, created_at: '2099-01-01T00:00:00Z' });
    });
    const c = await apply(r);
    worked(r, c, [], 'Message board: issue #10.'); // of two issues with the same key the newest counts
    const [, closed, claimed, dropped] = all;
    const old = '1 issue from hack-setup 0.1.0 keeps its text: #10';
    assert.deepEqual(warnings(c), [closed, claimed, old, 'no longer in PROJECT.md: #1 Message Board', dropped]);
  });

  test('an issue of a stranger never counts as ours, and is named', async (t) => {
    const r = await applied(t);
    const [board, task] = AFTER.issues;
    const late = { user: { login: 'mallory' }, created_at: '2099-01-01T00:00:00Z' };
    r.change((s) => {
      s.issues.push({ ...board, ...late, number: 10 }, { ...task, ...late, number: 11 }, { ...task, ...late, number: 12, state: 'closed' });
      s.issues.push({ ...board, number: 13, labels: [{ name: 'bug' }] }); // our key in an issue of the team that has no label of ours
    });
    const res = await apply(r);
    worked(r, res, [], 'Issues: 0 new or changed', 'Message board: issue #1.');
    assert.deepEqual(warnings(res).sort(), [
      '#10 has the label board but was opened by @mallory, who is not in the team. Take the label off if nobody of you set it.',
      '#11 has the label task but was opened by @mallory, who is not in the team. '
        + 'Agents will take it as work: take the label off if nobody of you set it.',
    ]);
  });

  test('a task keeps its issue when lines of its list come, go, move or change', async (t) => {
    const r = await fresh(t);
    const line = (title) => `  - ${title} | files: api/${title[0]}${title.length}/\n`;
    // The tasks of the plan, the issue that each one has after the run, the issues finished before it, and those it names as dropped.
    for (const [titles, numbers, finished, ...gone] of [
      [['One', 'Two', 'Three'], [2, 3, 4], []],
      [['Zero', 'One', 'Two', 'Three'], [6, 2, 3, 4], []],
      [['Zero', 'Three', 'Two'], [6, 4, 3], [], '#2 REQ-1: One'],
      [['Zero', 'Three', 'Two, but better', 'Zero', 'One'], [6, 4, 3, 7, 2], []],
      [['Zero', 'Three', 'One', 'Four'], [6, 4, 2, 8], [3, 7]], // finished lines are gone, and new work is in the place of #7
      [['Zero', 'Three, reworded', 'One', 'Four'], [6, 9, 2, 8], [4]], // nobody can tell this from new work
    ]) {
      r.change(({ issues = [] }) => {
        for (const issue of issues) {
          if (issue.number === 2) issue.assignees = [{ login: 'lantern-ada' }]; // claimed as soon as it is there
          if (finished.includes(issue.number)) issue.state = 'closed';
        }
      });
      put(r, 'PROJECT.md', `${PROJECT}- Tasks:\n${titles.map(line).join('')}`);
      const { code, out } = await apply(r, '--no-protect');
      assert.equal(code, 0, out);
      const { issues } = r.read();
      const inOrder = issues.find((issue) => issue.number === 5).body.match(/#\d+ REQ-1: .*/g); // the final task waits for all of them
      assert.deepEqual(inOrder, titles.map((title, i) => `#${numbers[i]} REQ-1: ${title}`));
      assert.deepEqual(warnings({ out }), gone.map((text) => `no longer in PROJECT.md: ${text}`));
      worked(r, await apply(r, '--no-protect'), []);
    }
  });

  test('after an upgrade from 0.1.0 one run opens the pull request and protects main, and the old issues keep their text', async (t) => {
    const r = await applied(t, { protection: { main: { required_status_checks: { strict: true, checks: [check('ci', 15368)] } } } });
    r.change((s) => {
      for (const issue of s.issues) issue.body = issue.body.replace(/\n<!-- hack-setup:hash=.*/, '');
      s.issues[2].state = 'closed';
    });
    put(r, '.hack/manifest', `${FILES['.hack/manifest'].replace(/^\w+ {2}/gm, '')}devlog/README.md\n`); // that version noted no checksums either
    edit(r, '.hack/config', 'REQUIRED_CHECK=ci', 'REQUIRED_CHECK=gate'); // by the team or version 0.1.0; main does not require gate
    put(r, 'devlog/README.md', 'the same\n');
    git(r, 'add', '.');
    git(r, 'commit', '-qm', 'as version 0.1.0 left it');
    git(r, 'push', '-q', 'origin', 'main');
    edit(r, 'PROJECT.md', 'returns pong', 'returns 200');
    const a = await apply(r, '--push');
    worked(r, a, ['POST /pulls', 'PUT /branches/main/protection'], 'Issues: 0 new or changed', PROTECT, PULL_REQUEST, MERGE, LATER);
    assert.deepEqual(warnings(a), [
      '2 issues from hack-setup 0.1.0 keep their text: #1, #2',
      'version 0.1.0 noted no checksums, so these files were replaced or deleted even if your team had changed them: .hack/config, '
        + 'devlog/README.md. Read the pull request before you merge it',
      `${STRICT}; until the setup pull request is merged, put the label pause on the board issue`,
    ]);
  });

  test('milestones follow the deadlines of the plan, and without one they keep what a person wrote', async (t) => {
    const r = await applied(t);
    const byAda = { description: 'Slides by noon. Due Friday.', due_on: '2099-04-01T07:00:00Z' };
    r.change((s) => { Object.assign(s.milestones[1], byAda); });
    worked(r, await apply(r), []);
    put(r, 'HACKATHON.md', EVENT + DEADLINE);
    worked(r, await apply(r), ['PATCH /milestones/2'], 'Created 0, reused 3, updated 1.');
    assert.deepEqual(writes(r)[0].body, { description: 'Due 2099-03-14T22:00:00-04:00.', due_on: '2099-03-14T12:00:00Z' });
    r.change((s) => { s.milestones[1].due_on = '2099-03-14T07:00:00Z'; }); // GitHub stores only the day
    worked(r, await apply(r), []);
    put(r, 'HACKATHON.md', EVENT);
    worked(r, await apply(r), ['PATCH /milestones/2']);
    assert.deepEqual(writes(r)[0].body, { description: '', due_on: null });
  });

  test('protection keeps what the repository has and adds what the pipeline needs', async (t) => {
    const people = { users: [{ login: 'lantern-ada' }], teams: [{ slug: 'core' }], apps: [{ slug: 'bot' }] };
    const branch = 'release/2.x'; // a default branch may have a slash
    const r = await applied(t, { repo: { full_name: 'acme/pantry', default_branch: branch, delete_branch_on_merge: true }, protection: { [branch]: {
      required_status_checks: { strict: true, checks: [check('lint', 7), check('gate', 15368), check('ci', null)] },
      required_pull_request_reviews: { required_approving_review_count: 2, require_code_owner_reviews: true, dismissal_restrictions: people },
      restrictions: people,
      required_linear_history: { enabled: true },
      allow_deletions: { enabled: true },
    } } });
    put(r, 'HACKATHON.md', `${EVENT}\n## Automation\n\n- Required check: gate\n`);
    git(r, 'push', '-q', 'origin', `main:${branch}`);
    const early = await apply(r);
    worked(r, early, []); // the pipeline on the server does not report the check gate yet
    const old = `${branch} still requires the check ci, and after this change hack-setup no longer reports it: take it off in the branch protection`;
    assert.deepEqual(warnings(early), [old, WAITS]);
    git(r, 'commit', '-qam', 'another check');
    git(r, 'push', '-q', 'origin', `main:${branch}`);
    const a = await apply(r);
    worked(r, a, ['PUT /branches/release%2F2.x/protection'], PROTECT.replace('main', branch).replace('check ci', 'check gate'));
    assert.deepEqual(warnings(a), [
      'the bot can merge only after a person approved',
      'branch pushes are restricted by existing protection',
      STRICT,
    ]);
    const logins = { users: ['lantern-ada'], teams: ['core'], apps: ['bot'] };
    const { required_pull_request_reviews: reviews, ...rest } = writes(r)[0].body;
    assert.deepEqual(reviews, {
      required_approving_review_count: 2, require_code_owner_reviews: true, dismissal_restrictions: logins,
      dismiss_stale_reviews: false, require_last_push_approval: false,
    });
    assert.deepEqual(rest, {
      required_status_checks: { strict: false, checks: [check('lint', 7), check('ci', -1), check('gate', -1)] },
      restrictions: logins,
      enforce_admins: true, required_conversation_resolution: true, required_linear_history: true,
      allow_force_pushes: false, allow_deletions: false, block_creations: false, lock_branch: false, allow_fork_syncing: false,
    });
    r.change((s) => { s.repo.delete_branch_on_merge = false; });
    worked(r, await apply(r), ['PATCH /'], `${PROTECTED.replace('main', branch)}; delete branches after a merge`);
  });

  test('without the right to see or change something apply warns and goes on', async (t) => {
    const no = { status: 403, message: 'Upgrade to GitHub Pro' };
    const fail = [{ ...no, match: 'main/protection' }, { ...no, match: 'repos/acme/pantry$', method: 'PATCH' }, { ...no, match: 'actions/secrets' }];
    const r = await applied(t, { ...UNPROTECTED, fail });
    const a = await apply(r);
    worked(r, a, ['PATCH /', 'PUT /branches/main/protection'], SET_TOKEN);
    assert.deepEqual(warnings(a), [
      'could not update repository settings: gh api -X PATCH repos/acme/pantry --input - failed: gh: Upgrade to GitHub Pro (HTTP 403)',
      'branch protection could not be set (needs admin rights; private repositories need a paid plan): nobody is blocked from '
        + 'pushing directly to main. Make the repository public, upgrade the plan, or accept the limitation.',
    ]);
    r.change((s) => { s.fail = [{ match: 'main/protection', method: 'PUT', status: 500, message: 'oops' }]; });
    const b = await apply(r);
    const oops = 'gh api -X PUT repos/acme/pantry/branches/main/protection --input - failed: gh: oops (HTTP 500)';
    assert.deepEqual([b.code, b.err], [1, `hack-setup: ${oops}\n${PART_OF_IT}\n`]);
  });

  test('after a failure the same command goes on where it stopped', async (t) => {
    const busy = { method: 'POST', status: 403, message: 'slow down', times: 1 };
    const fail = [{ ...busy, match: 'milestones$' }, { ...busy, match: 'issues$' }, { ...busy, match: 'graphql', method: undefined }];
    const r = await fresh(t, { state: { labels: AFTER.labels, fail } });
    const failed = (what) => `hack-setup: gh api -X POST repos/acme/pantry/${what} --input - failed: gh: slow down (HTTP 403)\n`;
    const a = await apply(r, '--no-protect');
    assert.deepEqual([a.code, a.err], [1, failed('milestones')], 'nothing was written, so nothing is on GitHub');
    const b = await apply(r, '--no-protect');
    assert.deepEqual([b.code, b.err], [1, `${failed('issues')}${PART_OF_IT}\n`]);
    const c = await apply(r, '--no-protect', '--push');
    const written = ['POST /issues', 'POST /issues', 'POST /issues', 'POST /pulls'];
    worked(r, c, written, 'Settings: branch protection is not touched (--no-protect)', PULL_REQUEST, 'Created 3, reused 0, updated 1.');
    const pin = 'gh api graphql -f query=mutation($id:ID!){pinIssue(input:{issueId:$id}){issue{number}}} -f id=I_2';
    assert.deepEqual(warnings(c), [`could not pin the board issue: ${pin} failed: gh: slow down (HTTP 403)`]);
  });

  test('an unknown login stops everything, a person from outside gets an invitation command', async (t) => {
    const r = await fresh(t, { project: BIG_PROJECT, event: BIG_EVENT, state: { labels: AFTER.labels, users: { 'lantern-ada': {} } } });
    await refuse(r, 'unknown GitHub login(s): @lantern-ben; nothing changed', '--repo', 'acme/pantry');
    r.change((s) => { delete s.users; });
    const res = await apply(r, '--only', 'tasks');
    const invite = '@lantern-ben is not a collaborator; invite with: gh api -X PUT repos/acme/pantry/collaborators/lantern-ben';
    assert.deepEqual(warnings(res), [invite]);
    assert.deepEqual(r.read().issues[0].assignees, []);
    r.change((s) => { s.issues[0].user = { login: 'Lantern-Ben' }; }); // what a person of the team opened is no issue of a stranger
    const again = await apply(r, '--only', 'tasks');
    worked(r, again, [], 'Created 0, reused 4, updated 0.');
    assert.deepEqual(warnings(again), [invite]);
  });

  test('a wrong option or target is refused', async (t) => {
    const r = await applied(t);
    const clone = fs.realpathSync(r.clone);
    const repo = ['--repo', 'acme/pantry'];
    await refuse(r, 'unknown option --projekt; see --help', '--projekt', 'P.md');
    await refuse(r, '--yes takes no value', ...repo, '--yes=false');
    await refuse(r, '--repo requires a value', '--repo', '--push');
    await refuse(r, 'apply needs an explicit target: --repo owner/name');
    await refuse(r, 'apply needs an explicit target: --repo owner/name', '--repo', 'pantry');
    await refuse(r, `${clone} is a clone of acme/pantry, not acme/other; nothing changed`, '--repo', 'acme/other');
    await refuse(r, '--only takes only the word tasks', ...repo, '--only', 'issues');
    await refuse(r, '--only tasks writes no files, so there is nothing to push; leave out --push', ...repo, '--only', 'tasks', '--push');
    git(r, 'remote', 'remove', 'origin');
    await refuse(r, `${clone} is not a git clone with an origin remote; pass --dir <path to your clone of acme/pantry>`, ...repo);
    edit(r, 'PROJECT.md', '- Acceptance: POST /ping returns pong\n', '');
    await refuse(r, 'the plan has errors; run npx team-repo-setup plan and fix them first:\n- PROJECT.md:11: REQ-1: no Acceptance check', ...repo);
  });

  test('without --yes only the name of the repository is a yes', async (t) => {
    const r = await applied(t);
    edit(r, 'PROJECT.md', 'returns pong', 'returns 200');
    const terminal = path.join(r.dir, 'terminal.cjs');
    fs.writeFileSync(terminal, 'process.stdin.isTTY = true;\n');
    const ask = (input, node = ['-r', terminal]) => hack(r, ['apply', '--repo', 'acme/pantry'], { input, node });
    const piped = await ask('acme/pantry\n', []);
    assert.equal(piped.err, 'hack-setup: apply needs confirmation: show the plan to the user; after their yes run the same command with --yes\n');
    const no = await ask('yes\n');
    assert.equal(no.err, 'hack-setup: confirmation did not match; nothing changed\n');
    assert.deepEqual([piped.code, no.code, routes(r)], [1, 1, []]);
    const yes = await ask('Acme/Pantry \n');
    assert.match(yes.out, /^Type acme\/pantry to continue: /m);
    worked(r, yes, ['PATCH /issues/2'], 'Created 0, reused 3, updated 1.');
  });

  test('--only tasks creates what is missing and changes only the issues that wait for it', async (t) => {
    const r = await applied(t, { protection: {} });
    fs.rmSync(path.join(r.clone, 'tools/task'));
    put(r, 'HACKATHON.md', EVENT + DEADLINE);
    put(r, 'PROJECT.md', `${PROJECT.replace('returns pong', 'returns 200')}${SECOND_TASK}`);
    const res = await apply(r, '--only', 'tasks');
    worked(r, res, ['POST /issues', 'PATCH /issues/3']);
    assert.equal(res.out, 'Repository: acme/pantry\nIssues: 2 new or changed\n\nCreated 1, reused 2, updated 1.\n');
    assert.match(r.read().issues[2].body, /\n- #2 REQ-1: Ping endpoint\n- #4 REQ-2: Show map\n/);
    assert.equal(git(r, 'status', '--porcelain'), ' M HACKATHON.md\n M PROJECT.md\n D tools/task');
    worked(r, await apply(r, '--only', 'tasks'), []);
  });

  test('files of other people and files edited by hand stay, unless --force', async (t) => {
    const r = await applied(t);
    forget(r, TEMPLATE);
    put(r, TEMPLATE, 'somebody else wrote this\n');
    put(r, 'tools/board', 'edited by hand\n');
    const a = await apply(r);
    worked(r, a, [], '  kept      tools/board', `  conflict  ${TEMPLATE}`);
    assert.deepEqual(warnings(a), [`${TEMPLATE} exists and was not written by hack-setup; left unchanged (use --force to overwrite)`]);
    assert.equal(git(r, 'status', '--porcelain'), ` M ${TEMPLATE}\n M .hack/manifest\n M tools/board`);

    // With a file of somebody else in tools/ the pipeline could not work, so nothing is started.
    forget(r, 'tools/test');
    put(r, 'tools/test', 'echo our own tests\n');
    const taken = 'the setup needs these names, but your files are there: tools/test; nothing changed. '
      + 'Move yours away, or run again with --force to replace them';
    await refuse(r, taken, '--repo', 'acme/pantry');
    const replaced = ['tools/board', 'tools/test', TEMPLATE].map((file) => `  update    ${file}`);
    worked(r, await apply(r, '--force', '--push'), [], ...replaced, 'Created 0, reused 3, updated 0.');
    assert.equal(git(r, 'status', '--porcelain', '--branch'), '## main...origin/main', 'the server has these files: nothing to push');

    fs.rmSync(path.join(r.clone, 'AGENTS.md'));
    fs.symlinkSync('../elsewhere.md', path.join(r.clone, 'AGENTS.md'));
    const link = 'the link AGENTS.md stands in the way; nothing changed. Remove it, then run the same command again';
    await refuse(r, link, '--repo', 'acme/pantry', '--force');
  });

  test('an empty repository gets its first commit on main and protection in the same run', async (t) => {
    const r = await applied(t, { protection: {} });
    server(r, 'update-ref', '-d', 'refs/heads/main');
    fs.rmSync(path.join(r.clone, '.git'), { recursive: true });
    git(r, 'init', '-q', '-b', 'master');
    git(r, 'remote', 'add', 'origin', 'https://example.invalid/acme/pantry.git');
    git(r, 'remote', 'set-url', '--push', 'origin', 'git@github.com:acme/pantry.git');
    fs.renameSync(path.join(r.clone, 'HACKATHON.md'), path.join(r.dir, 'event.md')); // git takes nothing from outside
    fs.symlinkSync('../event.md', path.join(r.clone, 'HACKATHON.md'));
    const staged = [...'abcdefghijkl'].map((letter) => `drafts/by Zoë ${letter}.md`);
    for (const file of staged) put(r, file, 'a draft\n');
    git(r, 'add', 'drafts');
    const push = `Push: first commit on main, with what you have staged: ${staged.slice(0, 10).join(', ')} and 2 more`;
    worked(r, await apply(r, '--push'), ['PUT /branches/main/protection'], PROTECT, push, 'Created 0, reused 3, updated 2.');
    assert.equal(server(r, 'log', '--all', '--format=%D: %s'), 'HEAD -> main: chore: set up hack-setup');
    assert.equal(git(r, 'status', '--porcelain', '--branch'), '## main...origin/main');
  });

  test('only files of the setup are deleted and pushed, and the reason of a commit hook is shown', async (t) => {
    const r = await applied(t);
    const owned = (file) => `\n${createHash('sha256').update('old\n').digest('hex').slice(0, 12)}  ${file}`;
    put(r, 'src/app.js', 'old\n');
    put(r, '.github/hack/old.sh', 'old\n');
    edit(r, '.hack/manifest', '\n', `${owned('src/app.js')}\n`);
    git(r, 'add', '.');
    git(r, 'commit', '-qm', 'more files');
    git(r, 'push', '-q', 'origin', 'main');
    worked(r, await apply(r, '--push'), [], UP_TO_DATE, '  skip      src/app.js');

    put(r, 'src/app.js', 'half done\n');
    put(r, TEMPLATE, 'somebody else wrote this\n');
    put(r, '.github/hack/not-committed.sh', 'old\n');
    forget(r, TEMPLATE);
    edit(r, '.hack/manifest', '\n', `${owned('src/app.js')}${owned('.github/hack/old.sh')}${owned('.github/hack/not-committed.sh')}\n`);
    const deleted = ['  delete    .github/hack/old.sh', '  delete    .github/hack/not-committed.sh'];
    worked(r, await apply(r, '--push'), ['POST /pulls'], ...deleted, '  skip      src/app.js', `  conflict  ${TEMPLATE}`);
    assert.equal(server(r, 'diff', '--name-status', 'main', 'hack-setup'), 'D\t.github/hack/old.sh\nM\t.hack/manifest');
    assert.equal(git(r, 'status', '--porcelain'), ` M ${TEMPLATE}\n M src/app.js`);

    edit(r, 'PROJECT.md', 'returns pong', 'returns 200');
    const failWith = async (hook, text) => {
      fs.mkdirSync(path.dirname(hook), { recursive: true });
      fs.writeFileSync(hook, `#!/bin/sh\necho '${text}'\nexit 1\n`, { mode: 0o755 });
      const res = await apply(r, '--push');
      assert.deepEqual([res.code, res.out.includes('Next steps')], [1, false]);
      fs.rmSync(hook);
      return res.err;
    };
    assert.equal(await failWith(path.join(r.clone, '.git/hooks/pre-commit'), 'lint: 3 problems'), `hack-setup: lint: 3 problems\n${PART_OF_IT}\n`);
    const refused = 'refusing to allow an OAuth App to create or update workflow `.github/workflows/hack-ci.yml` without `workflow` scope';
    const help = '\nRun: gh auth refresh -h github.com -s workflow, then the same command again\n';
    const shown = await failWith(path.join(r.bare, 'hooks/pre-receive'), refused);
    assert.deepEqual([shown.includes(refused), shown.endsWith(help)], [true, true], shown);
  });
});
