// GitHub Actions for tests: reads the workflow files of a repository and runs them as GitHub does, with real git and the pretend gh.
// It knows what the generated workflows use. Anything else stops the test, except an unknown action in a workflow of the team.
// Runs go one after the other, but one of the team lets the others go first after each of its jobs. What else happens at the same
// time on GitHub is not shown here, and no job waits for a concurrency group.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const BOT = 'github-actions[bot]';
const KNOWN = {
  workflow: ['name', 'run-name', 'on', 'permissions', 'concurrency', 'jobs'],
  trigger: ['types', 'branches', 'branches-ignore', 'workflows', 'inputs'],
  job: ['needs', 'if', 'runs-on', 'permissions', 'timeout-minutes', 'concurrency', 'env', 'outputs', 'strategy', 'steps'],
  step: ['id', 'name', 'if', 'uses', 'with', 'run', 'env', 'continue-on-error', 'timeout-minutes'],
  'actions/checkout': ['ref', 'fetch-depth', 'persist-credentials'],
  'actions/upload-artifact': ['name', 'path', 'retention-days'],
  'actions/download-artifact': ['name', 'path'],
};

// Something that this file does not know, or that GitHub would not even start. It ends the test; other errors only fail a step.
class NotKnown extends Error {}

function onlyKnown(kind, object, place) {
  const strange = KNOWN[kind] ? Object.keys(object ?? {}).find((key) => !KNOWN[kind].includes(key)) : kind;
  if (strange) throw new NotKnown(`${place}: "${strange}" is not known here`);
}

// ---- workflow files ----

export const hasRuby = () => spawnSync('ruby', ['--version']).status === 0;

export function yamlLoad(text) {
  const r = spawnSync('ruby', ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(STDIN.read))'], { input: text, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`YAML: ${r.error ?? r.stderr}`);
  const { true: on, ...rest } = JSON.parse(r.stdout); // in YAML the word on means true, unless it is in quotes
  return { on, ...rest };
}

// The last pattern that fits decides, and one with "!" takes the name away. * stops at a slash, ** does not.
function wants(patterns, name) {
  const source = (pattern) => pattern.replace(/^!/, '').replace(/\*\*|\W/g, (sign) => ({ '**': '.*', '*': '[^/]*' })[sign] ?? `\\${sign}`);
  const last = patterns.findLast((pattern) => RegExp(`^${source(pattern)}$`).test(name));
  return Boolean(last) && !last.startsWith('!');
}

function listens(on, name, { action, branch, schedule, workflow_run: ended }) {
  const triggers = typeof on === 'object' && !Array.isArray(on) ? on : Object.fromEntries([on].flat().map((event) => [event, null]));
  if (!(name in triggers)) return false;
  if (name === 'schedule') return triggers.schedule.some(({ cron }) => cron === schedule);
  onlyKnown('trigger', triggers[name], name);
  const standard = name === 'pull_request' ? ['opened', 'synchronize', 'reopened'] : [action];
  const { types = standard, workflows = ['**'], branches = ['**'], 'branches-ignore': ignored = [] } = triggers[name] ?? {};
  const place = ended?.head_branch ?? branch;
  return types.includes(action) && wants(branches, place) && !wants(ignored, place) && (!ended || wants(workflows, ended.name));
}

// The jobs that a job waits for, also through other jobs.
function upstream(jobs, id) {
  return [jobs[id].needs ?? []].flat().flatMap((need) => {
    if (!jobs[need]) throw new NotKnown(`${id} needs the job ${need}, which does not exist`);
    return [...upstream(jobs, need), need];
  });
}

// ---- expressions ----

const FUNCTIONS = {
  fromJSON: (text) => JSON.parse(text),
  format: (text, ...values) => text.replace(/\{(\d+)\}/g, (_, i) => values[i]),
  // GitHub ignores upper and lower case when it compares texts.
  same: (a, b) => (typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a == b),
};
const OPERAND = String.raw`(!?[\w$][\w.$-]*(?:\([^()]*\))?)`;
const COMPARISON = new RegExp(`${OPERAND}\\s*([!=]=)\\s*${OPERAND}`, 'g');

