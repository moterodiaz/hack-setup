// Tests for ci.sh: which areas are tested, and what becomes of the result.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo } from './helpers.mjs';

const BOT = 'github-actions[bot]';
const PIPELINE = 'hack-pipeline.yml';

async function newRepo(t, options) {
  const repo = await makeRepo(options);
  t.after(() => repo.clean());
  return repo;
}

// Runs ci.sh the way hack-ci.yml does. `outputs`: what the next jobs get, `log`: its notices and errors.
function ci(repo, args, env) {
  const file = path.join(repo.dir, 'outputs');
  fs.writeFileSync(file, '');
  const always = { GITHUB_OUTPUT: file, GITHUB_RUN_ID: '1', HACK_REQUIRED_CHECK: 'hack/ci', STUB_GH_LOGIN: BOT, HACK_RETRY_SECONDS: '0' };
  const run = repo.sh('.github/hack/ci.sh', args.map(String), { env: { ...always, ...env } });
  const log = (run.out + run.err).split('\n').filter((line) => /^(::notice::|ci: )/.test(line));
  return { ...run, log, outputs: fs.readFileSync(file, 'utf8').split('\n').slice(0, -1) };
}

// Forgets what earlier runs did. `fail` lists requests that GitHub does not answer.
function reset(repo, fail = []) {
  repo.change((s) => Object.assign(s, { statuses: {}, dispatches: [], fail }));
}

// What ci.sh did for a commit: its statuses, then the workflows it started.
function done(repo, sha) {
  const { statuses, dispatches } = repo.read();
  const posted = (statuses[sha] || []).map((s) => {
    assert.deepEqual([s.context, s.target_url], ['hack/ci', 'https://github.com/acme/pantry/actions/runs/1']);
    return `${s.state}: ${s.description}`;
  });
  return [...posted, ...dispatches.map((d) => `${d.workflow} ${d.inputs.pr}`)];
}

test('plan tests the areas that got or lost a file, and all areas when it cannot see what changed', async (t) => {
  // In main the area of web/ is called site, and a change of its files concerns all areas. The first pull request changes both.
  const lists = (area, hot) => ({ '.hack/hot.tsv': hot,
    '.hack/areas.tsv': `api\tapi/\ttrue\n${area}\tweb/\ttrue\nml\tml/\ttrue\ndocs\tdocs/\t\n` });
  const repo = await newRepo(t, { files: { 'web/map.js': 'a map\n', ...lists('site', 'web/\thot\n') } });
  repo.git('mv', 'web', 'api'); // Every row but the last two is about this move, so the area web is tested too.
  const files = { ...lists('web', ''), '.hack/team.tsv': '', '.github/hack/route.sh': 'exit 1\n' };
  const { number, head: { sha: head }, base: { sha: base } } = repo.addPull({ branch: 'move', files });
  // The commit of a fork is not in the checkout: GitHub has it as refs/pull/N/head, and a private repository asks for a login.
  const inOrigin = (...args) => repo.git('--git-dir', repo.bare, ...args).out.trim();
  const fork = inOrigin('commit-tree', `${head}^{tree}`, '-p', base, '-m', 'from a fork');
  const other = repo.addPull({ head: { sha: fork, ref: 'patch-1', repo: { full_name: 'someone/pantry' } } }).number;
  inOrigin('update-ref', `refs/pull/${other}/head`, fork);
  // With these two the lists of main count: one is in conflict with the branch that it is for, and one deletes a list.
  const change = { 'web/map.js': 'another map\n' };
  const clash = repo.addPull({ base: { ref: 'move' }, files: { ...change, ...lists('maps', '') } });
  repo.git('rm', '-q', '.hack/hot.tsv');
  const noHot = repo.addPull({ files: change });
  const all = ['api', 'web', 'ml', 'docs'];
  const inMain = ['api', 'site', 'ml'];
  const rows = [
    // Event and its values, commit to test, commit to merge into it, areas, status
    [{ EVENT: 'pull_request', PR: number, HEAD_SHA: head, BASE_REF: 'main' }, base, head, ['api', 'web'], [`pending: testing with main ${base}`]],
    [{ EVENT: 'workflow_dispatch', PR: number }, base, head, ['api', 'web'], [`pending: re-testing with main ${base}`]],
    [{ EVENT: 'workflow_dispatch', PR: other }, base, fork, ['api', 'web'], [`pending: re-testing with main ${base}`]],
    [{ EVENT: 'push', GITHUB_SHA: head, BEFORE: base }, head, '', ['api', 'web'], []],
    [{ EVENT: 'push', GITHUB_SHA: head, BEFORE: '0'.repeat(40) }, head, '', all, []],
    [{ EVENT: 'push', GITHUB_SHA: head, BEFORE: 'f'.repeat(40) }, head, '', all, []],
    [{ EVENT: 'workflow_dispatch', PR: clash.number }, head, clash.head.sha, inMain, [`pending: re-testing with move ${head}`]],
    [{ EVENT: 'workflow_dispatch', PR: noHot.number }, base, noHot.head.sha, inMain, [`pending: re-testing with main ${base}`]],
  ];
  for (const [env, ref, merge, areas, status] of rows) {
    const what = JSON.stringify(env);
    reset(repo);
    // GitHub checks out the default branch for a run that somebody started, and the change for all others.
    const checkout = env.EVENT === 'workflow_dispatch' ? base : head;
    repo.git('checkout', '-qf', checkout);
    const run = ci(repo, ['plan', env.PR || ''], { ...env, GIT_TRACE2: '1' });
    assert.equal(run.code, 0, `${what}: ${run.err}`);
    assert.deepEqual(run.outputs, [`ref=${ref}`, `merge=${merge}`, `areas=${JSON.stringify(areas)}`], what);
    assert.deepEqual(done(repo, merge || head), status, what);
    const fetched = /credential\.helper=.*gh auth git-credential.* fetch -q origin refs\/pull\/(\d+)\/head/.exec(run.err);
    assert.equal(fetched?.[1], env.PR === other ? String(other) : undefined, what);
    // The token of a started run can post statuses, so nothing but the two lists may come from a pull request.
    assert.equal(repo.git('diff', '--name-only', checkout, '--', '.', ':!.hack/areas.tsv', ':!.hack/hot.tsv').out, '', what);
  }
});

