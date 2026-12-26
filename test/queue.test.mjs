// queue.sh, route.sh and post-merge.sh against the pretend GitHub in test/stub/gh, called as hack-pipeline.yml calls them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo } from './helpers.mjs';

const BOT = 'github-actions[bot]';
const TAG = "[hack-setup's sweeper]";
const PULL_MAIN = 'Pull main before your next push: git pull --no-rebase origin main';
const OLDER = 'a87ff679a2f3e71d9181a67b7542122c1e9d6c04';
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');

// A repository with the board as issue #1. ada and ben can push to it, cleo stands only in team.tsv.
async function start(t) {
  const repo = await makeRepo();
  t.after(() => repo.clean());
  repo.addIssue({ title: 'Board' });
  repo.change((s) => Object.assign(s, { collaborators: ['lantern-ada', 'lantern-ben'], statuses: {}, allComments: [], fail: [] }));

  const run = async (script, args, { code = 0, ...env } = {}) => {
    const r = await repo.shAsync(path.join(repo.clone, '.github/hack', script), args.map(String),
      { env: { STUB_GH_LOGIN: BOT, GITHUB_RUN_ID: '77', HACK_RETRY_SECONDS: '0', ...env } });
    assert.equal(r.code, code, r.err);
    // What the scripts say, without the messages of gh itself.
    return { out: r.out, said: r.err.split('\n').filter((line) => /^(queue|route|post-merge): /.test(line)) };
  };
  const pullOf = (n) => repo.read().pulls.find((p) => p.number === n);
  return {
    repo, pullOf,
    queue: (env) => run('queue.sh', [], env),
    route: (n, env) => run('route.sh', [n], env),
    postMerge: (n, env) => run('post-merge.sh', [n], env),

    // A pull request of ada that is ready to merge: tested with the present main, reviewed by the bot. Gives its number.
    // move: the old and the new name of a file.
    pull({ change = () => {}, move, ...values } = {}) {
      if (move) fs.renameSync(...move.map((name) => path.join(repo.clone, name)));
      const files = { [`page-${repo.read().nextIssue}.html`]: 'x' };
      const { number, head, base } = repo.addPull({ title: 'Opening hours', files, ...values });
      const marker = `<!-- hack-review sha=${head.sha} -->`;
      repo.change((s) => {
        const pr = s.pulls.find((p) => p.number === number);
        const statuses = [{ context: 'ci', state: 'success', description: `passed with main ${base.sha}`, created_at: at(5) }];
        pr.reviews.push({ state: 'COMMENTED', author: { login: BOT }, commit_id: head.sha, body: marker });
        s.statuses[head.sha] = statuses;
        change(pr, s, statuses);
      });
      return number;
    },
    fail: (match, status, message = 'Server Error', more) => repo.change((s) => s.fail.push({ match, status, message, ...more })),
    // Each of these fails twice, and then it works.
    failTwice: (...calls) => repo.change((s) => calls.forEach((call) => {
      const [method, match] = call.split(' ');
      s.fail.push({ method, match, status: 502, message: 'Bad Gateway', times: 2 });
    })),
    // Puts a gh in front of the pretend one: for the calls that fit, script answers. Gives the environment with it.
    inFront(calls, script) {
      fs.mkdirSync(path.join(repo.dir, 'bin'));
      const text = `#!/bin/bash\nPATH="\${PATH#*:}"\ncase "$*" in ${calls})\n${script} ;;\nesac\nexec gh "$@"\n`;
      fs.writeFileSync(path.join(repo.dir, 'bin/gh'), text, { mode: 0o755 });
      return { PATH: `${repo.dir}/bin:${repo.env.PATH}` };
    },

    // What is stored on GitHub.
    merged: () => repo.read().pulls.filter((p) => p.merged).map((p) => p.number),
    started: () => (repo.read().dispatches || []).map((d) => `${d.workflow} ${d.inputs.pr}`),
    statuses: (n, context) => repo.read().statuses[pullOf(n).head.sha].filter((s) => s.context === context)
      .map((s) => `${s.state} ${s.description}`),
    labels: (n) => [...repo.read().pulls, ...repo.read().issues].find((x) => x.number === n).labels.map((l) => l.name),
    comments: (n) => repo.read().allComments.filter((c) => c.issue_number === n).map((c) => c.body),
  };
}

// Changes of that pull request.
const all = (...changes) => (...given) => changes.forEach((change) => change(...given));
const ci = (values) => (pr, s, statuses) => Object.assign(statuses[0], values);
const comment = (body, minutesAgo) => (pr, s) =>
  s.allComments.push({ issue_number: pr.number, body, user: { login: BOT }, created_at: at(minutesAgo) });