// A missing value is an empty text on GitHub. A misspelled context or function is an error.
function translate(name, isCall, context, functions) {
  const [root, key] = name.split('.');
  if (isCall && functions[name]) return `functions.${name}(`;
  if (!isCall && ['true', 'false', 'null'].includes(name)) return name;
  const isFixed = root === 'github' || root === 'runner';
  if (isCall || !context[root] || (isFixed && !(key in context[root]))) throw new NotKnown(`${name} is not known here`);
  return `read('${name}')`;
}

// An expression is almost JavaScript. Its quoted texts become $0, $1 and so on first, so that nothing below changes them.
function evaluate(source, context, status) {
  const functions = { ...FUNCTIONS, ...status };
  const read = (name) => name.split('.').reduce((value, key) => value?.[key], context) ?? '';
  const texts = [];
  const plain = source
    .replace(/'((?:[^']|'')*)'/g, (_, text) => `$${texts.push(text.replaceAll("''", "'")) - 1}`)
    .replace(/\[(\d+)\]/g, '.$1')
    .replace(COMPARISON, (_, a, operator, b) => `${operator === '!=' ? '!' : ''}same(${a}, ${b})`);
  let code;
  try {
    if (/[^\w\s.$()!&|,-]/.test(plain)) throw new Error('it has a sign that is not known here');
    code = plain.replace(/([a-z_][\w.-]*)(\s*\()?/gi, (_, name, bracket) => translate(name, Boolean(bracket), context, functions));
    code = new Function('functions', 'read', ...texts.map((_, i) => `$${i}`), `return (${code});`);
  } catch (error) {
    throw new NotKnown(`the expression ${source.trim()}: ${error.message}`);
  }
  return code(functions, read, ...texts);
}

const expand = (text, context) => String(text ?? '').replace(/\$\{\{(.*?)\}\}/gs, (_, source) => evaluate(source, context));
const expandAll = (texts, context) => Object.fromEntries(Object.entries(texts ?? {}).map(([name, text]) => [name, expand(text, context)]));
const unwrap = (text) => String(text).replace(/^\s*\$\{\{(.*)\}\}\s*$/s, '$1');

// past: how the steps before, or the jobs that are needed, ended. Without a status function an `if` also asks for success().
function holds(condition = 'success()', context, past) {
  const status = { always: () => true, cancelled: () => false, success: () => past === 'success', failure: () => past === 'failure' };
  const asksForStatus = /\b(always|cancelled|success|failure)\s*\(/.test(condition);
  return Boolean(evaluate(unwrap(condition), context, status)) && (asksForStatus || past === 'success');
}

function combinations(strategy, context) {
  if (!strategy) return [{}];
  const [[name, list], ...more] = Object.entries(strategy.matrix);
  if (more.length) throw new NotKnown('a matrix with more than one list is not known here');
  return evaluate(unwrap(list), context).map((value) => ({ [name]: value }));
}

// ---- steps ----

function launch({ work, env }, program, args, more) {
  return new Promise((resolve) => {
    // A process group of its own, so that the end of a step that hangs is also the end of what it started.
    const child = spawn(program, args, { cwd: work, env: { ...env, ...more }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 180_000);
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { log += text; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ outcome: code === 0 ? 'success' : 'failure', log: signal ? `${log}\nended by ${signal}` : log });
    });
  });
}

// git runs this to read a private repository and for every push: login SERVICE REPOSITORY TOKENS. Like GitHub it refuses a token
// that is not in the list. It keeps the token in a file that has the name of the service.
const LOGIN = `#!/bin/bash
printf 'protocol=https\\nhost=github.com\\n\\n' | GIT_TERMINAL_PROMPT=0 git credential fill | sed -n 's/^password=//p' > "$HOME/$1"
if ! tr , '\\n' <<< "$3" | grep -qxFf "$HOME/$1"; then
  echo 'remote: Invalid username or token.' >&2
  exit 128
fi
exec git "$1" "$2"
`;