test('plan names the areas of the default branch as it is now when a run of an older commit is started again', async (t) => {
  const list = (area) => `${area}\tweb/\ttrue\n`;
  const repo = await newRepo(t, { files: { '.hack/areas.tsv': list('old') } });
  const { number, head: { sha } } = repo.addPull({ files: { 'web/map.js': 'a map\n' } });
  fs.writeFileSync(path.join(repo.clone, '.hack/areas.tsv'), list('new'));
  repo.git('commit', '-qam', 'rename the area');
  assert.equal(repo.git('push', '-q', 'origin', 'main').code, 0);
  repo.git('checkout', '-q', sha);
  const run = ci(repo, ['plan', number], { EVENT: 'pull_request', HEAD_SHA: sha, BASE_REF: 'main' });
  assert.deepEqual([run.code, run.outputs.at(-1)], [0, 'areas=["new"]'], run.err);
});

test('plan stops when it cannot get the commit or post its status; only the token of a fork may fail to post', async (t) => {
  const repo = await newRepo(t);
  const { number, head } = repo.addPull({ files: { 'api/x.js': 'x' } });
  const rows = [
    // Event and its values, exit code, what the log says, number of outputs
    [{ EVENT: 'pull_request', HEAD_SHA: head.sha, BASE_REF: 'main' }, 0, '::notice::could not post status (this may be a fork pull request)', 3],
    [{ EVENT: 'workflow_dispatch' }, 1, `ci: cannot post the status of ${head.sha}`, 0],
    [{ EVENT: 'pull_request', HEAD_SHA: 'f'.repeat(40), BASE_REF: 'main' }, 1, 'ci: cannot fetch pull request head', 0],
  ];
  for (const [env, code, message, outputs] of rows) {
    reset(repo, [{ method: 'POST', match: '/statuses/', status: 403 }]);
    const run = ci(repo, ['plan', number], env);
    assert.deepEqual([run.code, run.log, run.outputs.length], [code, [message], outputs]);
  }
});

test('report posts the result with the tested commit and starts the pipeline', async (t) => {
  const repo = await newRepo(t);
  const { number, head, base } = repo.addPull();
  const rows = [
    // Result of plan, result of the tests, status
    ['success', 'success', `success: passed with main ${base.sha}`],
    ['success', 'skipped', `success: passed with main ${base.sha}`],
    ['success', 'failure', `failure: failed with main ${base.sha}`],
    ['success', 'cancelled', `failure: failed with main ${base.sha}`],
    ['failure', 'skipped', 'error: failed: the tests could not be planned'],
  ];
  for (const [PLAN, TEST, status] of rows) {
    reset(repo);
    const BASE_SHA = PLAN === 'success' ? base.sha : '';
    const run = ci(repo, ['report', number], { EVENT: 'pull_request', HEAD_SHA: head.sha, BASE_SHA, PLAN, TEST });
    assert.equal(run.code, 0, run.err);
    assert.deepEqual(done(repo, head.sha), [status, `${PIPELINE} ${number}`]);
  }
});

