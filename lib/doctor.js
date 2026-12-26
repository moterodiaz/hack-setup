// `doctor`: checks this machine, this clone and the repository on GitHub, and says what to do. It changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { api, gh } from './gh.js';
import { originRepo } from './apply.js';
import { git } from './push.js';
import { AGENTS_INCLUDED } from './generate.js';

const runApply = (repo) => `run npx team-repo-setup apply --repo ${repo}`;

export function doctor(dir) {
  const count = { ok: 0, warn: 0, FAIL: 0 };
  const say = (level, message) => {
    count[level]++;
    console.log(`${level.padEnd(4)}  ${message}`);
  };
  checkProgram(say, 'bash', 'bash is installed', 'FAIL');
  checkProgram(say, 'git', 'git is installed', 'FAIL');
  checkProgram(say, 'gh', 'gh is installed', 'FAIL', ': https://cli.github.com');
  checkProgram(say, 'script', 'script is available for work session logs', 'warn', ': `work` runs without a session log');
  const repo = originRepo(dir);
  if (repo) {
    say('ok', `repository ${repo}`);
    const config = readConfig(dir);
    const workflows = ['hack-ci.yml', 'hack-pipeline.yml', 'hack-sweeper.yml'];
    if (table(dir, 'integrations.tsv').length) workflows.push('hack-verify.yml');
    if (config?.REVIEWER === 'claude') workflows.push('hack-review.yml');
    if (config) checkFiles(say, dir, repo, config, workflows);
    if (has('gh')) checkGitHub(say, dir, repo, config, workflows);
  } else if (has('git')) {
    say('FAIL', 'this directory is not a GitHub clone');
  }
  const passed = count.warn ? `No problems, but ${count.warn} thing(s) to look at.` : 'All required checks passed.';
  console.log(count.FAIL ? `\n${count.FAIL} problem(s) to fix.` : `\n${passed}`);
  return count.FAIL ? 1 : 0;
}

export function has(program) {
  return spawnSync('sh', ['-c', 'command -v "$1"', 'sh', program]).status === 0;
}

function checkProgram(say, program, found, level, hint = '') {
  if (has(program)) say('ok', found);
  else say(level, `${program} is not installed${hint}`);
}