// GitHub fails a step that writes a line without "=" here, for example a text with a line break.
function readOutputs(file) {
  return Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
    if (!/^[\w-]+=/.test(line)) throw new Error(`Unable to process file command 'output' successfully. Invalid format '${line}'`);
    return [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)];
  }));
}

// Names with a dot in front are left out, and without files there is no artifact.
function upload(from, to) {
  const isVisible = (file) => !path.relative(from, file).split(path.sep).some((part) => part.startsWith('.'));
  if (!fs.existsSync(from) || !fs.readdirSync(from).some((name) => !name.startsWith('.'))) return;
  fs.cpSync(from, to, { recursive: true, filter: isVisible });
}

// ---- GitHub ----

const workflowOfBlob = new Map(); // the id of a file in git says what is in it, so each test can use what another one has read

class Actions {
  constructor(repo, { secrets = {}, bin } = {}) {
    const { repo: { full_name: name, default_branch: main }, user: { login: owner } } = repo.read();
    const folder = path.join(repo.dir, 'actions');
    fs.mkdirSync(folder, { recursive: true });
    Object.assign(this, { repo, secrets, name, main, owner, folder });
    Object.assign(this, { runs: [], waiting: [], lastId: 0, dispatchesTaken: 0, rerunsTaken: 0 });
    // As on the machines of GitHub, git does not know there who commits.
    const config = path.join(folder, 'gitconfig');
    fs.writeFileSync(config, '[user]\n\tuseConfigOnly = true\n[protocol "ext"]\n\tallow = always\n[fetch]\n\tunpackLimit = 1\n');
    fs.writeFileSync(path.join(folder, 'login'), LOGIN, { mode: 0o755 });
    // This and what newMachine adds is all that a step gets. Tokens and settings of the machine that runs the tests stay out.
    this.env = {
      PATH: [bin, repo.env.PATH].filter(Boolean).join(path.delimiter), GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1',
      STUB_GH_STATE: repo.env.STUB_GH_STATE, STUB_GH_LOGIN: BOT, HACK_RETRY_SECONDS: '0', NODE_COMPILE_CACHE: path.join(folder, 'cache'),
      LANG: 'C.UTF-8', CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: name, GITHUB_SERVER_URL: 'https://github.com',
    };
    if (secrets.BOT_PUSH_TOKEN) repo.change((state) => { (state.tokens ??= {})[secrets.BOT_PUSH_TOKEN] = owner; });
    // GitHub itself commits a merge. The clones of the jobs do not see this name.
    const settings = '[user]\n\tname = GitHub\n\temail = noreply@github.com\n[uploadpack]\n\tallowAnySHA1InWant = true\n';
    fs.appendFileSync(path.join(repo.bare, 'config'), settings);
    this.seen = this.look();
  }

