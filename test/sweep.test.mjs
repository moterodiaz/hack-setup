// Tests for sweep.sh: what one pass of the sweeper releases, posts and starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo } from './helpers.mjs';

const BOT = 'github-actions[bot]';
const BOARD = 1;
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');

// A repository with the message board as issue 1. The example plan releases claims after 3 hours.
async function makeTeam(t) {
  const repo = await makeRepo();
  t.after(() => repo.clean());
  repo.addIssue({ title: 'Message Board' });
  repo.change((s) => { s.collaborators = ['lantern-ada', 'lantern-ben', 'lantern-cleo']; });
  return repo;
}

const sweep = (repo, env) => repo.sh('.github/hack/sweep.sh', [], { env: { STUB_GH_LOGIN: BOT, HACK_RETRY_SECONDS: '0', ...env } });
const started = (repo) => (repo.read().dispatches || []).map((d) => `${d.workflow} ${d.inputs.pr}`);
const writes = (repo) => repo.read().calls.filter((call) => call.method !== 'GET');

// What the workflows wrote on an issue or pull request.
const posts = (repo, number) => (repo.read().allComments || [])
  .filter((c) => c.issue_number === number && c.user.login === BOT).map((c) => c.body);

// Numbers of the issues that somebody holds.
const claims = (repo) => repo.read().issues.filter((x) => x.labels.some((l) => l.name === 'in-progress')).map((x) => x.number);

function addClaim(repo, { hours, logins = ['lantern-ben'] }) {
  // The task depends on nothing, so the label blocked is out of date: tools/task sync takes it off once the claim is gone.
  const labels = [{ name: 'task' }, { name: 'blocked' }, { name: 'in-progress' }];
  return repo.addIssue({ title: 'Map', labels, assignees: logins.map((login) => ({ login })), updated_at: ago(hours * 60) }).number;
}

// Pushes a branch whose only commit of its own has this age.
function addBranch(repo, name, hours) {
  const env = { GIT_COMMITTER_DATE: ago(hours * 60) };
  const sha = repo.sh('git', ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'work'], { env }).out.trim();
  assert.equal(repo.git('push', '-q', 'origin', `${sha}:refs/heads/${name}`).code, 0);
}

function addComment(repo, number, login, body, minutes = 1) {
  const time = ago(minutes);
  repo.change((s) => {
    const comment = { id: s.nextComment++, issue_number: number, user: { login }, body, created_at: time, updated_at: time };
    s.allComments = [...(s.allComments || []), comment];
  });
}

function setCi(s, pr, state, minutes, description = '') {
  s.statuses = { ...s.statuses, [pr.head.sha]: [{ context: 'ci', state, description, created_at: ago(minutes) }] };
}

// Reviewed, and tested together with this commit of the default branch.
function setReady(s, pr, base = pr.base.sha) {
  setCi(s, pr, 'success', 1, `passed with main ${base}`);
  pr.reviews = [{ state: 'COMMENTED', author: { login: BOT }, commit_id: pr.head.sha, body: `<!-- hack-review sha=${pr.head.sha} -->` }];
}

test('a claim without activity for STALE_CLAIM_HOURS is released and its holders are told', async (t) => {
  const repo = await makeTeam(t);
  const n = addClaim(repo, { hours: 3, logins: ['lantern-ben', 'lantern-cleo'] });
  repo.change((s) => { s.fail = [{ method: 'DELETE', match: '/labels/in-progress$', status: 502, times: 1 }]; });

  const run = sweep(repo);

  assert.equal(run.code, 0, run.err);
  const issue = repo.read().issues.find((x) => x.number === n);
  assert.deepEqual(issue.labels, [{ name: 'task' }]);
  assert.deepEqual(issue.assignees, []);
  const text = `[RELEASE] @lantern-ben @lantern-cleo the claim on #${n} had no activity for 3h and is free again. `
    + `Take it with: tools/task claim ${n}`;
  assert.deepEqual(posts(repo, n), [text]);
  assert.deepEqual(posts(repo, BOARD), [`[hack-setup's sweeper] ${text}`]);
});