const attempt = (minutesAgo) => comment(`Fixed. <!-- hack-fix sha=${OLDER} reason=ci pushed=true -->`, minutesAgo);
const thread = (login) => (pr) => pr.threads.push({ id: 'PRRT_1', isResolved: false, path: 'src/hours.js', line: 1,
  comments: [{ author: { login }, body: 'Close at six.', createdAt: at(9) }] });
const workflow = (name, conclusion) => (pr, s) => { s.suites = { [pr.head.sha]: [{ workflow: name, run_id: 7, conclusion }] }; };
const fork = (pr) => { pr.head.repo.full_name = 'passer-by/pantry'; };

describe('queue.sh', { concurrency: 4 }, () => {
  test('merges the lowest number, tests the next one again with the new main, and stops there', async (t) => {
    const github = await start(t);
    github.repo.change((s) => { s.nextIssue = 9; });
    assert.deepEqual([github.pull(), github.pull(), github.pull()], [9, 10, 11]);
    // GitHub lists the newest first.
    github.repo.change((s) => s.pulls.reverse());
    assert.deepEqual((await github.queue()).said, []);
    assert.deepEqual(github.merged(), [9]);
    assert.deepEqual(github.started(), ['hack-ci.yml 10']);
    assert.equal(github.statuses(10, 'ci').at(-1), `pending re-testing with main ${github.pullOf(9).merge_commit_sha}`);
    assert.equal(github.statuses(11, 'ci').length, 1);
    assert.deepEqual(github.comments(1), [`${TAG} [MERGED] PR #9 Opening hours (by @lantern-ada). ${PULL_MAIN}`]);
  });

  test('waits for a second test that is running', async (t) => {
    const github = await start(t);
    github.pull({ change: ci({ state: 'pending', description: 're-testing with main' }) });
    github.pull();
    await github.queue();
    assert.deepEqual([github.merged(), github.started()], [[], []]);
  });

  test('goes past a pull request that waits for something else, and past those that cannot be read', async (t) => {
    const github = await start(t);
    github.pull({ change: ci({ state: 'pending', description: 'testing with main' }) });
    assert.deepEqual([github.pull(), github.pull(), github.pull()], [3, 4, 5]);
    // GitHub leaves out the threads of #3 and the checks of #4.
    const env = github.inFront('*graphql*n=[34]', `gh "$@" | jq '.data.repository.pullRequest |= if .headRefName == "pr-3"
      then .reviewThreads = null else .commits.nodes[0].commit.statusCheckRollup.contexts = null end'; exit 0`);
    assert.deepEqual((await github.queue(env)).said, [3, 4].flatMap((n) => [
      `queue: GitHub left out a part of pull request #${n}`, `queue: cannot read facts for PR #${n}; skipping`]));
    assert.deepEqual(github.merged(), [5]);
  });

  test('asks nothing about pull requests from forks, also when the fork was deleted', async (t) => {
    const github = await start(t);
    github.pull({ change: fork });
    github.pull({ change: (pr) => { pr.head.repo = null; } });
    assert.equal(github.pull(), 4);
    assert.deepEqual((await github.queue()).said, []);
    assert.deepEqual(github.merged(), [4]);
    const asked = github.repo.read().calls.filter((call) => call.path === 'graphql').map((call) => call.body.variables.n);
    assert.deepEqual([...new Set(asked)], [4]);
  });

  test('does not merge the next one while GitHub still shows the old main: a new run looks again', async (t) => {
    const github = await start(t);
    const { base } = github.pullOf(github.pull());
    assert.equal(github.pull(), 3);
    const env = github.inFront('*graphql*n=3',
      `gh "$@" | jq '.data.repository.pullRequest.baseRef.target.oid = "${base.sha}"'; exit 0`);
    await github.queue(env);
    assert.deepEqual([github.merged(), github.started()], [[2], ['hack-pipeline.yml 3']]);
  });

  test('starts the fix bot for a conflict that its own merge made, not for an older one', async (t) => {
    const github = await start(t);
    github.pull({ mergeable: 'CONFLICTING' });
    const first = github.pull({ files: { 'src/hours.js': 'nine to five\n' } });
    const second = github.pull({ files: { 'src/hours.js': 'ten to six\n' } });
    await github.queue();
    assert.deepEqual(github.merged(), [first]);
    assert.deepEqual(github.started(), [`hack-pipeline.yml ${second}`]);
  });

  test('writes no status when the new test cannot start: it would look like a running one', async (t) => {
    const github = await start(t);
    const n = github.pull({ change: ci({ description: `passed with main ${OLDER}` }) });
    github.fail('hack-ci.yml/dispatches', 500);
    const { said } = await github.queue();
    assert.deepEqual(said, [`queue: cannot start hack-ci.yml for PR #${n}`]);
    assert.deepEqual(github.statuses(n, 'ci'), [`success passed with main ${OLDER}`]);
  });

  test('uses MERGE_TOKEN for the merge and for nothing else', async (t) => {
    const github = await start(t);
    github.pull();
    await github.queue({ MERGE_TOKEN: 'token-for-merges' });
    const tokens = github.repo.read().calls.map((c) => `${c.token}${c.path.endsWith('/merge') ? ' merges' : ''}`);
    assert.deepEqual([...new Set(tokens)].sort(), ['stub-token', 'token-for-merges merges']);
  });

  test('goes on without the secret BOT_PUSH_TOKEN when it has expired, and says so once', async (t) => {
    const github = await start(t);
    github.pull();
    github.pull();
    github.fail('/pulls/2/merge', 401, 'Bad credentials', { times: 1 });
    github.fail('/pulls/2/merge', 405, 'Required status check is failing');
    assert.equal((await github.queue({ MERGE_TOKEN: 'expired' })).out, '::warning::GitHub does not accept the secret '
      + 'BOT_PUSH_TOKEN. It may have expired, so store a new one. The queue goes on without it.\n');
    const merges = github.repo.read().calls.filter((c) => c.method === 'PUT').map((c) => c.token);
    assert.deepEqual([github.merged(), merges], [[3], ['expired', 'stub-token', 'stub-token']]);
  });

  test('goes on as after any merge when GitHub answers with an error and merges 20 seconds later', async (t) => {
    const github = await start(t);
    github.pull();
    const env = github.inFront('*pulls/2/merge*', `if [[ "$*" == *PUT* ]]; then echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1; fi
      if [ "$(awk '{ s += $1 } END { print s }' "$HOME/slept")" -ge 20 ]; then gh api -X PUT repos/acme/pantry/pulls/2/merge; fi`);
    // Nobody waits here: this one only counts the seconds.
    fs.writeFileSync(path.join(github.repo.dir, 'bin/sleep'), '#!/bin/bash\necho "$1" >> "$HOME/slept"\n', { mode: 0o755 });
    assert.deepEqual((await github.queue({ ...env, HACK_RETRY_SECONDS: '' })).said, []);
    assert.deepEqual(github.comments(1), [`${TAG} [MERGED] PR #2 Opening hours (by @lantern-ada). ${PULL_MAIN}`]);
  });

  test('stops when everything is paused, even between the decision and the merge', async (t) => {
    const github = await start(t);
    github.pull();
    // The first question for the labels of the board gets the true answer, every later one "pause".
    const env = github.inFront('*pantry/issues/1\\ *', 'if [ -e "$HOME/asked" ]; then echo pause; exit 0; fi\ntouch "$HOME/asked"');
    assert.equal((await github.queue(env)).said.at(-1), 'queue: queue paused; stopping');
    assert.deepEqual(github.merged(), []);
  });

  test('says so when it cannot list the pull requests', async (t) => {
    const github = await start(t);
    github.fail('/pulls$', 502);
    assert.deepEqual((await github.queue({ code: 1 })).said, ['queue: cannot list pull requests; queue stopped']);
  });

  const MOVED = [409, 'Head branch was modified. Review and try the merge again.'];
  const RULE = [405, 'Required status check "e2e" is failing.'];
  const CHECKS = [405, '8 of 8 required status checks have not succeeded: 7 expected and 1 failing.'];
  const FORK = [405, 'A fork of this repository must not be merged'];
  const WORKFLOW = [403, 'refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` '
    + 'without `workflows` permission'];
  // [what GitHub says, answers to the first and second try to merge #2, tries, merged in the end, what the queue says,
  // reason for calling a person, advice]. Without answers the network is down, and no try arrives.
  const REFUSALS = [
    ['somebody pushed: the next round has begun', [MOVED], 1, 3, []],
    ['too many requests: later again', [[429, 'Too Many Requests']], 1, 3, ['gh: Too Many Requests (HTTP 429)']],
    ['a rate limit: later again', [[403, 'You have exceeded a secondary rate limit']], 1, 3,
      ['gh: You have exceeded a secondary rate limit (HTTP 403)']],
    ['it is down: later again', [[502, 'Bad Gateway']], 1, 3, ['gh: Bad Gateway (HTTP 502)']],
    ['it cannot be reached: later again', [], 0, 3, ['error connecting to api.github.com']],
    ['a rule, and at the second try it is gone', [RULE], 2, 2, []],
    ['a rule, and then somebody pushed', [RULE, MOVED], 2, 3, []],
    ['a rule, and then it is down', [RULE, [500, 'Server Error']], 2, 3, ['gh: Server Error (HTTP 500)']],
    ['a rule, twice: a person must look', [RULE, RULE], 2, 3, [], RULE[1]],
    ['a check has failed and others are to come: a person must look', [CHECKS, CHECKS], 2, 3, [], CHECKS[1]],
    ['a rule with the word fork in it: not the advice for forks', [FORK, FORK], 2, 3, [], FORK[1]],
    ['a workflow is changed: only a person can merge that', [WORKFLOW, WORKFLOW], 2, 3, [], WORKFLOW[1],
      'Read the change, then merge it yourself.'],
  ];
  const RESUME = 'Push a fix or remove the needs-human label to resume.';
  for (const [what, answers, tries, merged, said, reason, advice = RESUME] of REFUSALS) {
    test(`GitHub refuses the merge. ${what}`, async (t) => {
      const github = await start(t);
      github.pull();
      github.pull();
      for (const [status, message] of answers) github.fail('/pulls/2/merge', status, message, { times: 1 });
      const env = answers.length ? {} : github.inFront('*pulls/2/merge*', 'echo "error connecting to api.github.com" >&2; exit 1');
      assert.deepEqual((await github.queue(env)).said, said.map((text) => `queue: merge failed for PR #2: ${text}`));
      const calls = github.repo.read().calls.filter((c) => c.path.endsWith('/2/merge')).map((c) => c.method);
      assert.equal(calls.filter((method) => method === 'PUT').length, tries);
      // Only after an error of GitHub it asks whether the merge happened. At a rate limit each question makes things worse.
      assert.equal(calls.includes('GET'), said.some((text) => text.includes('(HTTP 5')));
      assert.deepEqual(github.merged(), [merged]);
      const board = github.comments(1).filter((c) => !c.includes('[MERGED]'));
      const marker = `<!-- hack-needs-human sha=${github.pullOf(2).head.sha} -->`;
      const status = github.statuses(2, 'hack-merge');
      assert.deepEqual([github.labels(2), status, github.comments(2), board], !reason ? [[], [], [], []] : [['needs-human'],
        [`failure needs a person: ${reason}`],
        [`needs human: ${reason}. ${advice} ${marker}`],
        [`${TAG} [NEEDS-HUMAN] @lantern-ada PR #2: ${reason}`]]);
    });
  }

  // GitHub refuses because a required check of another service has not reported yet. Rulesets put a heading above the sentence.
  for (const [sentence, heading = ''] of [
    ['Required status check "preview" is expected.'],
    ['Required status check "preview" is in progress.', 'Repository rule violations found\n\n'],
    ['11 of 11 required status checks have not succeeded: 10 expected and 1 pending.', 'Repository rule violations found\n\n'],
  ]) {
    test(`${sentence} Nobody is called, the status says it once, and the queue goes on`, async (t) => {
      const github = await start(t);
      github.pull();
      github.fail('/pulls/2/merge', 405, heading + sentence);
      await github.queue();
      github.pull();
      assert.deepEqual((await github.queue()).said, []);
      assert.deepEqual([github.merged(), github.labels(2), github.comments(2), github.statuses(2, 'hack-merge')],
        [[3], [], [], [`pending waiting: ${sentence}`]]);
    });
  }
});