  git(...args) {
    const { code, out, err } = this.repo.git('--git-dir', this.repo.bare, ...args);
    if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`);
    return out.trim();
  }

  // Branches and pull requests as GitHub has them now. A fork has no branch here, its commits are only in refs/pull/N/head.
  look() {
    const folder = path.join(this.repo.bare, 'refs/heads'); // a file for each branch, much faster to read than with git
    const names = fs.readdirSync(folder, { recursive: true }).filter((name) => fs.statSync(path.join(folder, name)).isFile());
    const branches = Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8').trim()]));
    const pulls = new Map();
    for (const pull of this.repo.read().pulls ?? []) {
      const isOwn = pull.head.repo?.full_name === this.name;
      const sha = (isOwn && pull.state === 'open' && branches[pull.head.ref]) || pull.head.sha;
      if (this.seen?.pulls.get(pull.number)?.head.sha !== sha) this.git('update-ref', `refs/pull/${pull.number}/head`, sha);
      pulls.set(pull.number, { ...pull, head: { ...pull.head, sha } });
    }
    return { branches, pulls };
  }

  // Finds pushes, merges and closed pull requests since the last look, and starts what GitHub starts for them.
  // pusher: whose token git had. A merge comes from gh, so its login is in the list of calls.
  notice(pusher) {
    const before = this.seen;
    this.seen = this.look();
    const wasOpen = [...this.seen.pulls.values()].filter((pull) => before.pulls.get(pull.number)?.state === 'open');
    const closed = wasOpen.find((pull) => pull.state !== 'open');
    const isClosing = ({ method, path: route }) => method !== 'GET' && RegExp(`/pulls/${closed.number}(/merge)?$`).test(route);
    const login = (closed && this.repo.read().calls?.findLast(isClosing)?.login) ?? pusher;
    for (const pull of wasOpen) {
      const old = before.pulls.get(pull.number).head.sha;
      if (pull.state !== 'open') this.start('pull_request', { action: 'closed', pull }, login);
      else if (old !== pull.head.sha) this.start('pull_request', { action: 'synchronize', before: old, pull }, login);
    }
    for (const [branch, sha] of Object.entries(this.seen.branches)) {
      const old = before.branches[branch] ?? '0'.repeat(40);
      if (old !== sha) this.start('push', { branch, sha, before: old }, login);
    }
  }

  // An event that a person or GitHub causes. Pushes and merges are found without it.
  event(name, { pr, actor, ...event } = {}) {
    this.notice();
    const pull = this.seen.pulls.get(pr);
    if (pr && !pull) throw new Error(`there is no pull request #${pr}`);
    this.start(name, { ...event, pull }, actor);
  }

  start(name, { pull, branch = this.main, sha = this.seen.branches[this.main], ...event }, login) {
    const actor = login ?? pull?.user.login ?? this.owner;
    // What a job does with its own token starts nothing, but a push to a pull request leaves runs that a person has to approve.
    if (actor === BOT && event.action !== 'synchronize') return;
    const commit = pull ? this.mergeCommit(pull) : sha;
    if (!commit) return;
    const ref_name = pull ? `${pull.number}/merge` : branch;
    const github = { event_name: name, event: { ...event, pull_request: pull }, actor, sha: commit, ref_name };
    for (const [file, workflow] of Object.entries(this.workflowsAt(commit))) {
      if (!listens(workflow.on, name, { ...event, branch: pull?.base.ref ?? branch })) continue;
      const run = this.newRun(file, workflow, github, {}, pull?.number);
      if (actor === BOT) this.end(run, 'action_required');
      else this.wait(run);
    }
  }

  // GitHub merges a pull request with its base in advance and takes the workflow files from there. With a conflict nothing runs.
  mergeCommit({ number, merged, base, head }) {
    const tip = this.seen.branches[base.ref];
    if (merged) return tip;
    const { code, out: tree } = this.repo.git('--git-dir', this.repo.bare, 'merge-tree', '--write-tree', tip, head.sha);
    if (code === 1) return null;
    const commit = this.git('commit-tree', tree.trim(), '-p', tip, '-p', head.sha, '-m', `Merge ${head.sha} into ${tip}`);
    this.git('update-ref', `refs/pull/${number}/merge`, commit);
    return commit;
  }

  workflowsAt(commit) {
    const list = this.git('ls-tree', '-r', commit, '--', '.github/workflows');
    return Object.fromEntries([...list.matchAll(/blob (\w+)\t\.github\/workflows\/([\w.-]+\.ya?ml)$/gm)].map(([, id, file]) => {
      if (!workflowOfBlob.has(id)) workflowOfBlob.set(id, yamlLoad(this.git('cat-file', 'blob', id)));
      return [file, { name: `.github/workflows/${file}`, ...workflowOfBlob.get(id) }];
    }));
  }

  newRun(file, workflow, github, inputs, pr = null) {
    onlyKnown('workflow', workflow, file);
    const id = ++this.lastId;
    const context = { github: { repository: this.name, server_url: 'https://github.com', run_id: id, ...github }, inputs };
    const title = expand(workflow['run-name'], context);
    const group = workflow.concurrency && expand(workflow.concurrency.group, context);
    return { id, attempt: 1, workflow: file, event: github.event_name, pr, title, group, definition: workflow, context, jobs: {} };
  }