function read(...parts) {
  const file = path.join(...parts);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

// The rows of a table in .hack/, each as a list of its cells.
function table(dir, name) {
  const rows = read(dir, '.hack', name).split(/\r?\n/).filter((line) => /^[^#\s]/.test(line));
  return rows.map((row) => row.split('\t'));
}

// The settings of the team, over them your own from the git folder, over them HACK_<KEY> from the environment.
// null in a clone without the setup.
function readConfig(dir) {
  if (!read(dir, '.hack/config')) return null;
  const gitDir = path.resolve(dir, git(dir, ['rev-parse', '--git-common-dir']).stdout.trim());
  const text = `${read(dir, '.hack/config')}\n${read(gitDir, 'hack-setup/config')}`;
  const rows = [...text.matchAll(/^([^#=\n][^=\n]*)=(.*)$/gm)];
  return Object.fromEntries(rows.map(([, key, value]) => [key, process.env[`HACK_${key}`] || value]));
}

// The manifest names every file that hack-setup wrote. When a needed one is not in there, somebody else's stands in its place.
function checkFiles(say, dir, repo, config, workflows) {
  say('ok', 'repository configuration is present');
  const ours = table(dir, 'manifest').map(([line]) => line.replace(/^[0-9a-f]{12} {2}/, ''));
  const tools = ['tools/board', 'tools/task', 'tools/respond', 'tools/wt', 'tools/test'];
  const needed = [...tools, 'tools/lib/hack-common.sh', ...workflows.map((name) => `.github/workflows/${name}`)];
  for (const file of new Set(['.hack/manifest', ...needed, ...ours])) {
    const full = path.join(dir, file);
    if (!fs.existsSync(full)) {
      say('FAIL', whyMissing(dir, repo, file));
    } else if (ours.length && needed.includes(file) && !ours.includes(file)) {
      say('FAIL', `${file} is not from hack-setup, which needs its own there: move yours away, then ${runApply(repo)}`);
    } else if (tools.includes(file) && !(fs.statSync(full).mode & 0o111)) {
      say('FAIL', `${file} is not executable; ${runApply(repo)}`);
    }
  }
  if (!AGENTS_INCLUDED.test(read(dir, 'CLAUDE.md'))) say('FAIL', `CLAUDE.md must include @AGENTS.md; ${runApply(repo)}`);
  const agent = (config.AGENT_CMD || '').trim().split(/\s+/)[0];
  if (agent) checkProgram(say, agent, `agent command ${agent} is on PATH`, 'warn', ' (Agent command in PROJECT.md or HACKATHON.md)');
}

// What GitHub answers, or why it does not. hidden: it is not there, or we have no right to see it.
function ask(route) {
  try {
    return { answer: api(route) };
  } catch (e) {
    return { trouble: e.message, status: e.status, hidden: [403, 404].includes(e.status) };
  }
}

const askFile = (repo, branch, file) => ask(`repos/${repo}/contents/${file}?ref=${encodeURIComponent(branch)}`);

// '' when no setup pull request is open.
function mergeSetup(repo) {
  const pull = ask(`repos/${repo}/pulls?state=open&head=${repo.split('/')[0]}:hack-setup`).answer?.[0];
  return pull ? `merge the setup pull request #${pull.number}` : '';
}

// Why a file of the setup is not in this clone, and the command that brings it.
export function whyMissing(dir, repo, file) {
  const isInHead = git(dir, ['cat-file', '-e', `HEAD:${file}`]).status === 0;
  if (isInHead) return `${file} was deleted here; run git checkout HEAD -- ${file}`;
  const settings = ask(`repos/${repo}`);
  const branch = settings.answer?.default_branch;
  const { answer, hidden, trouble } = branch ? askFile(repo, branch, file) : settings;
  if (!branch || !(answer || hidden)) return `${file} is missing, and GitHub does not say why: ${trouble}`;
  if (fs.existsSync(path.join(dir, '.hack/config'))) {
    return `${file} is missing; ${answer ? `run git pull --no-rebase origin ${branch}` : runApply(repo)}`;
  }
  if (answer) return `this clone is older than the setup; run: git switch ${branch} && git pull`;
  return `no setup here yet; ${mergeSetup(repo) || runApply(repo)}`;
}

function checkGitHub(say, dir, repo, config, workflows) {
  const user = ask('user');
  const auth = gh(['auth', 'status']);
  // The exit code does not count: without a network it is 1 as well.
  const isSignedOut = user.status === 401 || /not logged in/i.test(auth.stdout + auth.stderr);
  if (isSignedOut) return say('FAIL', 'gh is not authenticated; run gh auth login');
  if (user.trouble) return say('FAIL', `GitHub cannot be reached: ${user.trouble}`);
  say('ok', `gh is authenticated as @${user.answer.login}`);
  const scopes = /Token scopes?:(.*)/i.exec(auth.stdout + auth.stderr)?.[1];
  if (scopes && !scopes.includes('workflow')) say('warn', 'gh token lacks workflow scope; run gh auth refresh -h github.com -s workflow');

  if (!config) return say('FAIL', whyMissing(dir, repo, '.hack/config'));
  const settings = ask(`repos/${repo}`);
  if (settings.trouble) return say('FAIL', `could not read repository settings: ${settings.trouble}`);
  if (settings.answer.permissions?.push === false) {
    say('FAIL', `@${user.answer.login} cannot push to ${repo} yet: accept the invitation at https://github.com/${repo}/invitations, `
      + 'or ask an owner to invite you');
  }
  checkBranch(say, repo, settings.answer.default_branch, config.REQUIRED_CHECK || 'ci', workflows);
  checkTeam(say, dir, repo, user.answer.login);
  checkBoard(say, repo, config.BOARD_ISSUE || 1);

  const actions = ask(`repos/${repo}/actions/permissions`);
  if (actions.trouble) say('warn', `could not read GitHub Actions settings: ${actions.trouble}`);
  else if (actions.answer.enabled && actions.answer.allowed_actions !== 'local_only') say('ok', 'GitHub Actions are enabled');
  else say('FAIL', 'GitHub Actions are disabled or limited to local actions; enable them in repository settings');

  const secrets = ask(`repos/${repo}/actions/secrets?per_page=100`);
  if (secrets.hidden) say('warn', 'cannot list repository secrets; only people with secret listing access can check them');
  else if (secrets.trouble) say('warn', `could not list repository secrets: ${secrets.trouble}`);
  else checkSecrets(say, secrets.answer.secrets.map((secret) => secret.name), config, table(dir, 'integrations.tsv'));
}

function checkTeam(say, dir, repo, login) {
  const team = table(dir, 'team.tsv').map(([member]) => member.toLowerCase());
  if (!team.length || team.includes(login.toLowerCase())) return;
  say('warn', `@${login} is not in the team table of PROJECT.md: tools/task next has no area for you, and unless you are a collaborator, `
    + `nobody sees your posts on the board and no bot merges your pull requests; add a row, then ${runApply(repo)} --push`);
}

function checkBoard(say, repo, number) {
  const { answer, trouble } = ask(`repos/${repo}/issues/${number}`);
  if (trouble) say('FAIL', `cannot read the board issue #${number}, so no work is handed out: ${trouble}`);
  else if (answer.labels.some((label) => label.name.toLowerCase() === 'pause')) {
    say('warn', `the label pause is on the board issue #${number}: no work is handed out, nothing is reviewed, fixed or merged`);
  }
}

function checkBranch(say, repo, branch, check, workflows) {
  say('ok', `default branch is ${branch}`);
  for (const file of workflows) {
    const { hidden, trouble } = askFile(repo, branch, `.github/workflows/${file}`);
    if (hidden) say('FAIL', `${file} is not on ${branch} yet: ${mergeSetup(repo) || `${runApply(repo)} --push`}`);
    else if (trouble) say('FAIL', `could not read ${file} on ${branch}: ${trouble}`);
  }
  const { answer, hidden, trouble } = ask(`repos/${repo}/branches/${branch}`);
  if (trouble && !hidden) {
    say('warn', `could not read branch protection on ${branch}: ${trouble}`);
  } else if (!answer?.protected) {
    say('warn', `branch protection is not enabled on ${branch}; ${runApply(repo)}`);
  } else {
    say('ok', `branch protection is enabled on ${branch}`);
    const details = ask(`repos/${repo}/branches/${branch}/protection`).answer; // only admins may read them
    const isRequired = details?.required_status_checks?.checks?.some((c) => c.context === check);
    if (details && !isRequired) say('warn', `${branch} is protected, but the check ${check} is not required; ${runApply(repo)}`);
  }
}

function checkSecrets(say, names, { REVIEWER, FIXER, FIX_SECRET }, integrations) {
  if ([REVIEWER, FIXER].includes('claude')) {
    const found = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'].filter((name) => names.includes(name));
    if (found.length) say('ok', `Claude credential: ${found.join(' (used first), ')}`);
    else say('FAIL', 'Claude credential is missing; run: gh secret set CLAUDE_CODE_OAUTH_TOKEN (value from claude setup-token)');
  }
  if (FIXER === 'command' && FIX_SECRET && !names.includes(FIX_SECRET)) {
    say('FAIL', `fix secret ${FIX_SECRET} is missing; run gh secret set ${FIX_SECRET}`);
  }
  const missing = new Map(); // Two integrations can need the same secret.
  for (const [, , owner, , , , places = ''] of integrations) {
    for (const [, name] of places.matchAll(/(\S+):github(?!\S)/g)) if (!names.includes(name)) missing.set(name, owner);
  }
  for (const [name, owner] of missing) say('warn', `secret ${name} is missing: @${owner} runs tools/task secret ${name}`);
}