describe('route.sh', { concurrency: 4 }, () => {
  const COMPUTING = 'GitHub is still computing whether it can merge';
  const LONG = 'ä'.repeat(150);
  const AWAY = ['.hack/areas.tsv', 'areas.tsv'];
  const MANY = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`web/${i}.html`, 'x']));
  const noNames = (pr, s) => s.fail.push({ match: '/files$', status: 502 });
  const PERSON = 'a person must approve or merge it: it changes';
  const GUARDED = `${PERSON} how the pipeline or the agents work: .hack/areas.tsv`;
  const DEMO = 'it targets demo, so the bots leave it alone';
  const crowd = (pr) => Array.from({ length: 50 }, () => pr.reviews.push({ state: 'COMMENTED', author: { login: 'passer-by' } }));
  const byApp = (pr) => { pr.reviews = [{ state: 'COMMENTED', author: { login: 'review-app[bot]' }, commit_id: pr.head.sha }]; };
  // [what the verdict is, pull request, settings, action, reason, does the queue run, status hack-merge]
  const ACTIONS = [
    ['ready to merge', {}, {}, 'merge', '', true, 'pending next in line'],
    ['tested with an older main', { change: ci({ description: `passed with main ${OLDER}` }) }, {},
      'retest', 'tested with an older main', true, 'pending next in line'],
    ['there is no check at all', { change: (pr, s, statuses) => statuses.pop() }, {},
      'ci', 'ci has not started', false, 'pending waiting: ci has not started'],
    ['the first test runs', { change: ci({ state: 'pending' }) }, {},
      'wait', 'ci is running', false, 'pending waiting: ci is running'],
    ['the second test runs', { change: ci({ state: 'pending', description: 're-testing with main' }) }, {},
      'wait', 'ci is running', true, 'pending waiting: ci is running'],
    ['the review is missing', { change: all((pr) => { pr.reviews = []; }, ci({ created_at: at(20) })) }, {},
      'review', 'review of SHA7 is missing', false, 'pending waiting: review of SHA7 is missing'],
    ['the test failed', { change: ci({ state: 'failure' }) }, {},
      'fix', 'ci', true, 'pending fix bot, attempt 1 of 3: ci failed'],
    ['somebody who stands only in team.tsv has a remark', { change: all(thread('lantern-cleo'), attempt(30)) }, {},
      'fix', 'review', true, 'pending fix bot, attempt 2 of 3: open review comments'],
    ['there is a conflict and no fix bot', { mergeable: 'CONFLICTING' }, { HACK_FIXER: 'none' },
      'wait', 'conflict; the fix bot is off', false, 'pending waiting: conflict with main; the fix bot is off'],
    ['a text longer than GitHub takes', { change: workflow(LONG, 'cancelled') }, {},
      'wait', `${LONG} was cancelled`, false, `pending waiting: ${LONG.slice(0, 131)}`],
    ['GitHub never says if it can merge', { _unknownReads: 99 }, {}, 'wait', COMPUTING, false, `pending waiting: ${COMPUTING}`],
    ['GitHub says it when asked again', { _unknownReads: 3 }, {}, 'merge', '', true, 'pending next in line'],
    ['fifty strangers have written a review: that of the pipeline still counts', { change: crowd },
      { HACK_REVIEWER_LOGIN: 'passer-by' }, 'merge', '', true, 'pending next in line'],
    ['the app from the settings has reviewed it', { change: byApp },
      { HACK_REVIEWER: 'other', HACK_REVIEWER_LOGIN: 'review-app[bot]' }, 'merge', '', true, 'pending next in line'],
    ['a file of the pipeline is moved away', { move: AWAY }, {}, 'wait', GUARDED, false, `pending waiting: ${GUARDED}`],
    ['another file is moved', { move: ['.gitignore', 'ignore.txt'] }, {}, 'merge', '', true, 'pending next in line'],
    ['a file is moved, and GitHub does not say its old name', { move: AWAY, change: noNames }, {}, 'none', 'unreadable', false],
    ['a file is moved among more than 100: the old name is not needed', { move: AWAY, files: MANY, change: noNames }, {},
      'wait', `${PERSON} more than 100 files`, false, `pending waiting: ${PERSON} more than 100 files`],
    ['draft', { draft: true }, {}, 'none', 'it is a draft', true, 'pending waiting: it is a draft'],
    ['it goes to another branch', { base: { ref: 'demo', sha: OLDER }, mergeable: 'MERGEABLE' }, {},
      'none', DEMO, true, `pending waiting: ${DEMO}`],
    ['a person set the label pause', { labels: [{ name: 'pause' }] }, {},
      'none', 'the label pause is set', true, 'pending waiting: the label pause is set'],
    ['a person set the label needs-human', { labels: [{ name: 'needs-human' }] }, {},
      'none', 'needs-human', true, 'pending waiting: the label needs-human is set'],
    ['closed', { state: 'closed' }, {}, 'none', 'closed', true],
  ];
  for (const [what, values, env, action, reason, queue, status] of ACTIONS) {
    test(what, async (t) => {
      const github = await start(t);
      const n = github.pull(values);
      const text = (template) => template.replace('SHA7', github.pullOf(n).head.sha.slice(0, 7));
      const { out, said } = await github.route(n, env);
      assert.equal(out, `action=${action}\nreason=${text(reason)}\nqueue=${queue}\n`);
      assert.deepEqual(said, reason === 'unreadable' ? [`route: cannot read facts for PR #${n}; doing nothing`] : []);
      assert.deepEqual(github.statuses(n, 'hack-merge'), status ? [text(status)] : []);
    });
  }

  const BY_HAND = [
    ['comes from a fork', { change: fork }],
    ['was opened by someone outside the team', { author: 'passer-by' }],
    ['has more than 100 comments', { change: all(...Array(101).fill(comment('Any news?', 30))) }],
  ];
  for (const [reason, values] of BY_HAND) {
    test(`${reason}: tells a person once how to test it, also when GitHub is down for a moment`, async (t) => {
      const github = await start(t);
      const n = github.pull(values);
      github.failTwice('POST /statuses/', `GET issues/${n}/comments`, `POST issues/${n}/comments`, `POST issues/${n}/labels`,
        'POST issues/1/comments');
      const { author, head: { sha } } = github.pullOf(n);
      assert.equal((await github.route(n)).out, `action=human\nreason=${reason}\nqueue=true\n`);
      assert.equal((await github.route(n)).out, 'action=none\nreason=needs-human\nqueue=true\n');
      const statuses = github.repo.read().statuses[sha].slice(1);
      assert.deepEqual(statuses.map((status) => [status.state, status.description, status.target_url]),
        [['failure', `needs a person: ${reason}`, 'https://github.com/acme/pantry/actions/runs/77']]);
      assert.deepEqual(github.labels(n), ['needs-human']);
      const calls = github.comments(n).filter((text) => text !== 'Any news?');
      assert.deepEqual(calls, [`needs human: ${reason}. Read the change, then run: gh workflow run hack-ci.yml `
        + `-f pr=${n}. When CI is green, merge it yourself. <!-- hack-needs-human sha=${sha} -->`]);
      assert.deepEqual(github.comments(1), [`${TAG} [NEEDS-HUMAN] @${author.login} PR #${n}: ${reason}`]);
    });
  }

  test('calls a person again when the label was taken off, and that gives the bots new attempts', async (t) => {
    const github = await start(t);
    const n = github.pull({ change: ci({ state: 'failure' }) });
    const { sha } = github.pullOf(n).head;
    const call = (reason) => 'needs human: ' + reason + '. Push a fix or remove the needs-human label to resume. '
      + `<!-- hack-needs-human sha=${sha} -->`;
    const calls = () => github.comments(n).filter((c) => c.startsWith('needs human'));
    github.repo.change((s) => all(comment(call('first'), 40), attempt(30), attempt(20), attempt(10))({ number: n }, s));
    await github.route(n);
    assert.deepEqual(github.labels(n), ['needs-human']);
    assert.deepEqual(calls(), [call('first'), call('the fix bot used its 3 attempts (ci)')]);

    // While the label is there, however the repository spells it, whoever calls writes no second comment.
    github.repo.change((s) => { s.pulls[0].labels = [{ name: 'Needs-Human' }]; });
    const again = await github.repo.shAsync('bash', ['-c', `. .github/hack/pr-lib.sh; needs_human ${n} ${sha} lantern-ada again`],
      { env: { STUB_GH_LOGIN: BOT } });
    assert.equal(again.code, 0, again.err);
    assert.equal(calls().length, 2);

    github.repo.change((s) => { s.pulls[0].labels = []; });
    await github.route(n);
    assert.equal(github.statuses(n, 'hack-merge').at(-1), 'pending fix bot, attempt 1 of 3: ci failed');
  });

  test('takes off the label of a call for an older commit', async (t) => {
    const github = await start(t);
    const change = comment(`needs human: ci failed. <!-- hack-needs-human sha=${OLDER} -->`, 40);
    const n = github.pull({ labels: [{ name: 'needs-human' }, { name: 'feature' }], change });
    github.failTwice('DELETE issues/2/labels');
    assert.equal((await github.route(n)).out, 'action=merge\nreason=\nqueue=true\n');
    assert.deepEqual(github.labels(n), ['feature']);
  });

  test('tries three times to write the status, and writes it again only when it changes, also a text that was cut', async (t) => {
    const github = await start(t);
    const n = github.pull({ change: workflow(LONG, 'cancelled') });
    github.fail('/statuses/', 502, 'Bad Gateway', { times: 2 });
    await github.route(n);
    await github.route(n);
    github.repo.change(workflow(LONG, 'success').bind(null, github.pullOf(n)));
    await github.route(n);
    assert.deepEqual(github.statuses(n, 'hack-merge'), [`pending waiting: ${LONG.slice(0, 131)}`, 'pending next in line']);
  });

  test('a pull request that a person merged: tells the team, and fails when it cannot', async (t) => {
    const github = await start(t);
    const n = github.pull({ merged: true, state: 'closed' });
    github.fail('issues/1/comments', 500, 'Server Error', { method: 'POST', times: 3 });
    await github.route(n, { code: 1 });
    assert.equal((await github.route(n)).out, 'action=none\nreason=merged\nqueue=true\n');
    assert.deepEqual(github.comments(1), [`${TAG} [MERGED] PR #${n} Opening hours (by @lantern-ada). ${PULL_MAIN}`]);
  });

  test('asks three times for the facts, and does nothing without them', async (t) => {
    const github = await start(t);
    const n = github.pull();
    github.fail('graphql', 502, 'Bad Gateway', { times: 5 });
    const { out, said } = await github.route(n);
    assert.equal(out, 'action=none\nreason=unreadable\nqueue=false\n');
    assert.deepEqual(said, [`route: cannot read facts for PR #${n}; doing nothing`]);
    assert.equal((await github.route(n)).out, 'action=merge\nreason=\nqueue=true\n');
  });

  test('tells the other jobs what to do even when it cannot write the status or call a person', async (t) => {
    const github = await start(t);
    const foreign = github.pull({ change: fork });
    const failed = github.pull({ change: ci({ state: 'failure' }) });
    github.fail('/statuses/', 500);
    github.fail(`/issues/${foreign}/comments`, 500, 'Server Error', { method: 'POST' });
    for (const [n, code, action, reason] of [[foreign, 1, 'human', 'comes from a fork'], [failed, 0, 'fix', 'ci']]) {
      const { out, said } = await github.route(n, { code });
      assert.equal(out, `action=${action}\nreason=${reason}\nqueue=true\n`);
      assert.deepEqual(said, [`route: cannot set the status hack-merge of PR #${n}`]);
    }
    // A label without its comment would stay for ever.
    assert.deepEqual(github.labels(foreign), []);
  });
});