  // Of the runs of one group only the newest waits, whatever cancel-in-progress says.
  wait(run) {
    const older = this.waiting.findIndex(({ group }) => group && group === run.group);
    if (older >= 0) this.end(this.waiting.splice(older, 1)[0], 'cancelled');
    this.waiting.push(run);
    this.show(run);
  }

  // The end of a run is an event too, for every attempt: what counts is who caused the run, not who asked for it once more. The
  // event does not say which pull request of a fork the run was for. Here the end of a run that a job has dispatched starts
  // nothing. That is not checked at GitHub, and no workflow here depends on it.
  end(run, conclusion) {
    this.runs.push({ ...run, conclusion });
    this.show(run, conclusion);
    const { event: { pull_request: pull }, ref_name, actor } = run.context.github;
    const pull_requests = pull?.head.repo?.full_name === this.name ? [{ number: pull.number }] : [];
    const ended = { name: run.definition.name, event: run.event, conclusion, head_branch: pull?.head.ref ?? ref_name, pull_requests };
    this.start('workflow_run', { action: 'completed', workflow_run: ended }, actor);
  }

  // What GitHub shows of a run on its commit: a check suite, without a conclusion until the last job has ended, and a check for
  // each job that has ended. The log is what `gh run view --log-failed` prints.
  show({ id, event, title, workflow: file, definition: { name: workflow }, context: { github }, jobs }, conclusion = null) {
    const sha = github.event.pull_request?.head.sha ?? github.sha;
    const run = { id, event, display_title: title, path: `.github/workflows/${file}`, head_sha: sha, actor: { login: github.actor },
      status: conclusion ? 'completed' : 'queued', conclusion };
    const suite = { run_id: id, event, workflow, file, conclusion };
    const checks = Object.entries(jobs).map(([name, { result }]) => ({ run_id: id, workflow, name, conclusion: result }));
    const lines = Object.entries(jobs).flatMap(([job, { steps }]) => steps.filter((step) => step.outcome === 'failure')
      .flatMap(({ name, log }) => log.trimEnd().split('\n').map((line) => `${job}\t${name}\t${line}\n`)));
    this.repo.change((state) => {
      const others = (list = []) => list.filter((one) => (one.run_id ?? one.id) !== id);
      state.runs = [...others(state.runs), run];
      state.suites = { ...state.suites, [sha]: [...others(state.suites?.[sha]), suite] };
      state.checks = { ...state.checks, [sha]: [...others(state.checks?.[sha]), ...checks] };
      state.logs = { ...state.logs, [id]: lines.join('') };
    });
  }

  takeDispatches() {
    const dispatches = this.repo.read().dispatches ?? [];
    const commit = this.seen.branches[this.main];
    for (const { workflow: file, inputs: given, login } of dispatches.slice(this.dispatchesTaken)) {
      const workflow = this.workflowsAt(commit)[file];
      const inputs = {};
      for (const [name, { required, default: standard = '' }] of Object.entries(workflow.on.workflow_dispatch?.inputs ?? {})) {
        if (required && !given[name]) throw new Error(`${file} was started without its input ${name}, which GitHub refuses`);
        inputs[name] = given[name] ?? standard;
      }
      const github = { event_name: 'workflow_dispatch', event: { inputs }, actor: login, sha: commit, ref_name: this.main };
      this.wait(this.newRun(file, workflow, github, inputs, Number(inputs.pr) || null));
    }
    this.dispatchesTaken = dispatches.length;
  }

  // The same run once more: what has passed keeps its result, the failed jobs and those that need them start again.
  takeReruns() {
    const { reruns = [] } = this.repo.read();
    for (const { id } of reruns.slice(this.rerunsTaken)) {
      const run = this.runs.findLast((one) => one.id === Number(id));
      const isDone = ([job]) => [...upstream(run.definition.jobs, job), job].every((one) => run.jobs[one].result !== 'failure');
      this.wait({ ...run, attempt: run.attempt + 1, jobs: Object.fromEntries(Object.entries(run.jobs).filter(isDone)) });
    }
    this.rerunsTaken = reruns.length;
  }

