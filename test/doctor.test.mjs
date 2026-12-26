// `doctor`, `work` and the other commands that need a clone, against the pretend GitHub in test/stub.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo } from './helpers.mjs';

const cli = fileURLToPath(new URL('../bin/hack-setup.js', import.meta.url));
const APPLY = 'run npx team-repo-setup apply --repo acme/pantry';
const SECRETS = ['CLAUDE_CODE_OAUTH_TOKEN', 'NORTHWIND_MAPS_KEY', 'QUILLSTACK_API_KEY', 'LEDGERLY_SECRET_KEY', 'LEDGERLY_WEBHOOK_SECRET'];
const protectedBy = (context) => ({ main: { required_status_checks: { strict: false, checks: [{ context, app_id: null }] } } });

// The example project, with everything as it should be.
async function healthy(t, state = {}) {
  const r = await makeRepo({ state: { secrets: SECRETS, protection: protectedBy('ci'), ...state } });
  t.after(r.clean);
  r.addIssue({ title: 'Message Board', labels: [{ name: 'board' }] });
  return r;
}
const doctor = (r, env, cwd) => r.shAsync('node', [cli, 'doctor'], { cwd, env: { HACK_AGENT_CMD: 'sh -c true', ...env } });
const status = (r) => r.shAsync('node', [cli, 'status']);
const troubles = (res) => res.out.split('\n').filter((line) => /^(warn|FAIL)/.test(line));
const read = (r, file) => fs.readFileSync(path.join(r.clone, file), 'utf8');
const remove = (r, file) => fs.rmSync(path.join(r.clone, file), { recursive: true });
const put = (r, file, text) => {
  fs.mkdirSync(path.dirname(path.join(r.clone, file)), { recursive: true });
  fs.writeFileSync(path.join(r.clone, file), text);
};

// A PATH with these programs and no others.
function only(r, ...programs) {
  const dir = fs.mkdtempSync(path.join(r.dir, 'bin-'));
  for (const name of ['node', 'sh', ...programs]) fs.symlinkSync(r.sh('sh', ['-c', `command -v ${name}`]).out.trim(), path.join(dir, name));
  return { PATH: dir };
}

// A PATH on which this script is the first program with its name.
function first(r, name, script) {
  const dir = fs.mkdtempSync(path.join(r.dir, 'bin-'));
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { PATH: `${dir}:${r.env.PATH}` };
}

