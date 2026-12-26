import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo } from './helpers.mjs';

const BOT = 'github-actions[bot]';
const RUN = 'https://github.com/acme/pantry/actions/runs/77';
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
// Stands in for Claude: does what the test wants the model to do, then gives the answer of the test.
const CLAUDE = '#!/bin/bash\ncat > /dev/null\nbash "$FAKE/work"\ncat "$FAKE/answer"\nexit "$(cat "$FAKE/exit")"\n';
// Before that it installs a commit hook that refuses, as husky does when the tests of a project run.
const HOOK = 'git config core.hooksPath "$FAKE/hooks"\n';
// What the sandbox of Claude leaves in the checkout on Linux, and two files with odd names. Git ignores .env and .env.local.
const LEFTOVERS = '.env.development .env.development.local .env.production .env.production.local .env.test .env.test.local '
  + ".gitmodules .npmrc .yarnrc .yarnrc.yml a\\ b bunfig.toml $'c\\nd' package-lock.json package.json pnpm-lock.yaml yarn.lock";
const SANDBOX = `mkdir -p node_modules/.bin src\ntouch .env .env.local ${LEFTOVERS} src/__init__.py\n`;
// A gh that runs these lines first. They can refuse a call.
const ghWith = (lines) => `#!/bin/bash\n${lines}\nPATH="\${PATH#*:}"\nexec gh "$@"\n`;
// GitHub with one server error for a reply, and one when a thread is resolved.
const SHAKY_GH = ghWith(`for call in ThreadReply resolveReviewThread; do
  if [[ "$*" = *"$call"* ]] && mkdir "$FAKE/$call" 2>/dev/null; then echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi
done`);

// null deletes a file.
function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (content === null) fs.rmSync(file);
    else fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content), { mode: 0o755 });
  }
}

// Commits files on top of a commit, without a branch, and returns the new commit.
function commit(repo, from, files) {
  repo.git('checkout', '-q', '--detach', from);
  write(repo.clone, files);
  for (const step of [['add', '-A'], ['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Change']]) repo.git(...step);
  return repo.git('rev-parse', 'HEAD').out.trim();
}
const pushMain = (repo, files) => repo.git('push', 'origin', `${commit(repo, 'origin/main', files)}:refs/heads/main`);

const thread = (id, login, file, line, isResolved = false) => ({ id, path: file, line, isResolved,
  comments: [{ author: { login }, body: `Look at ${id}` }] });
const attempt = (sha, text, reason = 'review', pushed = true) => `Fix attempt 1 of 3 ${text}. See ${RUN}.\n`
  + `<!-- hack-fix sha=${sha} reason=${reason} pushed=${pushed} -->`;
const person = (sha, text) => `needs human: ${text} (${RUN}). Push a fix or remove the needs-human label to resume. `
  + `<!-- hack-needs-human sha=${sha} -->`;