test('report on a run that somebody started asks GitHub what the pull request is', async (t) => {
  const repo = await newRepo(t);
  const { number, head, base } = repo.addPull();
  const passed = `success: passed with main ${base.sha}`;
  const noAnswer = [{ method: 'GET', match: `/pulls/${number}$`, status: 502 }];
  const fromFork = [`::notice::pull request #${number} is from a fork; posting status only`];
  const rows = [
    // What it is, change to it, requests that fail, HEAD_SHA, exit code, what the log says, what is done
    ['open', {}, [], '', 0, [], [passed, `${PIPELINE} ${number}`]],
    ['closed', { state: 'closed' }, [], '', 0, [`::notice::pull request #${number} is closed; skipping`], []],
    ['a fork', { repo: { full_name: 'someone/pantry' } }, [], '', 0, fromFork, [passed]],
    ['a deleted fork', { repo: null }, [], '', 0, fromFork, [passed]],
    ['unknown, the commit is known', {}, noAnswer, head.sha, 0, [], [passed, `${PIPELINE} ${number}`]],
    ['unknown', {}, noAnswer, '', 1, [`ci: cannot read pull request #${number}`], []],
  ];
  for (const [what, { state = 'open', repo: from = head.repo }, fail, HEAD_SHA, code, log, expected] of rows) {
    reset(repo, fail);
    repo.change((s) => Object.assign(s.pulls[0], { state, head: { ...head, repo: from } }));
    const env = { EVENT: 'workflow_dispatch', HEAD_SHA, BASE_SHA: base.sha, PLAN: 'success', TEST: 'success' };
    const run = ci(repo, ['report', number], env);
    assert.equal(run.code, code, `${what}: ${run.err}`);
    assert.deepEqual(run.log, log, what);
    assert.deepEqual(done(repo, head.sha), expected, what);
  }
});

test('report on a run that somebody started deletes only runs of our own workflows that wait for approval', async (t) => {
  const repo = await newRepo(t);
  const { number, head, base } = repo.addPull();
  const waiting = {
    path: '.github/workflows/hack-ci.yml', event: 'pull_request', conclusion: 'action_required', head_sha: head.sha, actor: { login: BOT },
  };
  const person = { login: 'lantern-ben' };
  const kept = [{ path: '.github/workflows/deploy.yml' }, { event: 'push' }, { conclusion: 'failure' }, { head_sha: base.sha }, { actor: person }];
  repo.change((s) => { s.runs = [{}, ...kept].map((change, id) => ({ id: id + 1, ...waiting, ...change })); });
  const env = { HEAD_SHA: head.sha, BASE_SHA: base.sha, PLAN: 'success', TEST: 'success' };
  const ids = () => repo.read().runs.map((run) => run.id);

  assert.equal(ci(repo, ['report', number], { ...env, EVENT: 'pull_request' }).code, 0);
  assert.deepEqual(ids(), [1, 2, 3, 4, 5, 6]);
  assert.equal(ci(repo, ['report', number], { ...env, EVENT: 'workflow_dispatch' }).code, 0);
  assert.deepEqual(ids(), [2, 3, 4, 5, 6]);
});

test('report fails when the pipeline cannot be started, unless it is not installed yet', async (t) => {
  const repo = await newRepo(t);
  const { number, head, base } = repo.addPull();
  const passed = `success: passed with main ${base.sha}`;
  const rows = [
    // What fails, exit code, what the log says
    [{ method: 'GET', match: `/${PIPELINE}$`, status: 404 }, 0, `::notice::${PIPELINE} is not registered yet; status was reported`],
    [{ method: 'POST', match: '/dispatches$', status: 502 }, 1, `ci: cannot dispatch ${PIPELINE} for #${number}`],
  ];
  for (const [fail, code, message] of rows) {
    reset(repo, [fail]);
    const env = { EVENT: 'pull_request', HEAD_SHA: head.sha, BASE_SHA: base.sha, PLAN: 'success', TEST: 'success' };
    const run = ci(repo, ['report', number], env);
    assert.deepEqual([run.code, run.log.at(-1)], [code, message]);
    assert.deepEqual(done(repo, head.sha), [passed]);
  }
});
