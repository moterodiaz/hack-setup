// tools/task and tools/wt against the pretend GitHub in test/stub/gh. You are lantern-ada unless a test says otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo } from './helpers.mjs';

const lines = text => text.trimEnd().split('\n');
const named = names => names.map(name => ({ name }));
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;

// Issues as hack-setup writes them.
function task({ files = ['web/login.ts'], area = 'web', phase = 1, labels = [], owners = [], waitsFor = [], ...rest } = {}) {
  const body = `## Files\n${files.map(f => `- \`${f}\`\n`).join('')}\n## Depends on\n${waitsFor.map(n => `- #${n}\n`).join('')}`;
  const assignees = owners.map(login => ({ login }));
  return { title: 'Fix login', labels: named(['task', ...labels, `area:${area}`, `phase:${phase}`]), assignees, body, ...rest };
}
const claimedBy = (login, fields) => task({ labels: ['in-progress'], owners: [login], ...fields });
const prereq = key => ({ title: `Set up ${key}`, labels: named(['prereq']), body: `<!-- hack-setup:key=prereq:${key} -->\n` });

// A repository with the message board as issue 1 and the given issues from number 2 on.
async function setup(t, issues = [], options = {}) {
  const r = await makeRepo({ state: { collaborators: ['lantern-ada', 'lantern-ben', 'lantern-cleo'] }, ...options });
  t.after(() => r.clean());
  for (const issue of [{ title: 'Message board' }, ...issues]) r.addIssue({ created_at: '2026-01-01T00:00:00Z', ...issue });
  r.root = fs.realpathSync(r.clone);
  r.folder = slug => path.join(r.root, '.hack/wt', slug);
  r.task = (command, { text = [], ...how } = {}) => r.sh('tools/task', [...command.split(' '), ...text], how);
  r.wt = (command, how) => r.sh('tools/wt', command.split(' '), how);
  return r;
}
function write(folder, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
}
function commit(r, folder, files, message = 'work') {
  write(folder, files);
  r.git('-C', folder, 'add', '.');
  r.git('-C', folder, 'commit', '-qm', message);
}
const integrations = (folder, rows) => write(folder, { '.hack/integrations.tsv':
  rows.map(([key, secrets, check]) => `${key}\t${key}\tlantern-ada\ttrack\t${secrets}\t${check}\t\n`).join('') });

// What a command answered: exit code and every line of stdout and stderr.
const gives = (result, code, out, err = '', about = '') =>
  assert.deepEqual([result.code, lines(result.out), lines(result.err)], [code, [out].flat(), [err].flat()], about);