describe('post-merge.sh', { concurrency: 4 }, () => {
  const task = (title, ...labels) =>
    ({ title, labels: ['task', ...labels].map((name) => ({ name })), assignees: [{ login: 'lantern-ben' }] });
  const WORKED_ON = task('Hours', 'in-progress');
  const IDLE = task('Hours');
  const done = (values) => ({ merged: true, state: 'closed', ...values });

  test('closes the tasks and tells the team once what is free now, also when GitHub is down for a moment', async (t) => {
    const github = await start(t);
    const ofNobody = { ...task('Search', 'blocked'), assignees: [] };
    const issues = [WORKED_ON, { ...IDLE, state: 'closed' }, task('List', 'blocked'), ofNobody];
    issues.forEach((issue) => github.repo.addIssue(issue));
    const n = github.pull(done({ body: 'Closes #2\nfixes: #3' }));
    github.failTwice('GET issues/1/comments', 'GET issues/2$', 'PATCH issues/2$', 'DELETE issues/2/labels',
      'POST issues/1/comments');
    await github.postMerge(n);
    await github.postMerge(n);
    assert.equal(github.repo.read().issues[1].state, 'closed');
    assert.deepEqual([github.labels(2), github.comments(2)], [['task'], [`Closed by PR #${n}.`]]);
    assert.deepEqual(github.comments(3), []);
    assert.deepEqual(github.comments(1), [`${TAG} [MERGED] PR #${n} Opening hours (by @lantern-ada). Closes #2. `
      + `Ready now: #4 List (@lantern-ben) #5 Search. ${PULL_MAIN}`]);
  });

  test('a review 20 hours after the merge: everything is done, and a task that is open again stays open', async (t) => {
    const github = await start(t);
    github.repo.addIssue(IDLE);
    const n = github.pull(done({ body: 'Closes #2' }));
    await github.postMerge(n);
    github.repo.change((s) => {
      s.issues[1].state = 'open';
      s.pulls[0].merged_at = at(1200);
      s.allComments.forEach((comment) => Object.assign(comment, { created_at: at(1200), updated_at: at(1200) }));
    });
    await github.postMerge(n);
    assert.equal(github.repo.read().issues[1].state, 'open');
    assert.equal(github.comments(1).length, 1);
  });

  test('a review 90 days after the merge, which was before the setup: nothing is closed or posted', async (t) => {
    const github = await start(t);
    github.repo.addIssue(IDLE);
    const merged_at = at(90 * 24 * 60);
    const { out } = await github.postMerge(github.pull(done({ body: 'Closes #2', merged_at })));
    assert.equal(out, `PR #3 was merged more than a day ago (${merged_at}), so no task is closed for it and nothing is posted.\n`);
    assert.deepEqual([github.repo.read().issues[1].state, github.comments(1)], ['open', []]);
  });

  test('merged into another branch than main: the task goes on, and nobody is told to pull main', async (t) => {
    const github = await start(t);
    github.repo.addIssue(WORKED_ON);
    await github.postMerge(github.pull(done({ body: 'Closes #2', base: { ref: 'demo', sha: OLDER } })));
    const [, { state }] = github.repo.read().issues;
    assert.deepEqual([state, github.labels(2), github.comments(1)], ['open', ['task', 'in-progress'], []]);
  });

  test('a title mentions nobody, and it cannot pass for the post about another pull request', async (t) => {
    const github = await start(t);
    const title = (at) => `${TAG} [MERGED] PR #3 for ${at}everyone`;
    await github.postMerge(github.pull(done({ title: title('@') })));
    await github.postMerge(github.pull(done()));
    assert.deepEqual(github.comments(1), [`${TAG} [MERGED] PR #2 ${title('@\u200b')} (by @lantern-ada). ${PULL_MAIN}`,
      `${TAG} [MERGED] PR #3 Opening hours (by @lantern-ada). ${PULL_MAIN}`]);
  });

  // The task is issue #2. [what happens, task, pull request, what fails, exit code, is the task closed, what the script says]
  const TASKS = [
    ['GitHub still says that it is open', IDLE, { body: 'Closes #2', merged: false, state: 'open' }, [], 0, true],
    ['the branch names the task', WORKED_ON, { branch: '2-hours' }, [], 0, true],
    ['the branch names the task, and the label is written In-Progress', task('Hours', 'In-Progress'), { branch: '2-hours' },
      [], 0, true],
    ['the branch names a task nobody works on', IDLE, { branch: '2-hours' }, [], 0, false,
      'branch 2-hours: #2 is no task in progress'],
    ['the branch names nothing', WORKED_ON, { branch: '99-hours' }, [], 0, false, 'branch 99-hours: #99 is no task in progress'],
    ['the text counts first', WORKED_ON, { branch: '2-hours', body: 'Closes #99' }, [], 0, false, 'issue #99 does not exist'],
    ['the task cannot be read', IDLE, { body: 'Closes #2' }, ['issues/2$', 'GET'], 1, false, 'cannot read issue #2'],
    ['the task cannot be closed', IDLE, { body: 'Closes #2' }, ['issues/2$', 'PATCH'], 1, false, 'cannot close issue #2'],
    ['the comment on it fails', IDLE, { body: 'Closes #2' }, ['issues/2/comments'], 1, true, 'cannot comment on issue #2'],
    ['its label cannot be removed', WORKED_ON, { body: 'Closes #2' }, ['issues/2/labels'], 1, true,
      'cannot remove in-progress from #2'],
    ['the other tasks cannot be read', IDLE, { body: 'Closes #2' }, ['pantry/issues$'], 1, true, 'task sync failed'],
  ];
  for (const [what, issue, values, [failing, method], code, closed, complaint] of TASKS) {
    test(what, async (t) => {
      const github = await start(t);
      github.repo.addIssue(issue);
      const n = github.pull(done(values));
      if (failing) github.fail(failing, 500, 'Server Error', { method });
      const { said } = await github.postMerge(n, { code });
      assert.deepEqual(said, complaint ? [`post-merge: ${complaint}`] : []);
      assert.equal(github.repo.read().issues[1].state, closed ? 'closed' : 'open');
      assert.deepEqual(github.comments(1),
        [`${TAG} [MERGED] PR #${n} Opening hours (by @lantern-ada).${closed ? ' Closes #2.' : ''} ${PULL_MAIN}`]);
    });
  }

  test('does nothing when it cannot read on the board whether it was here before', async (t) => {
    const github = await start(t);
    const n = github.pull(done({ body: 'Closes #1' }));
    github.fail('issues/1/comments', 500, 'Server Error', { method: 'GET' });
    const { said } = await github.postMerge(n, { code: 1 });
    assert.deepEqual(said, ['post-merge: cannot read board comments; skipping post-merge']);
    assert.equal(github.repo.read().issues[0].state, 'open');
    assert.deepEqual(github.comments(1), []);
  });
});