describe('doctor', { concurrency: 4 }, () => {
  test('everything is as it should be, seen from any folder of the clone', async (t) => {
    const r = await healthy(t);
    const res = await doctor(r, {}, path.join(r.clone, 'tools/lib'));
    assert.equal(res.out, `ok    bash is installed
ok    git is installed
ok    gh is installed
ok    script is available for work session logs
ok    repository acme/pantry
ok    repository configuration is present
ok    agent command sh is on PATH
ok    gh is authenticated as @lantern-ada
ok    default branch is main
ok    branch protection is enabled on main
ok    GitHub Actions are enabled
ok    Claude credential: CLAUDE_CODE_OAUTH_TOKEN

All required checks passed.
`);
    assert.equal(res.code, 0);
  });

  test('a missing program is called missing, and without gh nothing is said about GitHub', async (t) => {
    const r = await healthy(t);
    const noGh = await doctor(r, { ...only(r, 'git', 'bash', 'script'), HACK_AGENT_CMD: 'claude -p' });
    const gh = 'FAIL  gh is not installed: https://cli.github.com';
    assert.deepEqual(troubles(noGh), [gh, 'warn  claude is not installed (Agent command in PROJECT.md or HACKATHON.md)']);
    assert.deepEqual([noGh.code, noGh.err], [1, '']);
    const none = await doctor(r, only(r));
    const script = 'warn  script is not installed: `work` runs without a session log';
    assert.equal(none.out, `FAIL  bash is not installed\nFAIL  git is not installed\n${gh}\n${script}\n\n3 problem(s) to fix.\n`);
  });

  test('every broken part of the clone is named', async (t) => {
    const r = await healthy(t);
    const deleted = (file) => `${file} was deleted here; run git checkout HEAD -- ${file}`;
    const workflows = ['ci', 'verify', 'review'].map((name) => `.github/workflows/hack-${name}.yml`);
    for (const file of ['tools/task', ...workflows, '.github/hack/ci.sh']) remove(r, file);
    fs.chmodSync(path.join(r.clone, 'tools/wt'), 0o644);
    put(r, 'CLAUDE.md', 'My own rules.\n');
    const broken = [
      `FAIL  ${deleted('tools/task')}`,
      `FAIL  tools/wt is not executable; ${APPLY}`,
      ...workflows.map((file) => `FAIL  ${deleted(file)}`),
      `FAIL  ${deleted('.github/hack/ci.sh')}`,
      `FAIL  CLAUDE.md must include @AGENTS.md; ${APPLY}`,
    ];
    assert.deepEqual(troubles(await doctor(r)), broken);
    assert.equal((await status(r)).err, `hack-setup: ${deleted('tools/task')}\n`);
    // Without integrations nobody needs hack-verify. Your own settings win over those of the team, the environment over both.
    put(r, '.hack/integrations.tsv', '# only the names of the columns\n');
    put(r, '.hack/manifest', read(r, '.hack/manifest').replace(/^.*hack-(verify|review)\.yml\n/gm, ''));
    put(r, '.git/hack-setup/config', 'REVIEWER=none\n');
    const others = broken.filter((line) => !line.includes('hack-verify'));
    assert.deepEqual(troubles(await doctor(r, { HACK_REVIEWER: 'claude' })), others);
    assert.deepEqual(troubles(await doctor(r)), others.filter((line) => !line.includes('hack-review')));
    remove(r, '.hack/config');
    assert.deepEqual(troubles(await doctor(r)), [`FAIL  ${deleted('.hack/config')}`], 'your own settings are still there');
    r.git('remote', 'remove', 'origin');
    assert.deepEqual(troubles(await doctor(r)), ['FAIL  this directory is not a GitHub clone']);
  });

  test('a clone without the setup is told in one line how to get it, by doctor and by status', async (t) => {
    const r = await healthy(t);
    const says = async (help) => {
      assert.deepEqual(troubles(await doctor(r)), [`FAIL  ${help}`]);
      const { code, err } = await status(r);
      assert.deepEqual([code, err], [1, `hack-setup: ${help}\n`]);
    };
    r.git('switch', '-q', '--orphan', 'before');
    r.git('commit', '-q', '--allow-empty', '-m', 'before the setup');
    await says('this clone is older than the setup; run: git switch main && git pull');
    r.git('push', '-qf', 'origin', 'before:main');
    await says(`no setup here yet; ${APPLY}`);
    const { number } = r.addPull({ branch: 'hack-setup' });
    r.git('switch', '-q', 'before');
    await says(`no setup here yet; merge the setup pull request #${number}`);
  });

  test('a missing file comes with git pull when main has it, else with apply', async (t) => {
    const r = await healthy(t);
    r.git('rm', '-q', 'tools/test');
    r.git('commit', '-qm', 'an older setup');
    r.git('push', '-q');
    assert.deepEqual(troubles(await doctor(r)), [`FAIL  tools/test is missing; ${APPLY}`]);
    const ben = r.second('lantern-ben');
    r.git('revert', '--no-edit', 'HEAD');
    r.git('push', '-q');
    assert.deepEqual(troubles(await doctor(ben)), ['FAIL  tools/test is missing; run git pull --no-rebase origin main']);
    r.change((s) => { s.fail = [{ match: 'tools/test', status: 500, message: 'no' }]; });
    const reason = 'gh api repos/acme/pantry/contents/tools/test?ref=main failed: gh: no (HTTP 500)';
    assert.deepEqual(troubles(await doctor(ben)), [`FAIL  tools/test is missing, and GitHub does not say why: ${reason}`]);
  });

  test('a program of somebody else in the place of ours is named, and CLAUDE.md may be a link to AGENTS.md', async (t) => {
    const r = await healthy(t);
    remove(r, 'CLAUDE.md');
    fs.symlinkSync('AGENTS.md', path.join(r.clone, 'CLAUDE.md'));
    put(r, '.hack/manifest', read(r, '.hack/manifest').replace(/^.* tools\/test\n/m, ''));
    const foreign = `FAIL  tools/test is not from hack-setup, which needs its own there: move yours away, then ${APPLY}`;
    assert.deepEqual(troubles(await doctor(r)), [foreign]);
    remove(r, '.hack/manifest'); // now nobody knows whose the files are
    assert.deepEqual(troubles(await doctor(r)), ['FAIL  .hack/manifest was deleted here; run git checkout HEAD -- .hack/manifest']);
  });

  test('every missing part on GitHub is named', async (t) => {
    const r = await healthy(t, { secrets: SECRETS.slice(1), protection: {}, scopes: ['repo'], actionsPermissions: { enabled: false } });
    r.change((s) => { s.repo.permissions = { push: false }; });
    r.git('rm', '-q', '--cached', '.github/workflows/hack-sweeper.yml');
    r.git('commit', '-qm', 'without the sweeper');
    r.git('push', '-q', 'origin', 'main');
    const res = await doctor(r, { HACK_FIXER: 'command', HACK_FIX_SECRET: 'FIX_KEY' });
    assert.deepEqual(troubles(res), [
      'warn  gh token lacks workflow scope; run gh auth refresh -h github.com -s workflow',
      'FAIL  @lantern-ada cannot push to acme/pantry yet: accept the invitation at https://github.com/acme/pantry/invitations, or ask an '
        + 'owner to invite you',
      `FAIL  hack-sweeper.yml is not on main yet: ${APPLY} --push`,
      `warn  branch protection is not enabled on main; ${APPLY}`,
      'FAIL  GitHub Actions are disabled or limited to local actions; enable them in repository settings',
      'FAIL  Claude credential is missing; run: gh secret set CLAUDE_CODE_OAUTH_TOKEN (value from claude setup-token)',
      'FAIL  fix secret FIX_KEY is missing; run gh secret set FIX_KEY',
    ]);
  });

  test('protection must require the check that the pipeline posts', async (t) => {
    const r = await healthy(t, { protection: protectedBy('gate'), secrets: [...SECRETS, 'ANTHROPIC_API_KEY', 'FIX_KEY'] });
    const res = await doctor(r, { HACK_FIX_SECRET: 'NOT_USED_BY_CLAUDE' });
    assert.deepEqual(troubles(res), [`warn  main is protected, but the check ci is not required; ${APPLY}`]);
    assert.match(res.out, /^ok {4}Claude credential: CLAUDE_CODE_OAUTH_TOKEN \(used first\), ANTHROPIC_API_KEY$/m);
    assert.equal(res.code, 0);
    const command = { HACK_FIXER: 'command', HACK_FIX_SECRET: 'FIX_KEY' };
    assert.deepEqual(troubles(await doctor(r, { HACK_REQUIRED_CHECK: 'gate', ...command })), []);
    r.change((s) => { s.fail = [{ match: 'main/protection', status: 403, message: 'Must have admin rights' }]; });
    assert.deepEqual(troubles(await doctor(r)), [], 'only admins may see the details');
  });

  test('what cannot be read is said, with the reason', async (t) => {
    const no = (match, status) => ({ match, status, message: 'no' });
    const fail = [no('hack-ci', 500), no('branches/main$', 500), no('issues/1$', 500), no('permissions', 403), no('secrets', 403)];
    const r = await healthy(t, { fail });
    const failed = (route, status) => `gh api repos/acme/pantry${route} failed: gh: no (HTTP ${status})`;
    assert.deepEqual(troubles(await doctor(r)), [
      `FAIL  could not read hack-ci.yml on main: ${failed('/contents/.github/workflows/hack-ci.yml?ref=main', 500)}`,
      `warn  could not read branch protection on main: ${failed('/branches/main', 500)}`,
      `FAIL  cannot read the board issue #1, so no work is handed out: ${failed('/issues/1', 500)}`,
      `warn  could not read GitHub Actions settings: ${failed('/actions/permissions', 403)}`,
      'warn  cannot list repository secrets; only people with secret listing access can check them',
    ]);
    r.change((s) => { s.fail = [no('secrets', 500)]; });
    const secrets = `warn  could not list repository secrets: ${failed('/actions/secrets?per_page=100', 500)}`;
    assert.deepEqual(troubles(await doctor(r)), [secrets]);
    r.change((s) => { s.fail = [no('repos/acme/pantry$', 404)]; });
    assert.deepEqual(troubles(await doctor(r)), [`FAIL  could not read repository settings: ${failed('', 404)}`]);
  });

  test('not signed in is something else than a GitHub that cannot be reached', async (t) => {
    const r = await healthy(t);
    const gh = (words, answer) => first(r, 'gh', `[ "$1" = auth ] && echo '${words}' >&2 || echo '${answer}' >&2; exit 1`);
    const signIn = 'FAIL  gh is not authenticated; run gh auth login';
    const nobody = gh('You are not logged into any GitHub hosts. To log in, run: gh auth login',
      'To get started with GitHub CLI, please run:  gh auth login');
    assert.deepEqual(troubles(await doctor(r, nobody)), [signIn]);
    const offline = gh('X Failed to log in to github.com using token (GH_TOKEN). The token in GH_TOKEN is invalid.',
      'error connecting to api.github.com');
    const reason = 'gh api user failed: error connecting to api.github.com';
    assert.deepEqual(troubles(await doctor(r, offline)), [`FAIL  GitHub cannot be reached: ${reason}`]);
    r.change((s) => { s.fail = [{ match: '^user$', status: 401, message: 'Bad credentials' }]; });
    assert.deepEqual(troubles(await doctor(r)), [signIn], 'the token has expired');
  });

  test('what keeps the work waiting is a warning, and the last line counts the warnings', async (t) => {
    const r = await healthy(t, { secrets: ['CLAUDE_CODE_OAUTH_TOKEN'] });
    r.change((s) => { s.issues[0].labels.push({ name: 'pause' }); });
    const dora = r.second('late-dora');
    put(dora, '.hack/integrations.tsv', 'maps\tMaps\tlantern-ben\t\tMAPS_KEY LOCAL_KEY\ttrue\tMAPS_KEY:github LOCAL_KEY:web/.env.local\n');
    const res = await doctor(dora);
    assert.deepEqual(troubles(res).slice(1), [
      'warn  the label pause is on the board issue #1: no work is handed out, nothing is reviewed, fixed or merged',
      'warn  secret MAPS_KEY is missing: @lantern-ben runs tools/task secret MAPS_KEY',
    ]);
    assert.match(troubles(res)[0], /^warn {2}@late-dora is not in the team table of PROJECT\.md: tools\/task next has no area for you/);
    assert.match(res.out, /\n\nNo problems, but 3 thing\(s\) to look at\.\n$/);
    assert.equal(res.code, 0);
  });

  // The responder notes the log it was given, and whether somebody stops it. The agent waits for the first note. Both give up after ten seconds.
  const RESPONDER = `#!/bin/sh
trap 'echo stopped >> note; exit' TERM
echo "log \${HACK_SESSION_LOG-none}" > note
for i in $(seq 100); do sleep 0.1; done
echo 'never stopped' >> note
`;
  const AGENT = ['sh', '-c', 'for i in $(seq 100); do [ -s note ] && break; sleep 0.1; done; echo "log $HACK_SESSION_LOG"; exit 3'];
  const NO_LOG = 'hack-setup: not a terminal; running without a session log\n';
  const work = (r, ...args) => r.shAsync('node', [cli, 'work', ...args]);

  test('work: the responder gets the log only with --log, and is stopped after the agent', async (t) => {
    const r = await healthy(t);
    const clone = fs.realpathSync(r.clone);
    put(r, 'tools/respond', RESPONDER);
    r.git('switch', '-qc', '12-ping');
    const a = await work(r, '--', ...AGENT);
    assert.deepEqual([a.code, a.out, a.err], [3, `log ${clone}/.hack/session.log\n`, NO_LOG]);
    while (!read(r, 'note').includes('stopped')) await new Promise((done) => { setTimeout(done, 50); });
    assert.equal(read(r, 'note'), 'log none\nstopped\n');
    assert.match(read(r, '.hack/status.md'), /^Task: #12\nBranch: 12-ping$/m);
    remove(r, 'note');
    put(r, '.hack/status.md', 'Task: the one I wrote down\n');
    const b = await work(r, '--log', 'my.log', '--', ...AGENT);
    assert.equal(b.out, `log ${clone}/my.log\n`);
    assert.equal(read(r, 'note').split('\n')[0], `log ${clone}/my.log`);
    assert.equal(read(r, '.hack/status.md'), 'Task: the one I wrote down\n');
  });

  test('work: a command without options needs no --, and what cannot start is named', async (t) => {
    const r = await healthy(t);
    fs.chmodSync(path.join(r.clone, 'tools/respond'), 0o644);
    remove(r, '.hack/status.template.md');
    const reason = `spawn ${fs.realpathSync(r.clone)}/tools/respond EACCES`;
    const a = await work(r, '--', 'sh', '-c', 'exit 3');
    assert.deepEqual([a.code, a.err], [3, `${NO_LOG}hack-setup: responder could not start: ${reason}; continuing without it\n`]);
    remove(r, 'tools/respond');
    const noResponder = 'hack-setup: tools/respond is missing; continuing without the responder\n';
    for (const [args, code, err] of [
      [['false'], 1, noResponder + NO_LOG],
      [['nosuch'], 1, 'hack-setup: could not start nosuch: is it installed?\n'],
      [[], 1, 'hack-setup: usage: npx team-repo-setup work [--log FILE] -- <agent command...>\n'],
    ]) {
      const res = await work(r, ...args);
      assert.deepEqual([res.code, res.err], [code, err]);
    }
  });

  test('work stops when a branch has put a link in the place of a file that it reads or writes', async (t) => {
    const r = await healthy(t);
    const profile = path.join(r.dir, 'profile');
    for (const name of ['.hack/session.log', '.hack/status.md', '.hack/status.template.md', '.hack']) {
      const link = path.join(fs.realpathSync(r.clone), name);
      fs.rmSync(link, { recursive: true, force: true });
      fs.symlinkSync(profile, link);
      const res = await work(r, '--', 'echo', 'started');
      const message = `${link} is a symbolic link, and work does not follow it, because it can lead anywhere. Remove it: rm "${link}"`;
      assert.deepEqual([res.code, res.out, res.err], [1, '', `hack-setup: ${message}\n`]);
      fs.rmSync(link);
    }
    assert.equal(fs.existsSync(profile), false);
  });

  test('work: in a terminal, script records the session with the options it has on a Mac and on Linux', async (t) => {
    const r = await healthy(t);
    remove(r, 'tools/respond');
    put(r, 'terminal.cjs', 'process.stdin.isTTY = true;\n');
    const log = `${fs.realpathSync(r.clone)}/.hack/session.log`;
    for (const [version, options] of [
      ['', ['-q', '-a', '-F', log, 'sh', '-c', 'exit 3']],
      ['script from util-linux 2.39.3', ['-q', '-e', '-a', '-f', '-c', "'sh' '-c' 'exit 3'", log]],
    ]) {
      const env = first(r, 'script', `[ "$1" = --version ] && echo '${version}' && exit\nprintf '%s\\n' "$@"\nexit 3`);
      const res = await r.shAsync('node', ['-r', './terminal.cjs', cli, 'work', '--', 'sh', '-c', 'exit 3'], { env });
      assert.deepEqual([res.code, res.out.trim().split('\n')], [3, options]);
    }
  });

  test('status, respond and work run in the clone that --dir names', async (t) => {
    const r = await healthy(t);
    const clone = fs.realpathSync(r.clone);
    for (const name of ['task', 'respond']) put(r, `tools/${name}`, `#!/bin/sh\necho "${name} $* in $(pwd -P)"\n`);
    for (const [args, out] of [
      [['status'], `task status in ${clone}\n`],
      [['respond', '--once'], `respond --once in ${clone}\n`],
      [['work', '--', 'pwd', '-P'], `${clone}\n`],
    ]) {
      const res = await r.shAsync('node', [cli, '--dir', 'clone', ...args], { cwd: r.dir });
      assert.deepEqual([res.code, res.out], [0, out], res.err);
    }
  });

  test('apply in a folder of the clone writes at the top; it ends with the next steps, but not with --only tasks', async (t) => {
    const project = `# Project: Ping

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
    const r = await makeRepo({ project, hackathon: '# Hackathon: Ping Day\n', files: { 'docs/PROJECT.md': project } });
    t.after(r.clean);
    const cwd = path.join(r.clone, 'docs');
    const apply = (...args) => r.shAsync('node', [cli, 'apply', '--repo', 'acme/pantry', '--yes', ...args], { cwd });
    const tasks = await apply('--only', 'tasks');
    assert.equal(tasks.code, 0, tasks.err);
    assert.doesNotMatch(tasks.out, /Next steps/);
    assert.match((await apply()).out, /\n\nNext steps:\n/);
    assert.match(read(r, '.hack/config'), /^BOARD_ISSUE=\d+$/m);
    assert.deepEqual(fs.readdirSync(cwd), ['PROJECT.md']);
  });
});