// What GitHub holds: one issue in a line, its comments, everything, the branches.
function stored(r, number) {
  const issue = r.read().issues.find(i => i.number === number);
  const labels = issue.labels.map(l => l.name).filter(name => !/^(area|phase):/.test(name));
  return [issue.state, ...labels, ...issue.assignees.map(a => `@${a.login}`)].join(' ');
}
const comments = (r, number) => (r.read().allComments || []).filter(c => c.issue_number === number).map(c => `${c.user.login}: ${c.body}`);
const everything = r => { const { issues, allComments = [], pulls = [] } = r.read(); return { issues, allComments, pulls }; };
const originBranches = r => lines(r.git('--git-dir', r.bare, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads').out);

// Right before the first call to GitHub that contains `moment`, lantern-ben claims issue `number` with the same tool.
function benClaims(r, number, moment) {
  const bin = path.join(r.dir, `bin-${number}`);
  write(bin, { gh: `#!/bin/sh
export PATH='${r.env.PATH}'
case "$*" in *'${moment}'*)
  mkdir '${bin}/once' 2>/dev/null &&
    HACK_LOGIN=lantern-ben STUB_GH_LOGIN=lantern-ben '${r.root}/tools/task' claim ${number} >/dev/null 2>&1 ;;
esac
exec gh "$@"\n` });
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  return { env: { PATH: bin + path.delimiter + r.env.PATH } };
}

test('wt starts a branch at origin/main, links the ignored .env files and writes the status file', async t => {
  const r = await setup(t, [], { files: { 'web/app.ts': '', 'apps/web/app.ts': '' } });
  commit(r, r.root, { 'local.txt': 'not pushed\n' });
  const linked = ['.env', 'web/.env.local', 'apps/web/.env.local'];
  for (const file of [...linked, 'web/.env.example', 'not-in-git/.env']) write(r.root, { [file]: 'A=1\n' });
  const folder = r.folder('3-new-feature');
  gives(r.wt('3-new-feature'), 0, folder);
  const branch = r.git('for-each-ref', '--format=%(objectname)%(upstream)', 'refs/heads/3-new-feature').out;
  assert.equal(branch, r.git('rev-parse', 'origin/main').out, 'the commit of origin/main, and no upstream');
  for (const file of linked) assert.equal(fs.readlinkSync(path.join(folder, file)), path.join(r.root, file));
  assert.deepEqual(fs.readdirSync(path.join(folder, 'web')).sort(), ['.env.local', 'app.ts']);
  assert.match(fs.readFileSync(path.join(folder, '.hack/status.md'), 'utf8'), /^Task: #3\nBranch: 3-new-feature\n/m);
});

test('wt finds the folder or the branch that a task has already, and keeps the status file of that branch', async t => {
  const r = await setup(t);
  const elsewhere = path.join(path.dirname(r.root), 'elsewhere');
  r.git('worktree', 'add', '-q', '-b', '8-elsewhere', elsewhere);
  write(r.root, { '.hack/status.md': 'half done\n' });
  r.git('add', '-f', '.hack/status.md'); // git ignores it, but the branch of Ben has it
  r.git('commit', '-qm', 'status');
  r.git('push', '-q', 'origin', 'main:refs/heads/5-from-ben');
  r.git('branch', '6-left-over');
  for (const [what, slug, folder] of [
    ['a new task', '7-old-title', r.folder('7-old-title')],
    ['the number alone', '7', r.folder('7-old-title')],
    ['a changed title', '7-new-title', r.folder('7-old-title')],
    ['a branch in a folder of its own', '8-elsewhere', elsewhere],
    ['a branch that is only on origin', '5-other-title', r.folder('5-from-ben')],
    ['a branch without a folder', '6-left-over', r.folder('6-left-over')],
  ]) gives(r.wt(slug, { cwd: elsewhere }), 0, folder, '', what); // from inside another worktree
  assert.equal(r.git('rev-parse', '--abbrev-ref', '5-from-ben@{upstream}').out, 'origin/5-from-ben\n');
  assert.equal(fs.readFileSync(path.join(r.folder('5-from-ben'), '.hack/status.md'), 'utf8'), 'half done\n');
  gives(r.wt('list'), 0, lines(r.git('worktree', 'list').out));
});

test('wt that fails exits with 1 and prints the folder, so that cd fails too', async t => {
  const r = await setup(t);
  write(r.root, { '.hack/wt/4-folder/x': '', '.hack/wt/5-file': '' });
  r.git('push', '-q', 'origin', 'main:refs/heads/8-$(id)'); // claim prints the name in a line that agents run
  for (const [slug, reason] of [
    ['4-folder', `folder ${r.folder('4-folder')} exists but is not a registered worktree`],
    ['5-file', 'could not create branch 5-file'],
    ['6:colon', 'slug may only use letters, digits, . _ -'],
    ['8-map', 'the branch of this task has to be renamed: its name may only use letters, digits, . _ - (git branch -a shows it)'],
  ]) {
    const { code, out, err } = r.wt(slug);
    assert.deepEqual([code, out, lines(err).at(-1)], [1, `${r.folder(slug)}\n`, `wt: ${reason}`]);
  }
  gives(r.wt('7-offline', { env: { GIT_SSH_COMMAND: 'false' } }), 0, r.folder('7-offline'), 'wt: could not reach origin; using local refs');
});

test('wt makes the worktree of a branch with a link in place of .hack or its status file, and writes nothing through it', async t => {
  const r = await setup(t);
  const ben = r.second('lantern-ben');
  const outside = path.join(r.dir, 'outside');
  fs.mkdirSync(path.join(outside, 'folder'), { recursive: true });
  for (const [slug, name, target] of [['7-file', '.hack/status.md', 'new'], ['8-folder', '.hack', 'folder'], ['9-nowhere', '.hack', 'gone']]) {
    ben.git('checkout', '-qB', slug, 'origin/main');
    fs.rmSync(path.join(ben.clone, name), { recursive: true, force: true });
    fs.symlinkSync(path.join(outside, target), path.join(ben.clone, name));
    ben.git('add', '-fA');
    ben.git('commit', '-qm', 'link');
    ben.git('push', '-q', 'origin', slug);
    gives(r.wt(slug), 0, r.folder(slug));
    assert.ok(fs.lstatSync(path.join(r.folder(slug), name)).isSymbolicLink());
  }
  assert.deepEqual([fs.readdirSync(outside), fs.readdirSync(path.join(outside, 'folder'))], [['folder'], []]);
});

test('next offers the claimed task, then yours, your areas, areas without an owner, other areas', async t => {
  const r = await setup(t, [
    claimedBy('lantern-ada', { title: 'Ongoing' }),
    task({ title: 'For Cleo', area: 'ml', files: ['ml/a.py'] }),
    task({ title: 'For anybody', area: 'docs', files: ['docs/a.md'] }),
    task({ title: 'Mine, later', area: 'api', phase: 2, files: ['api/a.ts'] }),
    task({ title: 'Mine, first', area: 'api', files: ['package.json'] }),
    prereq('pay'), // its integration belongs to lantern-ada
    prereq('maps'), // and this one to lantern-ben
    task({ title: 'Given to me', area: 'ml', phase: 3, files: ['ml/b.py'], owners: ['Lantern-Ada'] }),
    task({ title: 'Given to Ben', area: 'api', owners: ['lantern-ben'] }),
    task({ title: 'Paused', area: 'api', labels: ['pause'] }),
  ]);
  r.addPull({ author: 'mallory', body: 'Closes #2', files: { 'package.json': '{}\n' } });
  r.change(s => { s.pulls[0].head.repo.full_name = 'mallory/pantry'; }); // from a fork: it changes nothing below
  gives(r.task('next'), 0, ['#2  Ongoing  [continue]', 'Next: tools/task claim 2']);
  r.wt('2-ongoing');
  gives(r.task('next --all'), 0, [
    '#2  Ongoing  [continue]',
    `Next: cd "${r.folder('2-ongoing')}"`,
    '#9  Given to me  [area ml, phase 3, yours]',
    '#7  Set up pay  [area -, phase 99, yours]',
    '#6  Mine, first  [area api, phase 1, your area]',
    '#5  Mine, later  [area api, phase 2, your area]',
    '#4  For anybody  [area docs, phase 1, unowned]',
    '#3  For Cleo  [area ml, phase 1, area of @lantern-cleo, unclaimed]',
  ]);
  gives(r.task('next --number'), 0, '2');
  gives(r.task('overlap 6'), 0, '#6: no overlap with claimed tasks or open PRs');
  r.addPull({ branch: 'done', body: 'Closes #2' }); // now it waits for its review
  r.change(s => { s.pulls[1].head.repo.full_name = 'Acme/New-Name'; }); // the clone still has the old name
  gives(r.task('next --number'), 0, '9');
  gives(r.task('next'), 0, ['#9  Given to me  [area ml, phase 3, yours]', 'Claim it: tools/task claim 9']);
  assert.equal(r.task('claim 6').code, 0);
});

test('a file in use: next leaves the task out, claim refuses, --force helps for ordinary files only', async t => {
  const [ben, cleo] = ['task #2 (@lantern-ben)', 'PR #11 (@lantern-cleo)'];
  const [onlyOne, force] = ['only one task at a time may change this file', 'claim it anyway with --force'];
  const rows = [
    [3, ['contracts/api.ts'], `contracts/api.ts is in use by ${ben}`, onlyOne],
    [4, ['package.json', 'web/form.ts'], `package.json is in use by ${cleo}`, onlyOne],
    [5, ['api/routes.ts'], `api/routes.ts is in use by ${ben}`, force],
    [6, ['web/'], `web/ is in use by ${cleo}`, force],
    [7, ['ml/a.py'], `ml/a.py is in use by ${ben}`, force], // the branch of #2 has changed it
    [8, ['docs/'], `web/form.ts is in use by ${cleo}`, force], // the branch of #8 has changed it
  ];
  const r = await setup(t, [claimedBy('lantern-ben', { files: ['contracts/api.ts', 'api/'] }), ...rows.map(([, files]) => task({ files }))]);
  r.addPull({ branch: '2-fix-login', files: { 'ml/a.py': 'x\n' } });
  r.addPull({ branch: '8-fix-login', files: { 'web/form.ts': 'x\n' } });
  r.change(s => { s.pulls = []; }); // these two are only branches,
  r.git('branch', '-D', '2-fix-login'); // and the one of a teammate is only on origin
  r.addPull({ branch: 'x', author: 'lantern-cleo', files: { 'package.json': '{}\n', 'web/form.ts': 'x\n' } });
  const waiting = rows.slice(0, 3).map(([number, , why]) => `#${number} waits: ${why}`);
  gives(r.task('next'), 1, '', [...waiting, 'All ready tasks blocked by overlap. Try: tools/task list']);
  const calls = pattern => r.read().calls.filter(call => pattern.test(call.path)).length;
  assert.deepEqual([calls(/pulls\?state=open/), calls(/pulls\/11\/files/)], [1, 1], 'pull requests are read once');
  const before = everything(r);
  for (const [number, , why, advice] of rows) {
    gives(r.task(`claim ${number}`), 1, '', `#${number} not claimed: ${why}; ${advice}`);
    if (advice === onlyOne) gives(r.task(`claim ${number} --force`), 1, '', `#${number} not claimed: ${why}; ${advice}`);
  }
  gives(r.task('overlap 4'), 4, [`hot overlap with ${cleo}: package.json`, `files overlap with ${cleo}: web/form.ts`]);
  r.change(s => { s.fail = [{ match: 'pulls/11/files', times: 2 }]; });
  const unknown = ['gh: injected failure (HTTP 500)', 'task: could not read files for PR #11'];
  for (const command of ['next', 'claim 5 --force']) gives(r.task(command), 1, '', unknown);
  assert.deepEqual(everything(r), before, 'nothing is written');
  const { code, err } = r.task('claim 5 --force');
  const warning = 'task: claiming despite overlap (--force); tell the other owner on the board';
  assert.deepEqual([code, lines(err)], [0, [warning, `  files overlap with ${ben}: api/routes.ts ~ api/`]]);
  assert.match(comments(r, 1)[0], /\[CLAIM\] #5 Fix login\. Files: api\/routes\.ts\. Overlap acknowledged \(--force\)\.$/);
});

test('claim takes a task from any folder, creates its worktree and prints its text', async t => {
  const text = ['## Goal', 'Log in.', '', '## Files', '- `web/auth.ts`'];
  const body = `<!-- hack-setup:key=task:REQ-1 -->\n${text.join('\n')}\n\n## How to work this task\nClaim it.\n`;
  const r = await setup(t, [task({ title: 'REQ-1: Build auth', body })], { files: { 'web/app.ts': '' } });
  for (const number of ['#2', '2']) { // the second time it only says the same again
    const result = r.sh('../tools/task', ['claim', number], { cwd: path.join(r.root, 'web') });
    gives(result, 0, ['Claimed #2: REQ-1: Build auth', `Next: cd "${r.folder('2-build-auth')}"`, ...text]);
    assert.equal(stored(r, 2), 'open task in-progress @lantern-ada');
    assert.deepEqual(comments(r, 2), ['lantern-ada: [CLAIM] @lantern-ada']);
    assert.deepEqual(comments(r, 1), ["lantern-ada: [Ada Reyes's agent] [CLAIM] #2 REQ-1: Build auth. Files: web/auth.ts."]);
  }
});

test('a command that cannot do its work says why and writes nothing', async t => {
  const r = await setup(t, [claimedBy('lantern-ben'), task({ state: 'closed' }), { title: 'A question' }, task({ waitsFor: [4] }),
    task({ waitsFor: [4] }), task({ labels: ['pause'], waitsFor: [2] }), claimedBy('lantern-ada'), claimedBy('lantern-ada')]);
  write(r.wt('8-old-title').out.trim(), { 'new.txt': '' });
  r.git('-C', r.wt('9-rebase').out.trim(), 'checkout', '-q', '--detach');
  const before = everything(r);
  r.change(s => { s.fail = [{ match: '^user$', status: 401, times: 1 }]; });
  for (const [command, reason] of [
    ['claim 2', 'gh not authenticated (gh auth login)'], // only the first call cannot read the login
    ['claim 2', '#2 is already claimed by @lantern-ben'],
    ['claim 3', '#3 is closed'],
    ['claim 4', '#4 is not a task or prereq issue'],
    ['claim 6', '#6 is not ready: waits on #4'],
    ['claim 7', '#7 has the pause label'],
    ['claim 99', 'issue #99 not found'],
    ['claim 6 7', 'usage: tools/task claim N [--force]'],
    ['claim 6 --froce', 'claim: unknown arg --froce'],
    ['why 6 7', 'usage: tools/task why N'],
    ['overlap 6 7', 'usage: tools/task overlap N'],
    ['next --foo', 'next: unknown arg --foo'],
    ['list --foo', 'list: unknown option --foo (use --open, --ready, --mine or --all)'],
    ['release 2', 'only an assignee may release #2; use --force'],
    ['release 8', `worktree has uncommitted changes: ${r.folder('8-old-title')}`],
    ['release 9', `${r.folder('9-rebase')} is not on branch 9-rebase; is a rebase unfinished?`],
    ['release 8 --to', 'release: --to requires a login'],
    ['release 8 --to -x', "release: invalid login '-x'"],
    ['pr', 'usage: tools/task pr "what changed"'],
    ['pr fixed the parser', 'put the text in quotes: tools/task pr "what changed"'],
    ['pr fixed', 'run tools/task pr inside a task worktree, not main'],
    ['verify', 'usage: tools/task verify <integration>|--all [--ci|--manual]'],
    ['secret lower-case', 'usage: tools/task secret NAME [--local path/.env.local]  (NAME is UPPER_SNAKE_CASE)'],
    ['secret MY_KEY', 'no secret destinations for MY_KEY; use --local FILE'],
    ['secret MY_KEY --local web/app.ts', 'web/app.ts is not git-ignored in the main checkout'],
    ['secret NORTHWIND_MAPS_KEY', 'secret values are only read from an interactive terminal (hidden input)'],
  ]) gives(r.task(command), 1, '', `task: ${reason}`, command);
  const usage = lines(r.task('help').out);
  for (const command of [[], ['-h'], ['--help']]) gives(r.sh('tools/task', command), 0, usage);
  gives(r.task('done 5'), 1, '', usage);
  const forCleo = r.task('next', { env: { HACK_LOGIN: 'lantern-cleo' } });
  gives(forCleo, 1, ['No ready task for @lantern-cleo. Try: tools/task list or tools/task why N.', 'Most tasks wait for: waits on #4']);
  assert.deepEqual(everything(r), before);
  r.change(s => { s.issues[0].labels = named(['pause']); });
  for (const command of ['claim 2', 'next']) {
    const { code, out, err } = r.task(command);
    assert.deepEqual([code, out, lines(err).at(-1)], [1, '', 'task: no work is handed out now'], command);
  }
});

test('claim respects a claim of the last two minutes that its author has not given back', async t => {
  const said = (body, seconds, login = 'lantern-ben') =>
    ({ body, user: { login }, created_at: new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d+/, '') });
  const rows = [
    ['a new claim', 3, said('[CLAIM] @lantern-ben', 60)],
    ['an old claim', 0, said('[CLAIM] @lantern-ben', 600)],
    ['given back', 0, said('[CLAIM] @lantern-ben', 60), said('[RELEASE] @lantern-ben was idle', 50, 'github-actions[bot]')],
    ['written by somebody else', 0, said('[CLAIM] @lantern-cleo', 60)],
    ['a time that nobody can read', 0, { ...said('[CLAIM] @lantern-ben', 60), created_at: 'yesterday' }],
    ['by a stranger', 0, said('[CLAIM] @mallory', 60, 'mallory')],
  ];
  // Your own claim counts, also when you are neither in .hack/team.tsv nor invited to the repository by name.
  const env = { HACK_LOGIN: 'dana', STUB_GH_LOGIN: 'dana' };
  const state = { collaborators: [{ login: 'dana', permissions: {} }] };
  const r = await setup(t, rows.map((_, i) => task({ files: [`web/${i}.ts`] })), { state });
  r.change(s => { s.allComments = rows.flatMap(([, , ...earlier], i) => earlier.map(c => ({ ...c, issue_number: i + 2 }))); });
  for (const [i, [name, code]] of rows.entries()) {
    assert.equal(r.task(`claim ${i + 2}`, { env }).code, code, name);
    assert.equal(stored(r, i + 2), code === 0 ? 'open task in-progress @dana' : 'open task', name);
  }
});

test('two people claim one task: the winner keeps label and assignment, the other one is told', async t => {
  const r = await setup(t, [task()]);
  const result = r.task('claim 2', benClaims(r, 2, '[CLAIM] @lantern-ada'));
  gives(result, 3, '', 'task: #2 was claimed first by @lantern-ben; you did not get it. Run: tools/task next');
  assert.equal(stored(r, 2), 'open task in-progress @lantern-ben');
  assert.equal(comments(r, 2).at(-1), 'lantern-ada: [RELEASE] @lantern-ada lost the race to @lantern-ben');
});

test('two people claim tasks with the same file: whoever sees the other one gives the task back', async t => {
  const rows = [ // my task, the one of Ben, the file, how I claim, do both keep their task
    [2, 3, 'contracts/api.ts', '', false],
    [5, 4, 'package.json', ' --force', false],
    [6, 7, 'web/a.ts', '', false],
    [8, 9, 'web/b.ts', ' --force', true],
  ];
  const r = await setup(t, rows.flatMap(([, , file]) => [task({ files: [file] }), task({ files: [file] })]));
  for (const [mine, bens, file, option, both] of rows) {
    const result = r.task(`claim ${mine}${option}`, benClaims(r, bens, `issues/${mine}/labels`));
    const back = `#${mine} given back: ${file} came into use by task #${bens} (@lantern-ben) at the same moment. ` +
      `Try again: tools/task claim ${mine}`;
    if (both) assert.equal(result.code, 0);
    else gives(result, 1, '', `task: ${back}`);
    assert.equal(stored(r, bens), 'open task in-progress @lantern-ben');
    assert.equal(stored(r, mine), both ? 'open task in-progress @lantern-ada' : 'open task', file);
    assert.equal(comments(r, mine).at(-1), `lantern-ada: ${both ? '[CLAIM] @lantern-ada' : `[RELEASE] @lantern-ada ${back}`}`);
  }
});

test('claim that breaks off is given back, but it stands when only the folder is missing', async t => {
  const r = await setup(t, [task(), task({ files: ['web/b.ts'] }), task({ title: 'In the way', files: ['web/c.ts'] })]);
  r.change(s => { s.fail = [{ match: 'issues/2/labels$', method: 'POST' }]; });
  gives(r.task('claim 2'), 1, '', ['gh: injected failure (HTTP 500)', 'task: could not label #2 as in-progress; released']);
  assert.equal(comments(r, 2).at(-1), 'lantern-ada: [RELEASE] @lantern-ada could not label #2 as in-progress; released');
  const forCleo = r.task('claim 3', { env: { HACK_LOGIN: 'lantern-cleo' } });
  gives(forCleo, 1, '', 'task: could not read claim comments; released #3', 'nobody can claim in the name of somebody else');
  write(r.root, { '.hack/wt/4-in-the-way/x': '' });
  gives(r.task('claim 4'), 1, 'Claimed #4: In the way', '#4 is yours, but the worktree could not be created: folder ' +
    `${r.folder('4-in-the-way')} exists but is not a registered worktree. Try again: tools/wt 4-in-the-way`);
  assert.deepEqual([2, 3, 4].map(n => stored(r, n)), ['open task', 'open task', 'open task in-progress @lantern-ada']);
});

test('release frees the task, pushes work that is nowhere else and can hand over', async t => {
  const r = await setup(t, [claimedBy('lantern-ada'), claimedBy('lantern-ada'), claimedBy('lantern-ben'), claimedBy('lantern-ada')]);
  for (const slug of ['2-untouched', '3-old-title', '5-no-folder']) r.wt(slug);
  for (const slug of ['3-old-title', '5-no-folder']) commit(r, r.folder(slug), { [`web/${slug}.ts`]: 'half\n' });
  r.wt('rm 5-no-folder');
  gives(r.task('release 2'), 0, 'Released #2');
  assert.equal(r.task('release 3 --to @lantern-ben', { text: [`${TOKEN} works`], cwd: r.folder('3-old-title') }).code, 0);
  gives(r.task('release 4 --force --to lantern-cleo', { text: ['not begun'] }), 0, 'Released #4');
  r.change(s => { s.fail = [{ match: 'issues/1/comments' }]; });
  const noBoard = r.task('release 5 --to lantern-ben');
  assert.deepEqual([noBoard.code, lines(noBoard.err).at(-1)], [1, 'task: could not post handoff']);
  assert.deepEqual([2, 3, 4, 5].map(n => stored(r, n)), ['open task', 'open task', 'open task', 'open task']);
  assert.deepEqual(originBranches(r), ['3-old-title', '5-no-folder', 'main'], 'no empty branch for #2');
  assert.deepEqual(comments(r, 3), ['lantern-ada: [RELEASE] @lantern-ada']);
  assert.deepEqual(comments(r, 1).slice(1, 3), [
    "lantern-ada: [Ada Reyes's agent] [RELEASE] #3 is free again.",
    "lantern-ada: [Ada Reyes's agent] [HANDOFF] #3 to @lantern-ben: [REDACTED] works (branch 3-old-title)",
  ]);
  assert.match(comments(r, 1).at(-1), /\[HANDOFF\] #4 to @lantern-cleo: not begun \(branch 4-fix-login\)$/);
});

test('pr pushes and opens the pull request; then it merges main without asking and pushes', async t => {
  const r = await setup(t, [claimedBy('lantern-ada'), claimedBy('lantern-ben', { files: ['web/ü.ts'] })], { files: { 'web/ü.ts': 'x\n' } });
  const folder = r.wt('2-fix-login').out.trim();
  r.git('-C', folder, 'mv', 'web/ü.ts', 'web/login.ts'); // takes a file away from lantern-ben
  commit(r, folder, {}, 'feat: log in');
  for (const summary of ['People can log in', 'More work']) {
    const { code, out, err } = r.task('pr', { text: [summary], cwd: folder, env: { GIT_MERGE_AUTOEDIT: 'yes', GIT_EDITOR: 'false' } });
    const next = 'Tests, review, fixes and merge run by themselves; tools/board unread shows [MERGED].';
    assert.deepEqual([code, lines(out).slice(-2)], [0, ['https://github.com/acme/pantry/pull/4', next]], err);
    assert.ok(lines(err).includes('overlap with task #3 (@lantern-ben): web/ü.ts'), err);
    const pulls = r.read().pulls.map(p => [p.title, p.head.ref, p.base.ref, p.body]);
    assert.deepEqual(pulls, [['Fix login', '2-fix-login', 'main', 'People can log in\n\nCloses #2']]);
    assert.equal(r.git('--git-dir', r.bare, 'rev-parse', '2-fix-login').out, r.git('-C', folder, 'rev-parse', 'HEAD').out);
    commit(r, r.root, { 'docs/teammate.md': 'x\n' });
    r.git('push', '-q', 'origin', 'main');
  }
  r.change(s => { s.pulls = []; });
  r.task('pr', { text: [`People can log in with ${TOKEN}`], cwd: folder });
  assert.equal(r.read().pulls[0].body, 'People can log in with [REDACTED]\n\nCloses #2');
  assert.ok(fs.existsSync(path.join(folder, 'docs/teammate.md')));
});

test('pr stops before it pushes when something is not in order', async t => {
  const r = await setup(t, [claimedBy('lantern-ada', { title: 'Conflict' })]);
  const folder = r.wt('2-conflict').out.trim();
  const stops = (reason, how = {}) => {
    const { code, err } = r.task('pr', { text: ['what changed'], cwd: folder, ...how });
    assert.deepEqual([code, lines(err).at(-1)], [1, `task: ${reason}`]);
    return lines(err);
  };
  write(folder, { 'shared.txt': 'mine\n' });
  stops('commit or remove uncommitted changes before opening a PR');
  commit(r, folder, {});
  commit(r, r.root, { 'shared.txt': 'theirs\n' });
  r.git('push', '-q', 'origin', 'main');
  assert.equal(stops('merge conflict: resolve, commit, run tools/task pr again').at(-2), 'shared.txt');
  r.git('-C', folder, 'merge', '--abort');
  r.git('update-ref', '-d', 'refs/remotes/origin/main');
  stops('could not list changed files', { env: { GIT_SSH_COMMAND: 'false' } });
  r.git('checkout', '-qb', 'no-number');
  stops('branch no-number has no issue number', { cwd: r.root });
  assert.deepEqual([originBranches(r), r.read().pulls], [['main'], []]);
});

test('list, why and status', async t => {
  const r = await setup(t, [task({ state: 'closed' }), claimedBy('lantern-ada'), task({ phase: 2 }), task({ waitsFor: [2, 3] }),
    task({ labels: ['pause'] }), { title: 'A question' }]);
  const row = (number, phase, state) => `#${number}\tweb         \tphase ${phase}\tFix login\t${state}`;
  const open = [row(3, 1, 'in progress @lantern-ada'), row(5, 1, 'blocked: waits on #3'), row(6, 1, 'paused'), row(4, 2, 'ready')];
  gives(r.task('list'), 0, open);
  gives(r.task('list --all'), 0, [row(2, 1, 'done'), ...open]);
  gives(r.task('list --ready'), 0, open[3]);
  gives(r.task('list --mine'), 0, open[0]);
  gives(r.task('why #5'), 0, ['#5 Fix login', '  state: open; labels: task,area:web,phase:1; assignees: ',
    '  depends on: #2 #3', '  integrations: ', '  not ready: waits on #3']);
  const labels = named(['prereq', 'verified', 'area:web', 'phase:2']);
  r.addIssue({ ...prereq('pay'), labels, assignees: [{ login: 'lantern-ben' }] });
  r.addPull({ branch: 'x', body: 'Closes #3' });
  const { head } = r.addPull({ branch: 'y', title: 'Another commit' });
  r.addPull({ branch: 'z', labels: named(['pause', 'needs-human']) });
  const description = 'waiting: changes requested by @lantern-ben';
  r.change(s => { s.statuses = { [head.sha]: [{ context: 'hack-merge', state: 'pending', description }] }; });
  // The sweeper posts this text. A login with an @ would send a mail to that person every time.
  assert.deepEqual(lines(r.task('status').out).slice(1).filter(line => /\d/.test(line)), [
    '**1 of 6 issues done** (16%). In progress 1, ready 3, blocked 1.',
    '| 1 | 1 | 1 | 1 | 1 | 4 |', // phases
    '| 2 | 0 | 0 | 2 | 0 | 2 |',
    '| web | 1 | 1 | 3 | 1 | 6 |', // areas
    '| lantern-ada | 0 | 1 |',
    '| lantern-ben | 0 | 0 |',
    '| - | 1 | 5 |', // requirements
    '| pay | #8 | lantern-ben | NOT verified |', // its label says so, but the issue is open
    '| #9 | lantern-ada | no pipeline status yet | #3 |',
    '| #10 | lantern-ada | waiting: changes requested by lantern-ben | - |',
    '| #11 | lantern-ada | paused, needs human | - |',
  ]);
  r.change(s => { s.fail = [{ match: 'pulls$' }]; });
  assert.equal(lines(r.task('status').out).at(-1), 'They could not be read from GitHub.');
});

test('sync adds and removes the label blocked and names the owners', async t => {
  const r = await setup(t, [
    task({ labels: ['blocked'], owners: ['lantern-ada', 'lantern-ben'] }),
    task({ labels: ['blocked'], area: 'ml' }),
    task({ labels: ['blocked'], area: 'docs' }),
    task({ waitsFor: [2] }),
    claimedBy('lantern-ada', { waitsFor: [2] }),
  ]);
  r.change(s => { s.fail = [{ match: 'issues/3/labels', times: 1 }]; });
  const first = ['unblocked #2 Fix login (@lantern-ada @lantern-ben)', 'unblocked #4 Fix login (@unowned)', 'blocked #5 Fix login'];
  gives(r.task('sync'), 1, first, 'task: could not unblock #3');
  gives(r.task('sync'), 0, 'unblocked #3 Fix login (@lantern-cleo)');
});

test('verify runs the check and records the result on the issue', async t => {
  const passed = { state: 'closed', labels: named(['prereq', 'verified']) };
  const r = await setup(t, [prereq('good'), { ...prereq('bad'), ...passed }, prereq('hand'), prereq('none'), prereq('lost'),
    task({ labels: ['blocked'], body: '## Integrations\n- good\n' })]);
  integrations(r.root, [
    ['good', 'MY_KEY', 'test "$MY_KEY" = my-value'],
    ['bad', 'MY_KEY', 'seq 9; cat web/.env.local; echo "key $MY_KEY"; seq 3; exit 7'],
    ['hand', 'MY_KEY', 'Manual: look at it'],
    ['none', '', ''],
    ['lost', 'NO_KEY NOR_THIS', 'true'],
  ]);
  write(r.root, { 'web/.env.local': 'DATABASE_URL=host-and-password\n' });
  for (const [number, command, code, out, err, issue] of [
    [3, 'bad --ci', 1, '', 'FAILED bad (#3): exit 7', 'open prereq'],
    [3, 'bad --ci', 1, 'bad: exit 7, nothing new for #3', '', 'open prereq'],
    [3, 'bad', 1, '', ['DATABASE_URL=[REDACTED]', 'key [REDACTED]', '1', '2', '3', 'FAILED bad (#3): exit 7'], 'open prereq'],
    [4, 'hand', 0, "manual check required for 'hand': Manual: look at it", '', 'open prereq'],
    [4, 'hand --ci', 0, 'skip hand: manual verification', '', 'open prereq'],
    [5, 'none', 2, '', "task: 'none' has no verification command; run: tools/task verify none --manual", 'open prereq'],
    [5, 'none --manual', 0, 'verified none (#5)', '', 'closed prereq verified'],
    [6, 'lost', 2, '', ['NO_KEY', 'NOR_THIS'].map(name => `missing value ${name}; store it with: tools/task secret ${name}`), 'open prereq'],
    [6, 'lost --ci', 0, 'skip lost: missing NO_KEY NOR_THIS', '', 'open prereq'],
    [2, 'good --ci', 0, 'verified good (#2)', '', 'closed prereq verified'],
    [2, 'good --ci', 0, 'good: exit 0, nothing new for #2', '', 'closed prereq verified'],
    [2, 'good gone', 2, 'verified good (#2)', "task: unknown integration 'gone' (see .hack/integrations.tsv)", 'closed prereq verified'],
  ]) {
    gives(r.task(`verify ${command}`, { env: { MY_KEY: 'my-value' } }), code, out, err, command);
    assert.equal(stored(r, number), issue, command);
  }
  const [ada, bot] = ["lantern-ada: [Ada Reyes's verifier]", "lantern-ada: [hack-setup's verifier]"];
  assert.deepEqual([2, 3, 4, 5, 6].flatMap(n => comments(r, n)).map(text => text.replace(/\d{4}-\S+Z/, 'TIME')), [
    `${bot} [VERIFIED] good by the hack-verify workflow at TIME (ci). Verification check passed.`,
    `${ada} [VERIFIED] good by @lantern-ada at TIME (local). Verification check passed.`,
    `${bot} [VERIFY-FAILED] bad by the hack-verify workflow at TIME (ci): exit 7. Dependent tasks stay blocked.`,
    `${ada} [VERIFY-FAILED] bad by @lantern-ada at TIME (local): exit 7. Dependent tasks stay blocked.`,
    `${ada} [VERIFIED] none by @lantern-ada at TIME (manual). Verification check passed.`,
  ]);
  assert.equal(stored(r, 7), 'open task', 'a task that waited for the integration is not blocked any more');
});

test('verify takes a value from the environment, then .env.local, then other .env files, never from an example', async t => {
  const r = await setup(t, [prereq('key')]);
  const folder = r.wt('9-other').out.trim(); // the .env files of the main checkout count here too
  integrations(folder, [['key', 'SOME_KEY', 'test "$SOME_KEY" = right']]);
  for (const [code, files, env] of [
    [0, { '.env.example': 'wrong', '.env.local': 'right' }],
    [2, { '.env.sample': 'right', 'web/.env.template': 'right' }], // no value: the check does not run
    [0, { '.env': 'wrong', 'web/.env.local': 'right' }],
    [0, { '.env': 'wrong', 'apps/web/.env.local': 'right' }],
    [0, { '.env': 'right', '.env.local': '' }],
    [0, { '.env.local': 'wrong' }, { SOME_KEY: 'right' }],
  ]) {
    write(r.root, Object.fromEntries(Object.entries(files).map(([file, value]) => [file, `SOME_KEY=${value}\n`])));
    assert.equal(r.task('verify key', { env, cwd: folder }).code, code, Object.keys(files).join(' '));
    r.git('clean', '-fdxq');
  }
});

// Runs tools/task secret in a terminal, types `keys` as soon as it asks for the value and prints what the screen shows, at the
// end also the exit code and whether the terminal shows again what a person types. It gives up after a minute.
const TERMINAL = `
import os, pty, signal, sys
keys, name = sys.argv[1:]
screen = bytearray()
def show(terminal):
    text = os.read(terminal, 1024) or sys.exit() # the Python of macOS does not stop at the end by itself
    screen.extend(text)
    if screen.endswith(b'(input hidden): '):
        os.write(terminal, keys.encode())
    return text
signal.alarm(60)
pty.spawn(['bash', '-c', '''stty -onlcr; trap : INT
  tools/task secret "$0"; echo "exit $?"
  stty -a | grep -q " echo " && echo "echo is on"''', name], show)`;

test('secret stores what a person types and never shows it; the terminal has its echo back, also after Ctrl-C', async t => {
  const r = await setup(t, [prereq('sms')]);
  if (r.sh('python3', ['--version']).code !== 0) return t.skip('needs python3');
  const folder = r.wt('2-llm').out.trim(); // it has no folder ml, because git has none
  fs.appendFileSync(path.join(folder, '.hack/integrations.tsv'), 'sms\t\t\t\tSMS_KEY\tfalse\tSMS_KEY:ml/.env.local\n');
  const sent = path.join(r.dir, 'sent'); // what GitHub gets, because the pretend gh has no command for secrets
  write(r.dir, { 'bin/gh': `#!/bin/sh
PATH='${r.env.PATH}'
[ "$1" = secret ] || exec gh "$@"
{ echo "$*"; cat; echo; } >> '${sent}'\n` });
  fs.chmodSync(path.join(r.dir, 'bin/gh'), 0o755);
  const env = { PATH: path.join(r.dir, 'bin') + path.delimiter + r.env.PATH };
  const [maps, llm] = ['NORTHWIND_MAPS_KEY', 'QUILLSTACK_API_KEY']; // .hack/integrations.tsv sends each to GitHub and to a file
  write(r.root, { 'web/.env.local': `${maps}=old-key\nOTHER=1\n` });
  for (const [what, name, keys, cwd, screen] of [
    ['one value', maps, 'maps-key\r', r.root, `\nstored ${maps}\ntask: no prereq issue for 'maps'\nexit 0`],
    ['in a worktree', llm, 'llm-key\r', folder, `\nstored ${llm}\ntask: no prereq issue for 'llm'\nexit 0`],
    ['a key that does not work', 'SMS_KEY', 'sms-key\r', folder,
      '\nstored SMS_KEY\nFAILED sms (#2): exit 1\ntask: stored SMS_KEY, but its verification failed (exit 1)\nexit 1'],
    ['several lines', maps, 'line-1\rline-2\rline-3\r', r.root,
      `\ntask: the value of ${maps} has several lines; nothing stored. Store it as one line ` +
      `(base64 < FILE | tr -d '\\n'), or for GitHub alone: gh secret set ${maps} < FILE\nexit 1`],
    ['Backspace', maps, 'maps-kex\x7fy\r', r.root,
      '\ntask: the value has a control character in it, maybe from Backspace; nothing stored\nexit 1'],
    ['nothing', maps, '\r', r.root, '\ntask: empty value; nothing stored\nexit 1'],
    ['Ctrl-C', maps, 'half-a-key\x03', r.root, 'exit 130'],
  ]) {
    const result = r.sh('python3', ['-I', '-c', TERMINAL, keys, name], { cwd, env });
    gives(result, 0, [...lines(`Value for ${name} (input hidden): ${screen}`), 'echo is on'], '', what);
  }
  assert.equal(fs.readFileSync(path.join(r.root, 'web/.env.local'), 'utf8'), `OTHER=1\n${maps}=maps-key\n`);
  assert.equal(fs.readFileSync(path.join(r.root, 'ml/.env.local'), 'utf8'), `${llm}=llm-key\nSMS_KEY=sms-key\n`);
  assert.equal(fs.readlinkSync(path.join(folder, 'ml/.env.local')), path.join(r.root, 'ml/.env.local'));
  assert.deepEqual(lines(fs.readFileSync(sent, 'utf8')),
    [`secret set ${maps} --repo acme/pantry`, 'maps-key', `secret set ${llm} --repo acme/pantry`, 'llm-key']);
  assert.equal(r.git('status', '--porcelain').out, '', 'no value is in a file that git would take');
  assert.equal(fs.statSync(path.join(r.root, 'ml/.env.local')).mode & 0o777, 0o600, 'nobody else can read the file');
});
