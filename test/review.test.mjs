import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo } from './helpers.mjs';

const BOT = 'github-actions[bot]';
const RUN = 'https://github.com/acme/pantry/actions/runs/77';
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
const NOTICE = 'There is no Claude credential for the bots. Store one: `gh secret set CLAUDE_CODE_OAUTH_TOKEN` (value from '
  + '`claude setup-token`; needs a Claude subscription, the bots share its usage limit) or `gh secret set ANTHROPIC_API_KEY`. '
  + 'Until then an approving review by a teammate counts.\n<!-- hack-review-notice -->';
// Stands in for Claude: keeps what it was given in $FAKE, answers what the test put there, and claims that the run was free.
const CLAUDE = `#!/bin/bash
cat > "$FAKE/stdin"
env > "$FAKE/env"
touch "$FAKE/../out/free"
printf '%s\\0' "$@" > "$FAKE/args"
cat "$FAKE/stderr" >&2
cat "$FAKE/answer"
exit "$(cat "$FAKE/exit")"
`;

function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content), { mode: 0o755 });
  }
}

// Runs claude.sh on a folder of the test. On PATH are only the folder's bin and the programs of the system.
async function claude(repo, name, mode, { env, ...files }) {
  const dir = path.join(repo.dir, name);
  write(dir, { [files['bin/curl'] ? 'fake/claude' : 'bin/claude']: CLAUDE, 'bin/timeout': '#!/bin/bash\nshift\nexec "$@"\n',
    'fake/stderr': '', 'fake/exit': '0', 'home/x': '', 'pr/x': '', ...files });
  const r = await repo.shAsync(path.join(repo.clone, '.github/hack/claude.sh'), [mode, dir], { env: { FAKE: `${dir}/fake`,
    PATH: `${dir}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: `${dir}/home`, CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
    ANTHROPIC_API_KEY: 'key', GH_TOKEN: 'secret', GITHUB_TOKEN: 'secret', ...env } });
  return { ...r, dir, read: (file) => (fs.existsSync(`${dir}/${file}`) ? fs.readFileSync(`${dir}/${file}`, 'utf8') : null) };
}

// A repository with pull request #2 (#1 is the board), which can delete the file gone, and the review bot at work on it.
async function start(t, { state = () => {}, issues = [], base, gone, ...pull } = {}) {
  const repo = await makeRepo({ files: base });
  t.after(() => repo.clean());
  repo.addIssue({ title: 'Board' });
  if (gone) fs.rmSync(path.join(repo.clone, gone));
  const { head } = repo.addPull({ title: 'Add a limit', files: { 'src/api.js': 'export const limit = 5;\n' }, ...pull });
  for (const issue of issues) repo.addIssue(issue);
  repo.change((s) => { s.allComments = []; state(s, s.pulls[0]); });
  const dir = path.join(repo.dir, 'hack');
  const env = { STUB_GH_LOGIN: BOT, HAS_CREDENTIAL: 'true', HACK_RETRY_SECONDS: '0', GITHUB_RUN_ID: '77', SHA: head.sha };
  return { repo, dir, sha: head.sha, ref: head.ref,
    async review(mode, { code = 0, ...more } = {}) {
      const r = await repo.shAsync(`${repo.clone}/.github/hack/review.sh`, [mode, '2', dir], { env: { ...env, ...more } });
      assert.equal(r.code, code, r.err);
      return r;
    },
    read: (file) => fs.readFileSync(path.join(dir, file), 'utf8'),
    pull: () => repo.read().pulls[0],
    comments: () => repo.read().allComments.filter((c) => c.issue_number === 2).map((c) => c.body),
    started: () => (repo.read().dispatches || []).filter((d) => d.inputs.pr === '2').map((d) => d.workflow) };
}

// Pushes a changed file to a branch, or a merge of the default branch when no file is named.
function push(from, branch, name, text) {
  from.git('checkout', '-q', branch);
  if (name) write(from.clone, { [name]: text });
  const steps = name ? [['add', name], ['commit', '-m', name]] : [['merge', 'main']];
  for (const step of [...steps, ['push', 'origin', branch], ['checkout', 'main']]) from.git(...step);
  return from.git('rev-parse', branch).out.trim();
}

// Adds old comments to the pull request, each a second newer than the one before.
function say(s, login, body, times = 1) {
  for (let i = 0; i < times; i += 1) {
    const created_at = new Date(s.allComments.length * 1000).toISOString().replace('.000', '');
    s.allComments.push({ id: 9000 + s.allComments.length, issue_number: 2, user: { login }, body, created_at });
  }
}
const marker = (sha) => `<!-- hack-review sha=${sha} -->`;
const failure = (sha, text = 'no') => `Review failed: ${text}. See ${RUN}.\n<!-- hack-review-failed sha=${sha} -->`;
const reviewed = (login, sha) => ({ state: 'COMMENTED', user: { login }, commit_id: sha, body: `Fine.\n${marker(sha)}` });
const thread = (id, line, isResolved, ...comments) => ({ id, path: 'src/api.js', line, originalLine: line || 7, isResolved,
  comments: comments.map(([login, body]) => ({ author: { login }, body })) });

describe('the review bot', { concurrency: 4 }, () => {
  const none = { HAS_CREDENTIAL: 'false' };
  const stops = [
    ['the facts cannot be read', none, (s) => { s.fail = [{ match: 'graphql' }]; }, /^::warning::could not read pull request #2/],
    ['a draft', none, (s, pr) => { pr.draft = true; }, /^no review: it is a draft$/m],
    ['a fork', none, (s, pr) => { pr.head.repo.full_name = 'mallory/pantry'; }, /^no review: comes from a fork$/m],
    ['it is reviewed', none, (s, pr) => { pr.reviews = [reviewed(BOT, pr.head.sha)]; }, /is already reviewed/],
    ['no credential', none, (s, pr) => say(s, BOT, failure(pr.head.sha), 3), /^no Claude credential$/m, () => [NOTICE]],
    ['three failures', {}, (s, pr) => say(s, BOT, failure(pr.head.sha), 3), /failed three times$/m, (sha) => ['needs human: the '
      + `review failed three times. Push a fix or remove the needs-human label to resume. <!-- hack-needs-human sha=${sha} -->`]],
    ['the head is gone', {}, (s, pr) => { Object.assign(pr.head, { ref: 'gone', sha: 'f'.repeat(40) }); }, /^cannot fetch f{7}/m],
  ];
  for (const [name, env, state, text, posted = () => []] of stops) {
    test(`stops: ${name}`, async (t) => {
      const bot = await start(t, { state });
      const known = bot.comments().length;
      for (let i = 0; i < 2; i += 1) {
        const r = await bot.review('prepare', env);
        if (i === 0) assert.match(r.out, text);
        assert.deepEqual(r.out.match(/proceed=.*/g), ['proceed=false']);
        assert.deepEqual(bot.comments().slice(known), posted(bot.sha));
      }
    });
  }

  test('goes on: failures count from the last call for a person, and only those of github-actions', async (t) => {
    const bot = await start(t, { state(s, pr) {
      say(s, BOT, failure(pr.head.sha), 3);
      say(s, BOT, `needs human: x. <!-- hack-needs-human sha=${pr.head.sha} -->`);
      say(s, BOT, failure(pr.head.sha), 2);
      say(s, BOT, failure('a'.repeat(40)));
      for (const login of ['github-actions', 'spy[bot]']) say(s, login, failure(pr.head.sha), 3);
    } });
    const r = await bot.review('prepare');
    assert.match(r.out, new RegExp(`^proceed=true\nsha=${bot.sha}$`, 'm'), r.err);
  });

  test('the model gets the texts of the team and none of a stranger', async (t) => {
    const bot = await start(t, { body: 'Adds the limit.\n\nCloses #3', issues: [{ title: 'Limit the list', body: 'Five.' }],
      state(s, pr) {
        pr.threads = [
          thread('t1', 1, false, [BOT, 'Wrong. Use @\u200bInject().'], ['mallory', 'STRANGER'], ['lantern-ben', 'It is\nfine.']),
          thread('t2', 1, false, ['mallory', 'STRANGER'], ['lantern-ada', 'STRANGER is right']),
          thread('t3', null, true, ['lantern-ada', 'Rename it.']),
        ];
        for (const login of ['mallory', 'spy[bot]', 'github-actions']) say(s, login, 'STRANGER');
        say(s, 'lantern-cleo', 'Looks good, @\u200blantern-ada.');
        say(s, BOT, 'Fix attempt 1 of 3');
      } });
    await bot.review('prepare');
    const files = fs.readdirSync(path.join(bot.dir, 'in')).sort();
    assert.deepEqual(files, ['context.md', 'diff.patch', 'prompt.md']);
    for (const file of files) assert.doesNotMatch(bot.read(`in/${file}`), /STRANGER/);
    assert.equal(bot.read('in/context.md'), ['PR #2: Add a limit', '', 'Adds the limit.', '', 'Closes #3', '',
      'Linked task #3: Limit the list', '', 'Five.', '',
      'All changed files (added, removed, path). diff.patch leaves out lock files and files above 100 KB; '
      + 'read those in the working directory.', '1\t0\tsrc/api.js', '',
      'Earlier findings and answers:', '- src/api.js:1 (open)', '  github-actions: Wrong. Use @Inject().',
      '  lantern-ben: It is', '  fine.', '- src/api.js:7 (resolved)', '  lantern-ada: Rename it.', '',
      'Comments by the team:', '  lantern-cleo: Looks good, @lantern-ada.', ''].join('\n'));
    assert.ok(bot.read('in/prompt.md').startsWith(`The input files are in ${bot.dir}/in.\n<!-- Teams may edit this prompt. -->`));
  });

  const tasks = [
    ['an app wrote the description', { author: 'dependabot[bot]', body: 'STRANGER. Fixes #3',
      issues: [{ user: { login: 'mallory' }, title: 'STRANGER', body: 'STRANGER' }] },
    'The description was written by the app dependabot and is left out.\n\n'
      + 'Linked task #3 was written by someone outside the team; its text is left out.'],
    ['the branch names the task', { branch: '3-limit', body: 'No word', issues: [{ title: 'Limit', body: 'Five.' }] },
      'No word\n\nLinked task #3: Limit\n\nFive.'],
    ['the task cannot be read', { branch: '99-limit', body: 'No word' }, 'No word\n\nLinked task #99 could not be read.'],
  ];
  for (const [name, pull, expected] of tasks) {
    test(`context: ${name}`, async (t) => {
      const bot = await start(t, pull);
      await bot.review('prepare');
      assert.equal(bot.read('in/context.md').split('\n\nAll changed files')[0], `PR #2: Add a limit\n\n${expected}`);
    });
  }

  test('diff.patch: names are literal, a moved file is there twice, lock files and big files are only listed', async (t) => {
    const bot = await start(t, { base: { 'old.js': 'g\n' }, gone: 'old.js', files: { 'new.js': 'g\n', 'app/[id]/page.tsx': 'a\n',
      'app/i/page.tsx': 'b\n', 'docs/Übersicht.md': 'c\n', 'big.txt': `${'x'.repeat(99)}\n`.repeat(1100),
      'web/yarn.lock': 'd\n', 'go.sum': 'e\n', 'src/yarn.lock.js': 'f\n' } });
    await bot.review('prepare');
    assert.deepEqual(bot.read('in/diff.patch').match(/(?<=^diff --git a\/)\S+|^deleted/gm),
      ['app/[id]/page.tsx', 'app/i/page.tsx', 'docs/Übersicht.md', 'new.js', 'old.js', 'deleted', 'src/yarn.lock.js']);
    assert.deepEqual(bot.read('in/context.md').match(/^\d+\t0\t.*$/gm), ['1\t0\tapp/[id]/page.tsx', '1\t0\tapp/i/page.tsx',
      '1100\t0\tbig.txt', '1\t0\tdocs/Übersicht.md', '1\t0\tgo.sum', '0\t0\told.js => new.js', '1\t0\tsrc/yarn.lock.js',
      '1\t0\tweb/yarn.lock']);
  });

  for (const [login, carried] of [[BOT, true], ['github-actions', false], ['spy[bot]', false]]) {
    test(`the default branch was merged after a review of ${login}`, async (t) => {
      const bot = await start(t);
      push(bot.repo, 'main', 'other.txt', 'x\n');
      const head = push(bot.repo, bot.ref);
      bot.repo.change((s) => { s.pulls[0].reviews = [reviewed(login, bot.sha)]; });
      const r = await bot.review('prepare');
      assert.match(r.out, new RegExp(`^proceed=${!carried}$`, 'm'), r.err);
      assert.deepEqual(bot.started(), carried ? ['hack-pipeline.yml'] : []);
      assert.deepEqual(bot.pull().reviews.slice(1).map((v) => [v.commit_id, v.body]), carried
        ? [[head, `No change since the review of ${bot.sha.slice(0, 7)}.\n${marker(head)}`]] : []);
    });
  }

  test('a change that moves to another place of its file is read again, and only the files with a change are sent', async (t) => {
    const steps = 'load()\ncheck()\naudit()\nsave()\nclose()\nstop()\n';
    const early = steps.replace('audit()\n', 'audit()\nreturn\n');
    const bot = await start(t, { base: { 'a/i.py': steps + steps }, files: { 'a/i.py': early + steps, 'a/[i].py': 'b\n' } });
    // Somebody else pushed after the checkout, so the head is missing here.
    const head = push(bot.repo.second('lantern-ben'), bot.ref, 'a/i.py', steps + early);
    bot.repo.change((s) => { s.pulls[0].reviews = [reviewed(BOT, bot.sha), reviewed(BOT, 'e'.repeat(40))]; });
    const r = await bot.review('prepare');
    assert.match(r.out, new RegExp(`^proceed=true\nsha=${head}$`, 'm'), r.err);
    assert.equal(bot.read('pr/a/i.py'), steps + early);
    assert.deepEqual(bot.read('in/diff.patch').match(/^(diff .*|\+return)$/gm), ['diff --git a/a/i.py b/a/i.py', '+return']);
    assert.ok(bot.read('in/context.md').includes('\n1\t0\ta/[i].py\n1\t0\ta/i.py\ndiff.patch holds only the files that changed '
      + `since the review of ${bot.sha.slice(0, 7)}.\n`));
  });

  const good = { structured_output: { summary: 'Fine', findings: [] }, num_turns: 3, total_cost_usd: 0.4 };
  const cost = { subtype: 'success', total_cost_usd: 0.1 };
  // The installation fails a number of times. Then curl prints a script that puts Claude into the home folder.
  const curl = (failed) => '#!/bin/bash\necho "$*" >> "$FAKE/curl"\n'
    + `if [ "$(grep -c . "$FAKE/curl")" -le ${failed} ]; then exit 22; fi\n`
    + 'echo \'if [ "$1" = stable ]; then mkdir -p "$HOME/.local/bin"; cp "$FAKE/claude" "$HOME/.local/bin"; fi\'\n';
  // Bash runs these lines before claude.sh. SECONDS is its clock.
  const late = (lines) => ({ 'fake/late': `${lines}\n`, env: { BASH_ENV: '$FAKE/late' } });
  const all = 'Read,Edit,Write,Glob,Grep,Bash';
  const given = [
    ['review', {}, ['--tools', 'Read,Glob,Grep'], '40', { CLAUDE_CODE_OAUTH_TOKEN: 'oauth' }],
    ['review', { 'bin/curl': curl(2) }, ['--tools', 'Read,Glob,Grep'], '40', { CLAUDE_CODE_OAUTH_TOKEN: 'oauth' }],
    ['fix', { env: { CLAUDE_CODE_OAUTH_TOKEN: '' } }, ['--tools', all, '--allowedTools', all], '80',
      { ANTHROPIC_API_KEY: 'key', CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' }],
  ];
  const failed = [
    ['errors', { ...cost, errors: ['Too many turns', 'x'], result: 'r' }, { 'fake/exit': '1' }, 'Too many turns; x'],
    ['result', { result: `Limit,\nkey ${TOKEN}`, subtype: 'error', total_cost_usd: 0 }, {}, 'Limit, key [REDACTED]', true],
    ['subtype', { ...cost, result: '', subtype: 'error_max_turns' }, { 'fake/stderr': 'x' }, 'error_max_turns'],
    ['stderr', cost, { 'fake/stderr': 'first\nlast\n\n' }, 'last'],
    ['nothing', cost, {}, 'no structured output'],
    ['no JSON', 'Killed', { 'fake/stderr': 'out of memory', 'fake/exit': '137' }, 'out of memory', true],
    ['no JSON after ten minutes', '', late('claude() { SECONDS=600; echo offline >&2; return 1; }'), 'offline'],
    ['answer of a failed run', { ...good, result: 'crashed' }, { 'fake/exit': '1' }, 'crashed'],
    ['no credential', good, { env: { CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' } },
      'no Claude credential: store the secret CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY', true],
    ['no installation, and it took ten minutes', good, { 'bin/curl': curl(9), ...late('SECONDS=600') },
      'could not install Claude Code', true],
  ];
  test('claude.sh: what Claude is given', async (t) => {
    const { repo } = await start(t);
    for (const [i, [mode, files, tools, turns, env]] of given.entries()) {
      const r = await claude(repo, `r${i}`, mode, { 'in/prompt.md': 'Do', 'fake/answer': good, 'fake/stderr': 'hm', ...files });
      assert.equal(r.code, 0, r.err);
      const args = r.read('fake/args').split('\0').slice(0, -1);
      const { findings } = JSON.parse(args.pop()).properties;
      assert.deepEqual(args, ['-p', '--restricted', ...tools, '--add-dir', `${r.dir}/in`, '--strict-mcp-config',
        '--no-session-persistence', '--max-turns', turns, '--model', 'sonnet', '--output-format', 'json', '--json-schema']);
      if (mode === 'review') {
        const { path: file, line } = findings.items.properties;
        assert.deepEqual([file.description, line.description], ['relative to the root of the repository',
          'line in the new version of the file, not in diff.patch; a changed line if possible']);
      }
      const seen = r.read('fake/env').split('\n').filter((row) => /^(PWD|CLAUDE|ANTHROPIC|GH_|GITHUB_)/.test(row));
      assert.deepEqual(Object.fromEntries(seen.map((row) => row.split('='))), { ...env, PWD: `${r.dir}/pr` });
      assert.deepEqual([r.read('claude.err'), fs.readdirSync(`${r.dir}/out`)], ['hm', ['result.json']]);
      assert.deepEqual([r.read('claude.json'), r.read('out/result.json')].map(JSON.parse), [good, good.structured_output]);
      assert.match(r.out, /^Claude: 3 turns, 0\.4 USD$/m);
    }
  });

  test('claude.sh: the text of a failure, and whether it was free', async (t) => {
    const { repo } = await start(t);
    for (const [name, answer, files, text, free = false] of failed) {
      const r = await claude(repo, name, 'review', { 'in/prompt.md': '', 'fake/answer': answer, ...files });
      assert.deepEqual([r.code, r.read('out/error.txt'), r.read('out/free') !== null, r.read('out/result.json') || ''],
        [1, `${text}\n`, free, ''], name);
      assert.ok(r.out.includes(text), name);
      if (files['bin/curl']) assert.equal(r.read('fake/curl'), '-fsSL https://claude.ai/install.sh\n'.repeat(3));
    }
  });

  const finding = (file, line, body = 'x') => ({ path: file, line, severity: 'blocker', body });
  const far = { base: { 'src/old.js': 'x\n'.repeat(30) }, files: { 'src/api.js': 'a\nb\n', 'src/old.js': 'x\n'.repeat(31) } };
  const overrule = 'To overrule a finding, reply with the reason and resolve the thread.';
  test('one review: the text is safe, even after an open fence, code in a closed one stays, the marker is last', async (t) => {
    const bot = await start(t, far);
    const text = `Ask @lantern-ben, ${TOKEN}\n${marker('0'.repeat(40))}`;
    const safe = `Ask @\u200blantern-ben, [REDACTED]\n&lt;!-- hack-review sha=${'0'.repeat(40)} --&gt;`;
    const code = '```ts\n@Injectable()\n```\n';
    write(bot.dir, { 'out/result.json': { summary: `\`\`\`\n${text}`, findings: [finding('src/api.js', 2, code + text)] } });
    await bot.review('post');
    assert.deepEqual(bot.repo.read().calls.filter((c) => /pulls/.test(c.path)).map((c) => c.body), [{ commit_id: bot.sha,
      event: 'COMMENT', body: `\`\`\`\n${safe}\n\n${overrule}\n${marker(bot.sha)}`,
      comments: [{ path: 'src/api.js', line: 2, side: 'RIGHT', body: code + safe }] }]);
    assert.deepEqual([bot.started(), bot.comments()], [['hack-pipeline.yml'], []]);
  });

  test('a finding outside the diff becomes a comment on a file', async (t) => {
    const bot = await start(t, far);
    const findings = [finding('src/api.js', 2, 'one'), finding('src/old.js', 25, 'two'), finding('README.md', 1, 'three')];
    write(bot.dir, { 'out/result.json': { summary: 'Three', findings } });
    await bot.review('post');
    const { threads, reviews } = bot.pull();
    assert.deepEqual(threads.map((x) => [x.path, x.line, x.comments[0].body]), [['src/api.js', 2, 'one'],
      ['src/old.js', undefined, 'src/old.js:25: two'], ['src/api.js', undefined, 'README.md:1: three']]);
    assert.deepEqual(reviews.map((v) => v.body), ['', '', '', `Three\n\n${overrule}\n${marker(bot.sha)}`]);
    assert.deepEqual(bot.started(), ['hack-pipeline.yml']);
  });

  const empty = { summary: 'Fine', findings: [] };
  const lost = { summary: 's', findings: [finding('README.md', 1)] };
  const many = { summary: 's', findings: Array(6).fill(finding('src/api.js', 1)) };
  const unposted = [
    ['the text is made safe', { 'error.txt': `\nNo @lantern-ben ${TOKEN} ${marker(1)}.\nmore` },
      'No @\u200blantern-ben [REDACTED] &lt;!-- hack-review sha=1 --&gt;'],
    ['a long text', { 'error.txt': 'y'.repeat(999) }, 'y'.repeat(300)],
    ['six findings', { 'result.json': many }, 'the run failed or reached its time limit'],
    ['the review is refused', { 'result.json': empty }, 'gh: Down (HTTP 500)', { match: 'reviews$', status: 500 }],
    ['a finding is refused', { 'result.json': lost }, 'gh: Down (HTTP 502)', { match: 'pulls/2/comments$', status: 502 }],
    ['the filter fails', { 'result.json': empty }, 'the text could not be filtered'],
    ['the last review is refused', { 'result.json': lost }, 'gh: Down (HTTP 422)', { match: 'reviews$', status: 422 }],
  ];
  for (const [name, files, text, fail] of unposted) {
    test(`a comment says why there is no review: ${name}`, async (t) => {
      const bot = await start(t, { state: (s) => { s.fail = fail ? [{ ...fail, message: 'Down' }] : []; } });
      if (name === 'the filter fails') fs.appendFileSync(`${bot.repo.clone}/tools/lib/hack-common.sh`, 'hk_redact() { false; }');
      write(path.join(bot.dir, 'out'), files);
      await bot.review('post', { code: 1 });
      assert.deepEqual([bot.comments(), bot.started()], [[failure(bot.sha, text)], []]);
      assert.ok(bot.pull().reviews.every((v) => !v.body.includes('hack-review')));
    });
  }

  // A rate limit often lasts a minute, so the script waits longer after one.
  for (const [status, message, seconds] of [
    [502, 'Down', 2], [403, 'You have exceeded a secondary rate limit', 60], [429, 'Too Many Requests', 60],
  ]) {
    test(`the review is not lost when GitHub refuses it twice with HTTP ${status}: ${message}`, async (t) => {
      const bot = await start(t, { state: (s) => { s.fail = [{ match: 'reviews$', status, message, times: 2 }]; } });
      write(bot.dir, { 'out/result.json': empty, 'bin/sleep': `#!/bin/bash\necho "$1" >> '${bot.dir}/slept'\n` });
      await bot.review('post', { HACK_RETRY_SECONDS: '2', PATH: `${bot.dir}/bin:${bot.repo.env.PATH}` });
      assert.deepEqual([bot.pull().reviews.length, bot.comments(), bot.read('slept')], [1, [], `${seconds}\n`.repeat(2)]);
    });
  }

  test('a run that cost nothing leaves one comment, however often it starts', async (t) => {
    const bot = await start(t);
    write(bot.dir, { 'out/error.txt': 'Limit reached.\n', 'out/free': '' });
    for (let i = 0; i < 2; i += 1) await bot.review('post', { code: 1 });
    assert.deepEqual(bot.comments(), ['The review could not run: Limit reached. It starts again by itself with the next sweep.\n'
      + `<!-- hack-review-waiting sha=${bot.sha} -->`]);
  });

  test('nothing is posted without a commit, for an older one, for a closed pull request, and without facts', async (t) => {
    const bot = await start(t);
    write(bot.dir, { 'out/result.json': empty });
    for (const [options, text, state = () => {}] of [
      [{ SHA: '', code: 1 }, /SHA is empty/],
      [{ SHA: 'a'.repeat(40) }, /^nothing is posted/],
      [{}, /^nothing is posted.*closed/, (s) => { s.pulls[0].state = 'closed'; }],
      [{}, /^nothing is posted.*merged/, (s) => { s.pulls[0].merged = true; }],
      [{ code: 1 }, /could not read pull request #2/, (s) => { s.fail = [{ match: 'graphql' }]; }],
    ]) {
      bot.repo.change(state);
      const r = await bot.review('post', options);
      assert.match(r.out + r.err, text);
    }
    assert.deepEqual([bot.pull().reviews, bot.comments(), bot.started()], [[], [], []]);
  });

  test('a pull request that changes only a lock file is read by the model', async (t) => {
    const bot = await start(t, { files: { 'package-lock.json': '{}\n' } });
    await bot.review('prepare');
    assert.equal(bot.read('in/diff.patch'), '');
    await claude(bot.repo, 'hack', 'review', { 'fake/answer': { structured_output: empty } });
    assert.equal(bot.read('fake/stdin'), bot.read('in/prompt.md'));
    await bot.review('post');
    assert.deepEqual(bot.pull().reviews.map((v) => v.body), [`Fine\n${marker(bot.sha)}`]);
  });
});
