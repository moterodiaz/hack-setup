// Takes pull requests through the generated workflows, with real git, the pretend GitHub and a pretend Claude.
// A test does only what a person or GitHub does; everything else has to happen by itself.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildProtectionBody } from '../lib/protection.js';
import { actions, hasRuby } from './actions.mjs';
import { makeRepo } from './helpers.mjs';

const NAME = 'acme/pantry';
const ADA = 'lantern-ada';
const BEN = 'lantern-ben';
const CLAUDE = { CLAUDE_CODE_OAUTH_TOKEN: 'oauth' };
const example = fs.readFileSync(new URL('../examples/HACKATHON.md', import.meta.url), 'utf8');

// ---- what a person does ----

// On the pages of GitHub, or with gh.
async function ask({ repo }, login, method, route, body = {}) {
  const args = ['api', '-X', method, `repos/${NAME}/${route}`, '--input', '-'];
  const answer = await repo.shAsync('gh', args, { env: { STUB_GH_LOGIN: login }, input: JSON.stringify(body) });
  assert.equal(answer.code, 0, answer.err);
  return answer.out && JSON.parse(answer.out);
}

function git({ repo }, ...args) {
  const { code, out, err } = repo.git(...args);
  assert.equal(code, 0, `git ${args.join(' ')}: ${err}`);
  return out.trim();
}

const onGitHub = (github, ...args) => git(github, '--git-dir', github.repo.bare, ...args);

// A workflow of the team. Each command is a job, and waits for the one before. Its last job ends after hack-ci and the review.
function web(...commands) {
  const names = commands.map((_, i) => `job-${i + 1}`);
  const jobs = commands.map((run, i) => [names[i], { 'runs-on': 'ubuntu-latest', needs: names.slice(0, i), steps: [{ run }] }]);
  const workflow = { name: 'web', on: { pull_request: null, push: { branches: ['main'] } }, jobs: Object.fromEntries(jobs) };
  return { '.github/workflows/web.yml': JSON.stringify(workflow) }; // which is YAML too
}

// A repository as `apply` leaves it: the generated files, a message board, and a default branch that is protected.
async function start(t, { secrets = CLAUDE, hackathon = example, settings, files } = {}) {
  const collaborators = [ADA, BEN].map((login) => ({ login, permissions: { admin: login === ADA, push: true, pull: true } }));
  const repo = await makeRepo({ hackathon, files: { 'package.json': '{ "private": true }\n', ...files }, state: { collaborators } });
  t.after(() => repo.clean());
  repo.addIssue({ title: 'Message board' });
  repo.change((state) => Object.assign(state.repo, settings));
  const github = { repo };
  await ask(github, ADA, 'PUT', 'branches/main/protection', buildProtectionBody(null, 'ci'));
  github.hack = actions(repo, { secrets });
  return github;
}

function open(github, title, files, { from = NAME, ...rest } = {}) {
  const { repo, hack } = github;
  const { number, head } = repo.addPull({ title, files, ...rest });
  if (from !== NAME) {
    // The branch of a fork is not here. GitHub keeps its commits under refs/pull.
    onGitHub(github, 'update-ref', `refs/pull/${number}/head`, head.sha);
    onGitHub(github, 'update-ref', '-d', `refs/heads/${head.ref}`);
    repo.change(({ pulls }) => Object.assign(pulls.at(-1), { mergeable: 'MERGEABLE', head: { ...head, repo: { full_name: from } } }));
  }
  hack.event('pull_request', { action: 'opened', pr: number });
  return number;
}

function push(github, number, file, text) {
  const { ref } = github.repo.read().pulls.find((pull) => pull.number === number).head;
  git(github, 'checkout', '-q', ref);
  fs.writeFileSync(path.join(github.repo.clone, file), text);
  git(github, 'commit', '-qam', 'Another change');
  git(github, 'push', '-q', 'origin', ref);
  git(github, 'checkout', '-q', 'main');
}

async function review(github, number, event) {
  const { id } = await ask(github, BEN, 'POST', `pulls/${number}/reviews`, { event, body: 'I read it.' });
  github.hack.event('pull_request_review', { action: 'submitted', pr: number, actor: BEN });
  return id;
}

function sweep({ hack }) {
  hack.event('schedule', { schedule: '*/15 * * * *' });
  return hack.drain();
}

// ---- what is stored on GitHub ----