test('a claim is kept while somebody of the team works on it', async (t) => {
  const repo = await makeTeam(t);
  const fork = { sha: repo.git('rev-parse', 'HEAD').out.trim(), repo: { full_name: 'someone/pantry' } };
  const rows = [
    // What there is, hours since the issue was updated, how it comes about, is the claim kept?
    ['an issue updated 2 hours ago', 2, () => {}, true],
    ['an open pull request that closes it', 9, (n) => repo.addPull({ body: `Closes #${n}` }), true],
    ['an open pull request from its branch, whose last commit is old', 9, (n) => {
      addBranch(repo, `${n}-map`, 4);
      repo.addPull({ body: 'Closes #1', head: { ref: `${n}-map`, repo: { full_name: 'acme/pantry' } } });
    }, true],
    ['the same from a fork', 9, (n) => repo.addPull({ body: `Closes #${n}`, head: { ref: `${n}-map`, ...fork } }), false],
    ['a commit from 2 hours ago on its branch', 9, (n) => addBranch(repo, `${n}-map`, 2), true],
    ['only an old commit on its branch', 9, (n) => addBranch(repo, `${n}-map`, 4), false],
    ['a pull request for an issue whose number starts the same', 9, (n) => repo.addPull({ branch: `${n}2-map` }), false],
    ['a new commit on the branch of such an issue', 9, (n) => addBranch(repo, `${n}3-map`, 1), false],
  ];
  const numbers = rows.map(([, hours, prepare]) => {
    const n = addClaim(repo, { hours });
    prepare(n);
    return n;
  });

  const run = sweep(repo);

  assert.equal(run.code, 0, run.err);
  const held = claims(repo);
  assert.deepEqual(rows.map(([what], i) => [what, held.includes(numbers[i])]), rows.map(([what, , , kept]) => [what, kept]));
});

test('when GitHub does not answer, no claim is released, the rest goes on and the exit code is 1', async (t) => {
  const repo = await makeTeam(t);
  const n = addClaim(repo, { hours: 9 });
  addBranch(repo, `${n}-map`, 9);
  const start = `hack-ci.yml ${repo.addPull().number}`;
  const rows = [
    // What cannot be read, what the log says, workflows that are started
    ['/issues$', 'could not read issues and branches; stale claims were not changed', [start]],
    ['/matching-refs/', 'could not read issues and branches; stale claims were not changed', [start]],
    ['/commits/', `could not read the last commit of refs/heads/${n}-map; the claim on #${n} was not changed`, [start]],
    ['/pulls$', 'could not read pull requests; stale claim release and recovery skipped', []],
  ];
  for (const [match, message, starts] of rows) {
    repo.change((s) => {
      s.dispatches = [];
      s.fail = [{ method: 'GET', match, status: 502, times: 1 }];
    });

    const run = sweep(repo);

    assert.equal(run.code, 1, match);
    assert.ok(run.err.includes(message), `${match}: ${run.err}`);
    assert.deepEqual(claims(repo), [n], match);
    assert.deepEqual(posts(repo, n), [], match);
    assert.deepEqual(started(repo), starts, match);
  }
});

test('every open pull request says where it stands and gets the workflow it needs next, the queue only once', async (t) => {
  const repo = await makeTeam(t);
  const rows = [
    // State of the pull request, workflow that is started, first words of the status hack-merge (needs_human writes its own)
    ['its tests never started', () => {}, 'hack-ci.yml', 'waiting'],
    ['a test failed', (s, pr) => setCi(s, pr, 'failure', 5), 'hack-pipeline.yml', 'fix bot'],
    ['its review never came', (s, pr) => setCi(s, pr, 'success', 16), 'hack-review.yml', 'waiting'],
    ['it comes from a fork', (s, pr) => { pr.head.repo.full_name = 'someone/pantry'; }, 'hack-pipeline.yml', undefined],
    ['it comes from a fork, and a person was called', (s, pr) => {
      pr.head.repo.full_name = 'someone/pantry';
      pr.labels = [{ name: 'needs-human' }];
    }, null, 'not read'],
    ['a person was called for one of the team', (s, pr) => { pr.labels = [{ name: 'needs-human' }]; }, null, 'waiting'],
    ['it is a draft', (s, pr) => { pr.draft = true; }, null, 'waiting'],
    ['a person asked for changes', (s, pr) => { pr.reviews = [{ state: 'CHANGES_REQUESTED', author: { login: 'lantern-ben' } }]; },
      null, 'waiting'],
    ['it is ready to merge', (s, pr) => setReady(s, pr), 'hack-pipeline.yml', 'next in line'],
    ['it is ready too, and the queue takes both', (s, pr) => setReady(s, pr), null, 'next in line'],
  ];
  const pulls = rows.map(([title, prepare]) => {
    const pull = repo.addPull({ title });
    repo.change((s) => prepare(s, s.pulls.at(-1)));
    return pull;
  });

  const run = sweep(repo);

  assert.equal(run.code, 0, run.err);
  assert.deepEqual(started(repo), rows.flatMap(([, , workflow], i) => (workflow ? [`${workflow} ${pulls[i].number}`] : [])));
  const { statuses, calls } = repo.read();
  const read = calls.filter((call) => call.path === 'graphql').map((call) => call.body.variables.n);
  const says = ({ number, head }) => (read.includes(number)
    ? statuses[head.sha]?.find((s) => s.context === 'hack-merge')?.description.split(/[:,]/)[0] : 'not read');
  assert.deepEqual(rows.map(([what], i) => [what, says(pulls[i])]), rows.map(([what, , , words]) => [what, words]));
});