  // Runs what waits, and what these runs start, until nothing is left. until: stops before the next run as soon as it says true.
  async drain({ max = 60, until = () => false } = {}) {
    for (let count = 0; !until(); count += 1) {
      this.notice();
      this.takeReruns();
      this.takeDispatches();
      if (!this.waiting.length) return;
      if (count === max) throw new Error(`more than ${max} runs: ${this.runs.map((run) => `${run.workflow} #${run.pr}`).join(', ')}`);
      await this.execute(this.waiting.shift());
    }
  }

  async execute(run) {
    const { workflow: file, definition, context } = run;
    const order = [...new Set(Object.keys(definition.jobs).flatMap((job) => [...upstream(definition.jobs, job), job]))];
    const next = order.filter((id) => !run.jobs[id]);
    for (const id of file.startsWith('hack-') ? next : next.slice(0, 1)) {
      onlyKnown('job', definition.jobs[id], `${file}/${id}`);
      run.jobs[id] = await this.runJob(run, definition, id, context);
    }
    if (order.every((id) => run.jobs[id])) {
      const hasEnded = (result) => Object.values(run.jobs).some((job) => job.result === result);
      this.end(run, ['failure', 'success'].find(hasEnded) ?? 'skipped');
    } else {
      this.waiting.push(run);
      this.show(run);
    }
  }

  async runJob(run, workflow, id, { github, inputs }) {
    const job = workflow.jobs[id];
    const before = upstream(workflow.jobs, id).map((need) => run.jobs[need].result);
    const past = ['failure', 'skipped'].find((result) => before.includes(result)) ?? 'success';
    const needs = Object.fromEntries([job.needs ?? []].flat().map((need) => [need, run.jobs[need]]));
    const record = { result: 'skipped', steps: [], outputs: {} };
    if (!holds(job.if, { github, inputs, needs }, past)) return record;
    const list = combinations(job.strategy, { github, inputs, needs });
    record.result = list.length ? 'success' : 'failure'; // a matrix without values is an error
    for (const matrix of list) {
      const machine = this.newMachine(run, job.permissions ?? workflow.permissions ?? { contents: 'read' }, github);
      const context = { github: { ...github, token: machine.token }, inputs, needs, matrix, secrets: machine.secrets };
      Object.assign(machine.env, expandAll(job.env, context));
      await this.runSteps(job, machine, { ...context, steps: {}, runner: { temp: machine.temp } }, record);
      fs.rmSync(machine.home, { recursive: true, force: true });
    }
    return record;
  }

  // Every job has an empty machine and a token of its own. For a fork and for Dependabot it can only read, and secrets are empty.
  newMachine(run, permissions, { event: { pull_request: pull }, actor, sha }) {
    const isOutside = actor === 'dependabot[bot]' || Boolean(pull && pull.head.repo?.full_name !== this.name);
    const granted = { metadata: 'read', ...permissions };
    for (const name of Object.keys(granted)) if (isOutside && granted[name] === 'write') granted[name] = 'read';
    const home = fs.mkdtempSync(path.join(this.folder, 'job-'));
    const [work, temp] = ['work', 'temp'].map((name) => fs.mkdirSync(path.join(home, name), { recursive: true }));
    const env = {
      ...this.env, HOME: home, TMPDIR: temp, RUNNER_TEMP: temp, GITHUB_SHA: sha,
      GITHUB_RUN_ID: String(run.id), GITHUB_RUN_ATTEMPT: String(run.attempt), STUB_GH_PERMISSIONS: JSON.stringify(granted),
    };
    return { run, home, work, temp, env, granted, token: `ghs_${path.basename(home)}`, secrets: isOutside ? {} : this.secrets };
  }

  async runSteps(job, machine, context, record) {
    let past = 'success';
    for (const step of job.steps) {
      const title = step.name ?? step.uses ?? step.run.split('\n')[0];
      onlyKnown('step', step, title);
      // GitHub does not start a workflow that reads secrets in an `if`.
      const isWanted = holds(step.if, { ...context, secrets: undefined }, past);
      const { outcome, log, outputs = {} } = isWanted ? await this.runStep(step, machine, context) : { outcome: 'skipped', log: '' };
      if (isWanted && step.run) this.notice(this.pusher(machine));
      record.steps.push({ name: expand(title, context), outcome, log });
      if (step.id) context.steps[step.id] = { outcome, outputs };
      if (outcome === 'failure' && !step['continue-on-error']) past = 'failure';
    }
    record.outputs = expandAll(job.outputs, context);
    if (past === 'failure') record.result = 'failure';
  }

  // Whose token git had for the last push of this job. That decides what the push starts.
  pusher({ home, token }) {
    const file = path.join(home, 'receive-pack');
    const used = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : token;
    return used === token ? BOT : this.repo.read().tokens[used];
  }

  async runStep({ uses, with: options, run, env }, machine, context) {
    const output = path.join(machine.home, 'output');
    try {
      if (uses) return await this.use(uses, options, machine, context);
      fs.writeFileSync(output, '');
      const result = await launch(machine, 'bash', ['-ec', expand(run, context)], { GITHUB_OUTPUT: output, ...expandAll(env, context) });
      return { ...result, outputs: readOutputs(output) };
    } catch (error) {
      if (error instanceof NotKnown) throw error;
      return { outcome: 'failure', log: error.message };
    }
  }

  async use(uses, options, machine, context) {
    const [action] = uses.split('@');
    if (!KNOWN[action] && !machine.run.workflow.startsWith('hack-')) return { outcome: 'success', log: `${uses} was left out` };
    onlyKnown(action, options, uses);
    const inputs = expandAll(options, context);
    if (action === 'actions/checkout') return this.checkout(inputs, machine, context.github.sha);
    const artifact = path.join(this.folder, `artifacts-${machine.run.id}`, inputs.name ?? '');
    if (action === 'actions/upload-artifact') upload(inputs.path, artifact);
    if (action === 'actions/download-artifact') fs.cpSync(artifact, inputs.path, { recursive: true }); // fails when there is none
    return { outcome: 'success', log: '' };
  }

  async checkout({ ref = '', 'fetch-depth': depth = '1' }, machine, sha) {
    const { bare } = this.repo;
    const { contents } = machine.granted;
    if (!contents) throw new Error('Repository not found: the job has no permission to read contents');
    const isBranch = ref !== '' && !/^[0-9a-f]{40}$/.test(ref);
    const wanted = isBranch ? `+refs/heads/${ref}:refs/remotes/origin/${ref}` : ref || sha;
    const from = depth === '0' ? [bare, '+refs/heads/*:refs/remotes/origin/*'] : [`--depth=${depth}`, bare];
    const target = isBranch ? ['-B', ref, `origin/${ref}`] : ['--detach', wanted];
    // No login stays, as all generated workflows want it. git can still read a public repository. For everything else it has to bring
    // a token: that of the job, or that of a person.
    const { repo: { private: isPrivate }, tokens = {} } = this.repo.read();
    const login = (...own) => `ext::${this.folder}/login %s ${bare} ${[...own, ...Object.keys(tokens)]}`;
    const url = isPrivate === false ? bare : login(machine.token);
    const pushurl = contents === 'write' ? login(machine.token) : login();
    const config = `[remote "origin"]\n\turl = ${url}\n\tpushurl = ${pushurl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
    // This is all that git needs of a new repository, without the time of `git init`.
    for (const name of ['objects', 'refs']) fs.mkdirSync(path.join(machine.work, '.git', name), { recursive: true });
    fs.writeFileSync(path.join(machine.work, '.git/HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(machine.work, '.git/config'), config);
    const fetched = await launch(machine, 'git', ['fetch', '-q', ...from, wanted]);
    return fetched.outcome === 'failure' ? fetched : launch(machine, 'git', ['checkout', '-q', ...target]);
  }
}

export const actions = (repo, options) => new Actions(repo, options);