const count = (list) => Object.fromEntries([...new Set(list)].sort().map((text) => [text, list.filter((other) => other === text).length]));

// BASE is the commit that a pull request was merged onto, or the tip of main as long as it is open. HEAD is its own last commit.
function stored(github) {
  const { pulls, statuses = {}, allComments = [], refused = [] } = github.repo.read();
  const comments = (number) => allComments.filter((comment) => comment.issue_number === number).map(({ body }) => body);
  const show = ({ number, merged, state, head, labels, merge_commit_sha: commit }) => {
    const base = onGitHub(github, 'rev-parse', commit ? `${commit}^` : 'main');
    const status = (context) => {
      const last = statuses[head.sha]?.findLast((entry) => entry.context === context);
      return last ? `${last.state}: ${last.description}`.replace(base, 'BASE').replace(head.sha.slice(0, 7), 'HEAD') : 'none';
    };
    return [number, {
      state: merged ? 'merged' : state, ci: status('ci'), merge: status('hack-merge'), labels: labels.map(({ name }) => name).join(),
      comments: comments(number).length, calls: comments(number).filter((body) => body.startsWith('needs human')).length,
    }];
  };
  const { runs } = github.hack;
  return {
    pulls: Object.fromEntries(pulls.map(show)),
    board: count(comments(1).map((body) => /\[[A-Z-]+\].*?#\d+/.exec(body)?.[0] ?? body)),
    runs: count(runs.map(({ workflow, conclusion }) => `${workflow.replace('.yml', '')} ${conclusion}`)),
    failedJobs: runs.flatMap(({ workflow, pr, jobs }) =>
      Object.entries(jobs).filter(([, job]) => job.result === 'failure').map(([id]) => `${workflow} ${id} #${pr}`)),
    refusedCalls: [...new Set(refused.map((call) => call.replace(/[0-9a-f]{40}/, 'SHA')))],
  };
}

const MERGED = { state: 'merged', ci: 'success: passed with main BASE', merge: 'pending: next in line', labels: '', comments: 0, calls: 0 };
const CLEAN = { failedJobs: [], refusedCalls: [] };

describe('the whole pipeline', { concurrency: 3, skip: !hasRuby() && 'ruby is missing' }, () => {
  it('merges four pull requests, one with a failing test and one with a finding', async (t) => {
    const github = await start(t);
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' });
    open(github, 'Route', { 'api/route.js': "export const route = 'BROKEN';\n" });
    open(github, 'Map', { 'web/map.js': "export const map = 'BUG';\n" });
    open(github, 'Types', { 'contracts/types.ts': 'export type Pickup = string;\n' });
    await github.hack.drain();
    const end = stored(github);
    assert.deepEqual(end, {
      ...CLEAN,
      pulls: {
        2: MERGED,
        3: { ...MERGED, merge: 'none', comments: 1 }, // the run of another pull request merged it before its own had started
        4: { ...MERGED, comments: 1 },
        5: MERGED,
      },
      board: { '[MERGED] PR #2': 1, '[MERGED] PR #3': 1, '[MERGED] PR #4': 1, '[MERGED] PR #5': 1 },
      runs: {
        'hack-ci action_required': 2, 'hack-ci failure': 1, 'hack-ci success': 8,
        'hack-pipeline cancelled': 6, 'hack-pipeline success': 9,
        'hack-review action_required': 2, 'hack-review success': 6,
      },
      failedJobs: ['hack-ci.yml test #3'],
    });
    t.diagnostic(`${end.runs['hack-ci failure'] + end.runs['hack-ci success']} test runs for four pull requests`);
    assert.equal(onGitHub(github, 'show', 'main:api/route.js'), "export const route = 'repaired';");
    assert.equal(onGitHub(github, 'show', 'main:web/map.js'), "export const map = 'corrected';");
    git(github, 'pull', '-q', 'origin', 'main');
    const tests = github.repo.sh('tools/test', ['--all']);
    assert.equal(tests.code, 0, tests.out + tests.err);
  });

  it('tests the first setup pull request, and a person merges it', async (t) => {
    const github = await start(t);
    // The default branch has one empty commit and no protection. The generated files are in the pull request.
    git(github, 'reset', '-q', '--soft', git(github, 'commit-tree', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', '-m', 'Start'));
    git(github, 'push', '-q', '--force', 'origin', 'main');
    github.repo.change((state) => { delete state.protection; });
    github.hack = actions(github.repo, { secrets: CLAUDE });
    open(github, 'Set up the pipeline');
    await github.hack.drain();
    const pull = { ...MERGED, state: 'open', merge: 'none' };
    assert.deepEqual(stored(github), { ...CLEAN, pulls: { 2: pull }, board: {}, runs: { 'hack-ci success': 1, 'hack-review success': 1 } });
    await ask(github, ADA, 'PUT', 'pulls/2/merge');
    await github.hack.drain();
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: { ...pull, state: 'merged' } },
      board: { '[MERGED] PR #2': 1 },
      runs: { 'hack-ci success': 2, 'hack-pipeline success': 1, 'hack-review success': 1 },
    });
  });

  it('says once that the Claude credential is missing, and merges after the approval of a teammate', async (t) => {
    const github = await start(t, { secrets: {} });
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' });
    await github.hack.drain();
    push(github, 2, 'web/menu.js', 'export const menu = 2;\n');
    await github.hack.drain();
    const pull = { ...MERGED, comments: 1 };
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: { ...pull, state: 'open', merge: 'pending: waiting: review of HEAD' } },
      board: {},
      runs: { 'hack-ci success': 2, 'hack-pipeline success': 2, 'hack-review success': 2 },
    });
    const [{ body }] = github.repo.read().allComments;
    assert.match(body, /^There is no Claude credential for the bots\. .* an approving review by a teammate counts\./);
    await review(github, 2, 'APPROVE');
    await github.hack.drain();
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: pull },
      board: { '[MERGED] PR #2': 1 },
      runs: { 'hack-ci success': 2, 'hack-pipeline success': 3, 'hack-review success': 2 },
    });
  });

  it('tests a fork of a public repository without rights, and asks a person once', async (t) => {
    const github = await start(t, { settings: { private: false } });
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' }, { from: 'stranger/pantry', author: 'stranger' });
    await github.hack.drain();
    const pull = { state: 'open', ci: 'none', merge: 'none', labels: '', comments: 0, calls: 0 };
    const refusedCalls = ['api -X POST repos/acme/pantry/statuses/SHA']; // the status "testing", which nobody needs here
    const runs = { 'hack-ci success': 1, 'hack-review skipped': 1 };
    assert.deepEqual(stored(github), { ...CLEAN, pulls: { 2: pull }, board: {}, runs, refusedCalls });

    await sweep(github);
    await sweep(github);
    const called = { ...pull, merge: 'failure: needs a person: comes from a fork', labels: 'needs-human', comments: 1, calls: 1 };
    const board = { '[NEEDS-HUMAN] @stranger PR #2': 1 };
    Object.assign(runs, { 'hack-pipeline success': 1, 'hack-sweeper success': 2 });
    assert.deepEqual(stored(github), { ...CLEAN, pulls: { 2: called }, board, runs, refusedCalls });

    // The comment names this command, and then the person merges.
    assert.match(github.repo.read().allComments.find((comment) => comment.issue_number === 2).body, /gh workflow run hack-ci\.yml -f pr=2\./);
    await ask(github, ADA, 'POST', 'actions/workflows/hack-ci.yml/dispatches', { ref: 'main', inputs: { pr: '2' } });
    await github.hack.drain();
    await ask(github, ADA, 'PUT', 'pulls/2/merge');
    await github.hack.drain();
    Object.assign(runs, { 'hack-ci success': 3, 'hack-pipeline skipped': 1 });
    const merged = { ...called, state: 'merged', ci: 'success: passed with main BASE' };
    assert.deepEqual(stored(github), { ...CLEAN, pulls: { 2: merged }, board, runs, refusedCalls });
  });

  it('tests a fork of a private repository when a person starts the tests', async (t) => {
    const github = await start(t);
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' }, { from: 'stranger/pantry', author: 'stranger' });
    await ask(github, ADA, 'POST', 'actions/workflows/hack-ci.yml/dispatches', { ref: 'main', inputs: { pr: '2' } });
    await github.hack.drain();
    const refusedCalls = ['api -X POST repos/acme/pantry/statuses/SHA']; // of the run that the fork has started
    const runs = { 'hack-ci success': 2, 'hack-review skipped': 1 };
    assert.deepEqual(stored(github), { ...CLEAN, pulls: { 2: { ...MERGED, state: 'open', merge: 'none' } }, board: {}, runs, refusedCalls });
  });

  it('merges without a reviewer and a fixer when the tests pass, and says why it waits when they fail', async (t) => {
    const hackathon = example.replace('- Reviewer: claude', '- Reviewer: none').replace('- Fixer: claude', '- Fixer: none');
    const github = await start(t, { hackathon, secrets: {} });
    open(github, 'Route', { 'api/route.js': "export const route = 'BROKEN';\n" });
    open(github, 'Notes', { 'docs/notes.md': 'No area has this file, so there is nothing to test.\n' });
    await github.hack.drain();
    const { pulls, ...rest } = stored(github);
    assert.match(pulls[2].ci, /^failure: failed with main [0-9a-f]{40}$/); // main has moved since: the other one is merged
    assert.deepEqual({ pulls: { ...pulls, 2: { ...pulls[2], ci: 'failure' } }, ...rest }, {
      pulls: {
        2: { ...MERGED, state: 'open', ci: 'failure', merge: 'pending: waiting: ci failed; the fix bot is off' },
        3: MERGED,
      },
      board: { '[MERGED] PR #3': 1 },
      runs: { 'hack-ci failure': 1, 'hack-ci success': 1, 'hack-pipeline success': 2 },
      failedJobs: ['hack-ci.yml test #2'],
      refusedCalls: [],
    });
  });

  it('tests nothing twice when the fix bot pushes with BOT_PUSH_TOKEN', async (t) => {
    const github = await start(t, { secrets: { ...CLAUDE, BOT_PUSH_TOKEN: 'ghp_ada' } });
    open(github, 'Route', { 'api/route.js': "export const route = 'BROKEN';\n" });
    await github.hack.drain();
    const tested = github.hack.runs.filter(({ workflow }) => workflow === 'hack-ci.yml').map(({ jobs }) => jobs.plan.steps.at(-1).log);
    assert.deepEqual(tested, [...new Set(tested)]); // the default branch, the commit and the areas
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: { ...MERGED, comments: 1 } },
      board: { '[MERGED] PR #2': 1 },
      // The last run of hack-ci tests main after the merge, and the last one of hack-pipeline finds the work after it done.
      runs: { 'hack-ci failure': 1, 'hack-ci success': 2, 'hack-pipeline cancelled': 2, 'hack-pipeline success': 3, 'hack-review success': 2 },
      failedJobs: ['hack-ci.yml test #2'],
    });
  });

  it('waits for the last job of a workflow of the team, and then goes on by itself', async (t) => {
    const github = await start(t, { files: web('true', 'true') });
    // For the default branch that workflow runs too, and there nothing waits for it.
    git(github, 'commit', '-q', '--allow-empty', '-m', 'Notes');
    git(github, 'push', '-q', 'origin', 'main');
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' });
    const { hack } = github;
    await hack.drain({ until: () => hack.runs.some(({ workflow, conclusion }) => workflow === 'hack-pipeline.yml' && conclusion === 'success') });
    assert.deepEqual(stored(github).pulls, { 2: { ...MERGED, state: 'open', merge: 'pending: waiting: web is running' } });
    await hack.drain();
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: MERGED },
      board: { '[MERGED] PR #2': 1 },
      runs: { 'hack-ci success': 2, 'hack-pipeline cancelled': 1, 'hack-pipeline success': 2, 'hack-review success': 1, 'web success': 2 },
    });
  });

  it('pushes the fix and merges it although BOT_PUSH_TOKEN has expired, and names the secret', async (t) => {
    const github = await start(t, { secrets: { ...CLAUDE, BOT_PUSH_TOKEN: 'ghp_ada' } });
    // GitHub does not know the token any more, neither for git nor for the merge.
    const refusal = { match: '/merge$', method: 'PUT', status: 401, message: 'Bad credentials', times: 1 };
    github.repo.change((state) => Object.assign(state, { tokens: {}, fail: [refusal] }));
    open(github, 'Route', { 'api/route.js': "export const route = 'BROKEN';\n" });
    await github.hack.drain();
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: { ...MERGED, comments: 1 } },
      board: { '[MERGED] PR #2': 1 },
      runs: {
        'hack-ci action_required': 1, 'hack-ci failure': 1, 'hack-ci success': 1,
        'hack-pipeline cancelled': 2, 'hack-pipeline success': 2,
        'hack-review action_required': 1, 'hack-review success': 2,
      },
      failedJobs: ['hack-ci.yml test #2'],
    });
    const logs = github.hack.runs.flatMap(({ jobs }) => Object.entries(jobs)).flatMap(([job, { steps }]) => steps.map(({ log }) => [job, log]));
    const warnings = logs.flatMap(([job, log]) => (log.match(/^::warning::.*BOT_PUSH_TOKEN/gm) ?? []).map(() => job));
    assert.deepEqual(warnings, ['publish', 'queue']);
    assert.doesNotMatch(logs.join('\n'), /ghp_ada/);
  });

  it('merges after one fix when a test of the team fails only now and then', async (t) => {
    // Its second attempt ends after hack-ci, and after the pipeline that hack-ci starts.
    const github = await start(t, { files: web('true', '[ "$GITHUB_RUN_ATTEMPT" -gt 1 ]', 'true', 'true') });
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' });
    await github.hack.drain();
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: { ...MERGED, comments: 1 } },
      board: { '[MERGED] PR #2': 1 },
      runs: {
        'hack-ci success': 2, 'hack-pipeline cancelled': 1, 'hack-pipeline success': 4, 'hack-review success': 1,
        'web failure': 1, 'web success': 1,
      },
      failedJobs: ['web.yml job-2 #2'],
    });
  });

  it('calls a person after one fix when a test of the team keeps failing', async (t) => {
    const github = await start(t, { files: web('true', 'false') });
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' });
    await github.hack.drain();
    const merge = 'failure: needs a person: ci is still red, and the fix bot found nothing to change';
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: { ...MERGED, state: 'open', merge, labels: 'needs-human', comments: 2, calls: 1 } },
      board: { '[NEEDS-HUMAN] @lantern-ada PR #2': 1 },
      runs: {
        'hack-ci success': 2, 'hack-pipeline cancelled': 2, 'hack-pipeline success': 3, 'hack-review success': 1,
        'web failure': 2,
      },
      failedJobs: ['web.yml job-2 #2', 'web.yml job-2 #2'],
    });
  });

  it('goes on with the sweeper when GitHub loses a dispatch, and a second sweep does nothing', async (t) => {
    const github = await start(t);
    const { repo, hack } = github;
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' });
    for (const name of ['hack-ci.yml', 'hack-review.yml']) {
      await hack.drain({ until: () => repo.read().dispatches?.length > 0 });
      const started = repo.read().dispatches.map(({ workflow }) => workflow);
      assert.deepEqual([hack.runs.at(-1).workflow, started], [name, ['hack-pipeline.yml']]);
      repo.change((state) => { state.dispatches = []; }); // lost
    }
    await hack.drain();
    const runs = { 'hack-ci success': 1, 'hack-review success': 1 };
    assert.deepEqual(stored(github), { ...CLEAN, pulls: { 2: { ...MERGED, state: 'open', merge: 'none' } }, board: {}, runs });

    await sweep(github);
    const end = { ...CLEAN, pulls: { 2: MERGED }, board: { '[MERGED] PR #2': 1 } };
    assert.deepEqual(stored(github), { ...end, runs: { ...runs, 'hack-pipeline success': 1, 'hack-sweeper success': 1 } });
    await sweep(github);
    assert.deepEqual(stored(github), { ...end, runs: { ...runs, 'hack-pipeline success': 1, 'hack-sweeper success': 2 } });
  });

  it('solves a conflict and keeps the commits of both authors', async (t) => {
    const github = await start(t, { files: { 'web/list.js': '// pickups\n' } });
    open(github, 'First', { 'web/list.js': '// pickups\nexport const first = 1;\n' });
    open(github, 'Second', { 'web/list.js': '// pickups\nexport const second = 2;\n' });
    const written = github.repo.read().pulls[1].head.sha;
    await github.hack.drain();
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: MERGED, 3: { ...MERGED, comments: 1 } },
      board: { '[MERGED] PR #2': 1, '[MERGED] PR #3': 1 },
      runs: {
        'hack-ci action_required': 1, 'hack-ci success': 3,
        'hack-pipeline cancelled': 4, 'hack-pipeline success': 3,
        'hack-review action_required': 1, 'hack-review success': 3,
      },
    });
    const [first, second] = github.repo.read().pulls;
    onGitHub(github, 'merge-base', '--is-ancestor', written, second.head.sha);
    onGitHub(github, 'merge-base', '--is-ancestor', first.merge_commit_sha, second.head.sha);
    const lines = onGitHub(github, 'show', 'main:web/list.js').split('\n').sort();
    assert.deepEqual(lines, ['// pickups', 'export const first = 1;', 'export const second = 2;']);
  });

  it('waits while a teammate asks for changes, keeps the review of Claude, and goes on after the dismissal', async (t) => {
    const github = await start(t);
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' });
    const id = await review(github, 2, 'REQUEST_CHANGES');
    await github.hack.drain();
    const pull = { ...MERGED, state: 'open', merge: 'pending: waiting: changes requested by @lantern-ben' };
    const waiting = { ...CLEAN, pulls: { 2: pull }, board: {} };
    const runs = { 'hack-ci success': 1, 'hack-pipeline cancelled': 2, 'hack-pipeline success': 1, 'hack-review success': 1 };
    assert.deepEqual(stored(github), { ...waiting, runs });

    // The author takes a new commit of main into the branch. The change is the same, so Claude does not read it again.
    const { ref } = github.repo.read().pulls[0].head;
    for (const command of [
      'commit -q --allow-empty -m Notes', 'push -q origin main',
      `checkout -q ${ref}`, 'merge -q main -m Update', `push -q origin ${ref}`, 'checkout -q main',
    ]) git(github, ...command.split(' '));
    await github.hack.drain();
    const readers = github.hack.runs.filter(({ workflow }) => workflow === 'hack-review.yml').map(({ jobs }) => jobs.review.steps[2]);
    assert.deepEqual(readers.map(({ name, outcome }) => `${name}: ${outcome}`), ['Run reviewer: success', 'Run reviewer: skipped']);
    Object.assign(runs, { 'hack-ci success': 3, 'hack-pipeline cancelled': 3, 'hack-pipeline success': 2, 'hack-review success': 2 });
    assert.deepEqual(stored(github), { ...waiting, runs });

    await ask(github, ADA, 'PUT', `pulls/2/reviews/${id}/dismissals`, { message: 'We talked about it.' });
    github.hack.event('pull_request_review', { action: 'dismissed', pr: 2, actor: ADA });
    await github.hack.drain();
    assert.deepEqual(stored(github), {
      ...CLEAN,
      pulls: { 2: MERGED },
      board: { '[MERGED] PR #2': 1 },
      runs: { ...runs, 'hack-pipeline success': 3 },
    });
  });

  it('posts a summary with the open pull requests', async (t) => {
    const github = await start(t, { secrets: {} });
    open(github, 'Menu', { 'web/menu.js': 'export const menu = 1;\n' });
    await github.hack.drain();
    github.hack.event('schedule', { schedule: '0 */3 * * *' });
    await github.hack.drain();
    const { body } = github.repo.read().allComments.at(-1);
    assert.match(body.split('### Open pull requests')[1], /^\| #2 \| lantern-ada \| waiting: review of \w{7} \| - \|$/m);
    assert.deepEqual(stored(github).refusedCalls, []);
  });

  it('checks the integrations', async (t) => {
    const github = await start(t);
    const { repo } = github;
    const bin = path.join(repo.dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/bash\n[[ "$*" == *"Bearer good "* ]]\n', { mode: 0o755 });
    github.hack = actions(repo, { secrets: { NORTHWIND_MAPS_KEY: 'good', QUILLSTACK_API_KEY: 'wrong' }, bin });
    for (const key of ['maps', 'llm', 'pay']) {
      repo.addIssue({ title: key, body: `<!-- hack-setup:key=prereq:${key} -->`, labels: [{ name: 'prereq' }] });
    }
    github.hack.event('schedule', { schedule: '23 */6 * * *' });
    await github.hack.drain();
    const { issues, allComments, refused } = repo.read();
    const integrations = issues.slice(1).map(({ state, labels }) => `${state} ${labels.map((label) => label.name ?? label)}`);
    assert.deepEqual(integrations, ['closed prereq,verified', 'open prereq', 'open prereq']); // passed, failed, no secret
    const posts = allComments.map((comment) => `#${comment.issue_number} ${/\[[A-Z-]+\] \w+/.exec(comment.body)[0]}`);
    const { conclusion } = github.hack.runs[0]; // the failed one shows only here, because its issue is open already
    assert.deepEqual([posts, refused, conclusion], [['#2 [VERIFIED] maps'], undefined, 'failure']);
  });
});