// A repository with pull request #2 (#1 is the board) and one open thread, and the two machines of the fix bot: job() runs
// where the model works, publish() in a fresh clone that gets only the folder out.
async function start(t, { base, state = () => {}, ...pull } = {}) {
  const repo = await makeRepo({ files: base });
  t.after(() => repo.clean());
  repo.addIssue({ title: 'Board' });
  const { head: { sha, ref } } = repo.addPull({ files: { 'src/api.js': '5\n' }, ...pull });
  repo.change((s) => {
    s.allComments = [];
    s.pulls[0].threads = [thread('t', BOT, 'src/api.js', 1)];
    state(s, s.pulls[0]);
  });
  const dir = path.join(repo.dir, 'hack');
  write(dir, { 'bin/claude': CLAUDE, 'bin/timeout': '#!/bin/bash\necho "$*" >> "$FAKE/timeouts"\nshift\nexec "$@"\n',
    'fake/exit': '0', 'fake/hooks/pre-commit': '#!/bin/bash\nexit 1\n' });
  const env = { STUB_GH_LOGIN: BOT, HAS_CREDENTIAL: 'true', HACK_RETRY_SECONDS: '0', GITHUB_RUN_ID: '77', FAKE: `${dir}/fake`,
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth', PATH: `${dir}/bin:${repo.env.PATH}` };
  const script = async (clone, args, { code = 0, ...more }) => {
    const r = await clone.shAsync(path.join(clone.clone, '.github/hack/fix.sh'), args, { env: { ...env, ...more } });
    assert.equal(r.code, code, r.err);
    return r;
  };
  let machines = 0;
  const bot = { repo, dir, sha, ref,
    async job(name, options = {}) {
      const r = await script(repo, name === 'prepare' ? [name, '2', dir] : [name, dir], options);
      bot.log = r.out;
      return Object.fromEntries(r.out.split('\n').filter((line) => /^[a-z]+=/.test(line)).map((line) => line.split(/=(.*)/)));
    },
    async fix(work, answer) {
      write(dir, { 'fake/work': HOOK + work,
        'fake/answer': { total_cost_usd: 0.1, structured_output: { summary: 'Done.', threads: [], ...answer } } });
      await bot.job('run');
      await bot.job('collect');
    },
    async publish(options = {}) {
      machines += 1;
      const folder = `${dir}-${machines}`;
      if (fs.existsSync(`${dir}/out`)) fs.cpSync(`${dir}/out`, `${folder}/out`, { recursive: true });
      return script(repo.second(`publish-${machines}`), ['publish', '2', folder],
        { FIX_RESULT: 'success', SHA: sha, REASON: 'review', ATTEMPT: '1', ...options });
    },
    read: (file) => fs.readFileSync(path.join(dir, file), 'utf8'),
    git: (...args) => repo.sh('git', ['--git-dir', repo.bare, ...args]).out.trim(),
    pull: () => repo.read().pulls[0],
    // What a person sees: the head of the branch, the comments, and which workflows start.
    result: () => [bot.git('rev-parse', ref), repo.read().allComments.filter((c) => c.issue_number === 2).map((c) => c.body),
      (repo.read().dispatches || []).filter((d) => d.inputs.pr === '2').map((d) => d.workflow)],
    // The runs of the team that start again, and what the status of hack-ci says.
    tests: () => [repo.read().reruns.map((r) => r.id), repo.read().statuses[sha].findLast((s) => s.context === 'ci').state] };
  return bot;
}

const lost = { FIX_RESULT: 'failure' }; // the fix job failed

// What the fix job hands over: an answer, and a bundle with one commit when there are files. Returns the last commit.
function handOver(bot, answer, files, from = bot.sha) {
  write(`${bot.dir}/out`, { 'result.json': { summary: 'Done.', threads: [], ...answer } });
  if (!files) return bot.sha;
  const tip = commit(bot.repo, from, files);
  bot.repo.git('bundle', 'create', `${bot.dir}/out/fix.bundle`, `${from}..HEAD`);
  return tip;
}

describe('the fix bot', { concurrency: 4 }, () => {
  test('conflict: from the merge to the pushed solution', async (t) => {
    const bot = await start(t, { base: { 'src/größe.js': '5\n' }, files: { 'src/größe.js': '7\n' } });
    pushMain(bot.repo, { 'src/größe.js': '9\n' });
    assert.deepEqual(await bot.job('prepare'), { sha: bot.sha, reason: 'conflict', attempt: '1', proceed: 'true' });
    assert.match(bot.read('in/prompt.md'), /\nConflicts with main to solve \(.*\):\nsrc\/größe\.js\n$/);
    assert.match(bot.read('in/context.md'), /^PR #2: Fixture PR\nReason: conflict with main\n/);
    // The solution is what the pull request had already, so the merge changes no file of it. It is still needed.
    await bot.fix('echo 7 > src/größe.js', { summary: 'Kept 7.\nmore' });
    await bot.publish({ REASON: 'conflict' });
    const [head, comments, started] = bot.result();
    assert.equal(bot.git('show', `${head}:src/größe.js`), '7');
    assert.equal(bot.git('log', '-1', '--format=%B', head), 'Merge main into #2');
    assert.equal(bot.git('rev-parse', `${head}^1`, `${head}^2`), `${bot.sha}\n${bot.git('rev-parse', 'main')}`);
    assert.deepEqual(comments, [`Merged main into this pull request and solved the conflict: Kept 7. See ${RUN}.\n`
      + `<!-- hack-fix-conflict sha=${head} -->`]);
    assert.deepEqual(started, ['hack-ci.yml', 'hack-review.yml']);
  });

  // An empty file stays when git knows it: a.txt, which the fixer emptied, and from-main, which the merge brings.
  for (const [name, reason, more] of [['a fix', 'review', []], ['a solved conflict', 'conflict', ['from-main']]]) {
    test(`the empty files that the sandbox leaves in the top folder are no part of ${name}`, async (t) => {
      const bot = await start(t, { base: { 'a.txt': '5\n' }, files: { 'a.txt': '7\n' } });
      if (reason === 'conflict') pushMain(bot.repo, { 'a.txt': '9\n', 'from-main': '' });
      assert.equal((await bot.job('prepare')).reason, reason);
      await bot.fix(`${SANDBOX}: > a.txt\necho 1 > new.txt\nln -s src/__init__.py link\n`);
      await bot.publish({ REASON: reason });
      const changed = bot.git('diff', '--name-only', bot.sha, bot.ref).split('\n');
      assert.deepEqual(changed, ['a.txt', ...more, 'link', 'new.txt', 'src/__init__.py']);
      assert.equal(bot.git('show', `${bot.ref}:a.txt`), '');
      assert.equal(bot.log, `Removed new empty files from the top folder: ${LEFTOVERS}\n`);
    });
  }

  // hack-ci failed in two jobs, one with 400 lines. Workflows of the team: lint has no log, unit an empty one, e2e passed later.
  const red = (s, pr) => {
    const suite = (workflow, run_id, conclusion) => ({ workflow, run_id, conclusion });
    s.statuses = { [pr.head.sha]: [{ context: 'ci', state: 'failure', target_url: RUN.replace('77', '501') }] };
    s.suites = { [pr.head.sha]: [suite('lint', 502, 'failure'), suite('unit', 505, 'failure'),
      suite('e2e', 503, 'failure'), suite('e2e', 504, 'success')] };
    s.logs = { 501: `${Array.from({ length: 400 }, (_, i) => `api\ttest\t${i + 1}\n`).join('')}web\ttest\t${'z'.repeat(2000)}\n`
      + `web\ttest\t${TOKEN}\n`, 505: '' };
  };

  test('ci: the model gets the logs, and files that come from the default branch are no change of the fixer', async (t) => {
    // The pull request has a workflow of its own, and its name fits the pattern that the other name looks like.
    const bot = await start(t, { state: red, files: { 'src/api.js': '5\n', '.github/workflows/x.yml': 'x\n' } });
    pushMain(bot.repo, { '.github/workflows/[x].yml': 'one\n' });
    assert.deepEqual(await bot.job('prepare'), { sha: bot.sha, reason: 'ci', attempt: '1', proceed: 'true' });
    const lines = bot.read('in/ci.log').split('\n');
    assert.deepEqual(lines.filter((line) => /^api/.test(line)), Array.from({ length: 300 }, (_, i) => `api\ttest\t${i + 101}`));
    assert.deepEqual(lines.filter((line) => !/^api/.test(line)), [`web\ttest\t${'z'.repeat(991)}`, 'web\ttest\t[REDACTED]',
      'The log of run 502 could not be read.', 'The log of run 505 could not be read.', '']);
    assert.equal(bot.read('fake/timeouts'), [501, 502, 505].map((id) => `300 gh run watch ${id} --interval 10\n`).join(''));
    await bot.fix('echo 6 > src/api.js', { summary: `Raised @it ${'x'.repeat(60)}` });
    pushMain(bot.repo, { '.github/workflows/[x].yml': 'two\n' });
    await bot.publish({ REASON: 'ci' });
    const [head, comments, started] = bot.result();
    assert.equal(bot.git('log', '-2', '--format=%s', '--first-parent', head),
      `fix(hack-bot): Raised @\u200bit ${'x'.repeat(48)}\nMerge main into #2`);
    assert.deepEqual(comments, [attempt(head, `(ci): Raised @\u200bit ${'x'.repeat(60)}`, 'ci')]);
    assert.deepEqual(started, ['hack-ci.yml', 'hack-review.yml']);
  });

  test('ci: when the fixer changes nothing the branch stays as it is, and the tests run again', async (t) => {
    const bot = await start(t, { state: red });
    bot.repo.change((s) => { s.fail = [{ match: 'runs/502/rerun', status: 403 }]; });
    pushMain(bot.repo, { 'other.txt': 'x\n' });
    await bot.job('prepare');
    await bot.fix('', { summary: 'The network was down.' });
    await bot.publish({ REASON: 'ci' });
    assert.deepEqual(bot.result(), [bot.sha, [attempt(bot.sha, '(ci): The network was down', 'ci', false)], ['hack-ci.yml']]);
    assert.deepEqual(bot.tests(), [[505], 'pending']);
  });

  for (const [name, fail, started, status] of [
    ['the tests run again', [], ['hack-ci.yml'], 'pending'],
    ['hack-ci does not start, so its old result stays', [{ match: 'dispatches$', status: 403 }], [], 'failure'],
  ]) {
    test(`ci: after a failed attempt ${name}`, async (t) => {
      const bot = await start(t, { state: red });
      bot.repo.change((s) => { s.fail = fail; });
      await bot.publish({ ...lost, REASON: 'ci' });
      const failed = attempt(bot.sha, 'failed: the run failed or reached its time limit', 'ci', 'failed');
      assert.deepEqual([bot.result(), bot.tests()], [[bot.sha, [failed], started], [[502, 505], status]]);
    });
  }

  test('review: the model gets the open threads of the team and of its reviewer, and answers them', async (t) => {
    const env = { HACK_REVIEWER: 'app', HACK_REVIEWER_LOGIN: 'helper[bot]' };
    const bot = await start(t, { state(s, pr) {
      pr.threads = [thread('a', 'helper[bot]', 'x.js', 1), thread('b', 'mallory', 'x.js', 1), thread('c', BOT, 'x.js', 1, true)];
      pr.threads[0].comments.push(...['mallory', 'lantern-ben'].map((login) => ({ author: { login }, body: `By ${login}` })));
    } });
    pushMain(bot.repo, { 'other.txt': 'x\n' });
    assert.deepEqual(await bot.job('prepare', env), { sha: bot.sha, reason: 'review', attempt: '1', proceed: 'true' });
    assert.deepEqual(fs.readdirSync(`${bot.dir}/in`).sort(), ['ci.log', 'context.md', 'prompt.md', 'threads.json']);
    assert.deepEqual(JSON.parse(bot.read('in/threads.json')), [{ id: 'a', path: 'x.js', line: 1, resolved: false, bot: true,
      hunk: '@@ -1 +1 @@', comments: [{ author: 'helper', bot: true, body: 'Look at a' },
        { author: 'lantern-ben', bot: false, body: 'By lantern-ben' }] }]);
    // The subject of the commit is the first sentence, and the comment has all of them.
    const cause = 'CI failed because average(6, 0.5) gave Infinity, not 0';
    await bot.fix('echo 6 > src/api.js', { summary: `${cause}. It is 0 now.`,
      threads: [{ id: 'a', outcome: 'fixed', reply: 'It is 6 now.' }] });
    await bot.publish(env);
    const [head, comments, started] = bot.result();
    assert.equal(bot.git('log', '-2', '--format=%s', head), `fix(hack-bot): ${cause}\nFixture PR`);
    assert.deepEqual([comments, started], [[attempt(head, `(review): ${cause}. It is 0 now`)], ['hack-ci.yml']]);
    assert.deepEqual(bot.pull().threads.map((x) => [x.isResolved, x.comments.at(-1).body]), [[true, 'It is 6 now.'],
      [false, 'Look at b'], [true, 'Look at c']]);
  });

  // Of these workflows of the team only the first lint starts for nothing but a push. All jobs of deploy were skipped.
  const suites = [['lint', 'push'], ['lint', 'pull_request', 'success', 'lint-2.yml'], ['e2e', 'push'], ['e2e', 'pull_request'],
    ['deploy', 'push', 'skipped']].map(([workflow, event, conclusion = 'success', file], i) =>
    ({ workflow, file, event, conclusion, run_id: i + 1 }));
  const unseen = 'nobody tested the fix with lint, because these workflows start only when a person pushes: '
    + 'look at the fix and approve the pull request';

  test('a workflow that starts only for pushes: a person has to look at the fix, and at the one after it', async (t) => {
    const bot = await start(t, { state(s, pr) { s.suites = { [pr.head.sha]: suites }; } });
    const first = handOver(bot, {}, { 'src/api.js': '6\n' });
    await bot.publish();
    bot.repo.change((s) => { s.pulls[0].labels = []; });
    const second = handOver(bot, {}, { 'src/api.js': '7\n' }, first);
    await bot.publish({ SHA: first });
    assert.deepEqual(bot.result()[1], [first, second].flatMap((sha) => [attempt(sha, '(review): Done'), person(sha, unseen)]));
  });

  test('nobody tested the fix, and GitHub refuses the comment that says so: the label stops the merge', async (t) => {
    const bot = await start(t, { state(s, pr) { s.suites = { [pr.head.sha]: suites }; } });
    const tip = handOver(bot, {}, { 'src/api.js': '6\n' });
    write(bot.dir, { 'bin/gh': ghWith('if [[ "$*" = *"body=needs human"* ]]; then echo "gh: Down (HTTP 502)" >&2; exit 1; fi') });
    await bot.publish({ code: 1 });
    assert.deepEqual(bot.result(), [tip, [attempt(tip, '(review): Done')], []]);
    assert.deepEqual(bot.pull().labels.map(({ name }) => name), ['needs-human']);
  });

  // What happens to a thread, with a pushed change and without: r it gets a reply, x it is resolved, u it gets a reply that says
  // first that nothing was changed.
  const outcomes = [
    ['a', BOT, 'fixed', 1, 'rx', 'u'], ['b', BOT, 'declined', 2, 'rx', 'rx'], ['c', BOT, 'needs_human', 3, 'r', 'r'],
    ['d', 'lantern-ben', 'fixed', 4, 'rx', 'u'], ['e', 'lantern-ben', 'declined', 5, 'r', 'r'],
    ['f', 'lantern-ben', 'needs_human', null, 'r', 'r'], ['g', 'mallory', 'declined', 7, '', ''],
  ];
  const replies = { r: '', u: 'Nothing was changed for this. The fix bot says: ' };
  const open = 'answer and resolve the open review threads: ';
  for (const [name, files, env, next, call] of [
    ['with a change', { 'src/api.js': '6\n' }, {}, ['hack-ci.yml', 'hack-review.yml'],
      `${unseen}. Before that answer and resolve the threads c.js:3, e.js:5, f.js`],
    ['with a change, pushed by a token that starts workflows', { 'src/api.js': '6\n' }, { BOT_PUSH_TOKEN: 'x' }, [],
      `${open}c.js:3, e.js:5, f.js`],
    ['without a change', undefined, {}, ['hack-pipeline.yml'], `${open}a.js:1, c.js:3, d.js:4, e.js:5, f.js`],
  ]) {
    test(`threads, while GitHub has server errors: ${name}`, async (t) => {
      const bot = await start(t, { state(s, pr) {
        pr.threads = outcomes.map(([id, login, , line]) => thread(id, login, `${id}.js`, line));
        pr.threads.push(thread('z', BOT, 'z.js', 1, true));
        s.suites = { [pr.head.sha]: suites };
      } });
      const threads = [...outcomes, ['z', '', 'declined'], ['unknown', '', 'needs_human']].map(([id, , outcome]) => (
        { id, outcome, reply: `Because @it ${id}` }));
      const tip = handOver(bot, { threads }, files);
      write(bot.dir, { 'bin/gh': SHAKY_GH });
      await bot.publish(env);
      const comments = [attempt(tip, '(review): Done', 'review', tip !== bot.sha), person(tip, call)];
      assert.deepEqual(bot.result(), [tip, comments, next]);
      const seen = outcomes.map((row) => [row[0], row[files ? 4 : 5]]).concat([['z', 'x']]);
      assert.deepEqual(bot.pull().threads.map((x) => [x.comments.slice(1).map((c) => c.body), x.isResolved]),
        seen.map(([id, what]) => [what[0] in replies ? [`${replies[what[0]]}Because @\u200bit ${id}`] : [], what.includes('x')]));
    });
  }

  for (const [outcome, isResolved, calls] of [['fixed', false, 1], ['declined', true, 0]]) {
    test(`a finding that the author has already repaired costs one run of the fixer, which says ${outcome}`, async (t) => {
      const bot = await start(t);
      handOver(bot, { threads: [{ id: 't', outcome, reply: 'It is 5 now.' }] });
      await bot.publish();
      const comments = [attempt(bot.sha, '(review): Done', 'review', false),
        ...Array(calls).fill(person(bot.sha, `${open}src/api.js:1`))];
      assert.deepEqual(bot.result(), [bot.sha, comments, ['hack-pipeline.yml']]);
      assert.equal(bot.pull().threads[0].isResolved, isResolved);
      assert.equal((await bot.job('prepare')).stop, 'not-fix');
    });
  }

  for (const [name, files, file] of [
    ['a changed workflow', { '.github/workflows/[x].yml': 'x\n' }, '.github/workflows/[x].yml'],
    ['a file that moved away', { 'AGENTS.md': null, 'docs/a.md': '# Agents\n' }, 'AGENTS.md'],
  ]) {
    test(`only a person may do it: ${name}`, async (t) => {
      const bot = await start(t, { base: { 'AGENTS.md': '# Agents\n', '.github/workflows/x.yml': 'y\n' } });
      handOver(bot, {}, files);
      await bot.publish();
      const asked = person(bot.sha, `the fix would change ${file}, which only a person may do`);
      assert.deepEqual(bot.result(), [bot.sha, [asked], []]);
    });
  }

  // The hook stands for GitHub, and it sees the token that the push comes with.
  for (const [name, refuses, env, goesOn] of [
    ['twice', '[ "$(grep -c "" tries)" -le 2 ]', {}, true],
    ['three times', 'true', {}, false],
    ['because BOT_PUSH_TOKEN has expired', '[ "$GH_TOKEN" = old-token ]', { BOT_PUSH_TOKEN: 'old-token' }, true],
  ]) {
    test(`the push is refused ${name}`, async (t) => {
      const bot = await start(t);
      const tip = handOver(bot, {}, { 'src/api.js': '6\n' });
      write(bot.repo.bare, { 'hooks/pre-receive': '#!/bin/bash\necho >> tries\n'
        + `if ${refuses}; then echo "locked @it" >&2; exit 1; fi\n` });
      const { out, err } = await bot.publish(env);
      assert.deepEqual(bot.result(), goesOn ? [tip, [attempt(tip, '(review): Done')], ['hack-ci.yml', 'hack-review.yml']]
        : [bot.sha, [person(bot.sha, 'push refused: remote: locked @\u200bit')], []]);
      assert.equal(out.split('::warning::').length - 1, env.BOT_PUSH_TOKEN ? 1 : 0);
      assert.doesNotMatch(out + err, /old-token/);
    });
  }

  test('somebody pushes a moment before the fix bot: their commit stays, and nothing is posted', async (t) => {
    const bot = await start(t);
    const other = commit(bot.repo, bot.sha, { 'other.txt': 'x\n' });
    bot.repo.git('push', 'origin', `${other}:refs/heads/other`);
    handOver(bot, {}, { 'src/api.js': '6\n' });
    write(bot.dir, { 'bin/git': `#!/bin/bash\nif [[ " $* " = *" push "* ]]; then /usr/bin/git --git-dir "${bot.repo.bare}" `
      + `update-ref refs/heads/${bot.ref} ${other}; fi\nexec /usr/bin/git "$@"\n` });
    await bot.publish();
    assert.deepEqual(bot.result(), [other, [], []]);
  });

  const strange = { summary: 's', threads: [{ id: 't', outcome: 'done', reply: '' }] };
  for (const [name, files, env, text = 'the run failed or reached its time limit'] of [
    ['it says why', { 'error.txt': '\nBad <!-- hack-needs-human sha=1 -->.\nmore' }, lost,
      'Bad &lt;!-- hack-needs-human sha=1 --&gt;'],
    ['no text', {}, lost],
    ['no valid answer', { 'result.json': strange }, {}],
    ['it never started', {}, { ...lost, SHA: '', REASON: '', ATTEMPT: '' }, 'the job ended before the fixer started'],
    ['a broken bundle', { 'result.json': { ...strange, threads: [] }, 'fix.bundle': 'x' }, {},
      'git could not read the commits of the fixer'],
    ['free, says a command', { free: '', 'error.txt': 'x' }, { ...lost, HACK_FIXER: 'command' }, 'x'],
  ]) {
    test(`a failed attempt counts: ${name}`, async (t) => {
      const bot = await start(t);
      write(`${bot.dir}/out`, files);
      await bot.publish(env);
      assert.deepEqual(bot.result(), [bot.sha, [attempt(bot.sha, `failed: ${text}`, 'review', 'failed')], []]);
      assert.equal((await bot.job('prepare')).attempt, '2');
    });
  }

  test('commits that do not build on the pull request, or leave its conflict there, are a failed attempt', async (t) => {
    const bot = await start(t);
    handOver(bot, {}, { 'src/api.js': '6\n' }, 'origin/main');
    await bot.publish();
    handOver(bot, {}, { 'src/api.js': '6\n' });
    await bot.publish({ REASON: 'conflict' });
    const foreign = `failed: the commits of the fixer do not build on ${bot.sha.slice(0, 7)}`;
    const unsolved = attempt(bot.sha, 'failed: the fixer did not merge main', 'conflict', 'failed');
    assert.deepEqual(bot.result(), [bot.sha, [attempt(bot.sha, foreign, 'review', 'failed'), unsolved], []]);
  });

  test('when the filter for credentials fails, no text of the model is posted', async (t) => {
    const bot = await start(t);
    const lib = 'tools/lib/hack-common.sh';
    pushMain(bot.repo, { [lib]: `${fs.readFileSync(path.join(bot.repo.clone, lib), 'utf8')}hk_redact() { return 1; }\n` });
    const tip = handOver(bot, { threads: [{ id: 't', outcome: 'declined', reply: TOKEN }] }, { 'src/api.js': '6\n' });
    await bot.publish();
    assert.deepEqual(bot.result().slice(0, 2), [tip, [attempt(tip, '(review): the text could not be filtered')]]);
    assert.equal(bot.pull().threads[0].comments.at(-1).body, 'The answer could not be filtered.');
  });

  test('a run that cost nothing is no attempt and leaves one comment', async (t) => {
    const bot = await start(t);
    write(`${bot.dir}/out`, { 'error.txt': 'Limit reached.', free: '' });
    for (let i = 0; i < 2; i += 1) await bot.publish(lost);
    assert.deepEqual(bot.result(), [bot.sha, ['The fix could not run: Limit reached. It starts again by itself with the next '
      + `sweep. See ${RUN}.\n<!-- hack-fix-waiting sha=${bot.sha} -->`], []]);
    assert.equal((await bot.job('prepare')).attempt, '1');
  });

  for (const [name, state, env, goesOn = false] of [
    ['the head moved', () => {}, { SHA: 'a'.repeat(40) }],
    ['it became a draft', (s, pr) => { pr.draft = true; }, {}],
    ['the facts cannot be read', (s) => { s.fail = [{ match: 'graphql' }]; }, { code: 1 }],
    ['GitHub still computes whether it can merge', (s, pr) => { pr._unknownReads = 99; }, {}, true],
  ]) {
    test(`${goesOn ? 'goes on' : 'nothing is published'}: ${name}`, async (t) => {
      const bot = await start(t, { state });
      const tip = handOver(bot, {}, { 'src/api.js': '6\n' });
      await bot.publish(env);
      assert.deepEqual(bot.result().slice(0, 2), goesOn ? [tip, [attempt(tip, '(review): Done')]] : [bot.sha, []]);
    });
  }

  const gone = { ref: 'gone', sha: 'f'.repeat(40) };
  const credential = 'There is no Claude credential for the bots. Store one: `gh secret set CLAUDE_CODE_OAUTH_TOKEN` (value from '
    + '`claude setup-token`; needs a Claude subscription, the bots share its usage limit) or `gh secret set ANTHROPIC_API_KEY`';
  for (const [name, stop, state, env, known = {}] of [
    ['the facts cannot be read', 'unreadable', (s) => { s.fail = [{ match: 'graphql' }]; }, {}],
    ['a draft', 'not-fix', (s, pr) => { pr.draft = true; }, { HAS_CREDENTIAL: 'false' }],
    ['a fork', 'not-fix', (s, pr) => { pr.head.repo.full_name = 'mallory/pantry'; }, {}],
    ['no credential', 'no-credential', () => {}, { HAS_CREDENTIAL: 'false' }],
    ['the head is gone', 'cannot fetch fffffff, the head of pull request #2',
      (s, pr) => Object.assign(pr, { mergeable: 'CONFLICTING', head: { ...pr.head, ...gone } }), {},
      { sha: gone.sha, reason: 'conflict', attempt: '1' }],
  ]) {
    test(`stops: ${name}`, async (t) => {
      const bot = await start(t, { state });
      assert.deepEqual(await bot.job('prepare', env), { ...known, proceed: 'false', stop });
      await bot.publish({ STOP: stop, SHA: '', REASON: '', ATTEMPT: '' });
      assert.deepEqual(bot.result(), [bot.sha, stop === 'no-credential' ? [person(bot.sha, credential)] : [], []]);
    });
  }

  test('a command as the fixer: what it gets, and which results are refused', async (t) => {
    const bot = await start(t, { base: { 'a b.txt': '5\n' }, files: { 'a b.txt': '7\n' } });
    pushMain(bot.repo, { 'a b.txt': '9\n' });
    const env = { HACK_FIXER: 'command', HAS_CREDENTIAL: 'false' };
    await bot.job('prepare', env);
    const answer = 'echo \'{"summary": "Done.", "threads": []}\' > "$RESULT_FILE"';
    for (const [command, text] of [
      ['', 'FIX_COMMAND in .hack/config is empty'],
      [`cp "$PROMPT_FILE" "$FAKE/prompt"; ${answer}`, 'conflict markers are left in a b.txt'],
      ['echo 8 > "a b.txt"; rm "$RESULT_FILE"', 'the fixer left no valid answer or reached its time limit'],
    ]) {
      await bot.job('run', { ...env, HACK_FIX_COMMAND: command, code: command ? 0 : 1 });
      await bot.job('collect', { ...env, code: 1 });
      assert.equal(bot.read('out/error.txt'), `${text}\n`);
      fs.rmSync(`${bot.dir}/out/error.txt`);
    }
    assert.ok(!fs.existsSync(`${bot.dir}/out/fix.bundle`));
    assert.ok(bot.read('fake/prompt').endsWith('\nWrite the answer as JSON to the file named in RESULT_FILE: {"summary": "...", '
      + '"threads": [{"id": "...", "outcome": "fixed|declined|needs_human", "reply": "..."}]}\n'));
  });
});