test('when GitHub does not answer for a pull request, the next one gets its turn, and the exit code is 1', async (t) => {
  const repo = await makeTeam(t);
  const [unread, refused, next] = [repo.addPull(), repo.addPull(), repo.addPull()];
  repo.change((s) => { s.fail = ['graphql', '/statuses/'].map((match) => ({ match, status: 502, times: 3 })); });

  const run = sweep(repo);

  assert.equal(run.code, 1);
  assert.ok(run.err.includes(`could not read pull request #${unread.number}`), run.err);
  assert.ok(run.err.includes(`could not set the status hack-merge of pull request #${refused.number}`), run.err);
  assert.deepEqual(started(repo), [`hack-ci.yml ${refused.number}`, `hack-ci.yml ${next.number}`]);
});

test('the reviewer greptile is asked by comment, once per commit', async (t) => {
  const repo = await makeTeam(t);
  const ask = (sha) => `@greptileai review\n<!-- hack-nudge sha=${sha} -->`;
  const older = '0'.repeat(40);
  const [asked, pushed, quoted] = ['asked before', 'asked for an older commit', 'only a person asked'].map((title) => {
    const pr = repo.addPull({ title });
    repo.change((s) => setCi(s, pr, 'success', 16));
    return pr;
  });
  addComment(repo, asked.number, BOT, ask(asked.head.sha));
  addComment(repo, pushed.number, BOT, ask(older));
  addComment(repo, quoted.number, 'lantern-ben', ask(quoted.head.sha));

  const run = sweep(repo, { HACK_REVIEWER: 'greptile', HACK_REVIEWER_LOGIN: 'greptile-apps[bot]' });

  assert.equal(run.code, 0, run.err);
  assert.deepEqual(posts(repo, asked.number), [ask(asked.head.sha)]);
  assert.deepEqual(posts(repo, pushed.number), [ask(older), ask(pushed.head.sha)]);
  assert.deepEqual(posts(repo, quoted.number), [ask(quoted.head.sha)]);
  assert.deepEqual(started(repo), []);
});

test('a second sweep starts what has ended, and nothing that still runs or was posted', async (t) => {
  const repo = await makeTeam(t);
  addClaim(repo, { hours: 9 });
  const [untested, outdated] = ['no tests yet', 'tested with an older main'].map((title) => repo.addPull({ title }).number);
  repo.change((s) => setReady(s, s.pulls.at(-1), '0'.repeat(40)));
  const starts = [`hack-ci.yml ${untested}`, `hack-pipeline.yml ${outdated}`];

  assert.equal(sweep(repo).code, 0);
  assert.deepEqual(started(repo), starts);
  assert.equal(posts(repo, BOARD).length, 1, 'one release');

  const setRuns = (status) => repo.change((s) => {
    s.runs = [{ id: 1, display_title: `hack-ci #${untested}`, status }, { id: 2, display_title: `hack-pipeline #${outdated}`, status }];
  });
  const before = writes(repo).length;
  setRuns('queued');
  assert.equal(sweep(repo).code, 0);
  assert.deepEqual(writes(repo).slice(before), []);

  setRuns('completed');
  assert.equal(sweep(repo).code, 0);
  assert.deepEqual(started(repo), [...starts, ...starts]);
  assert.equal(posts(repo, BOARD).length, 1);
});

test('the label pause on the board stops everything, and each pull request says so', async (t) => {
  const repo = await makeTeam(t);
  addClaim(repo, { hours: 9 });
  const { head } = repo.addPull();
  repo.change((s) => {
    s.issues[0].labels = [{ name: 'pause' }];
    s.statuses = { [head.sha]: [{ context: 'hack-merge', state: 'pending', description: 'next in line', created_at: ago(5) }] };
  });

  const [, verify] = fs.readFileSync(path.join(repo.clone, '.github/workflows/hack-verify.yml'), 'utf8').split('- run: |\n');

  for (const run of [sweep(repo), repo.sh('bash', ['-ec', verify], { env: { GITHUB_REPOSITORY: 'acme/pantry' } })]) {
    assert.equal(run.code, 0, run.err);
    assert.match(run.out, /^paused, see the board issue/);
  }
  assert.deepEqual(writes(repo).map((call) => call.path), [`repos/acme/pantry/statuses/${head.sha}`]);
  assert.equal(repo.read().statuses[head.sha].at(-1).description, 'waiting: everything is paused, see the board issue');
});
