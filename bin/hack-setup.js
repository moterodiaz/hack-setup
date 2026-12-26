#!/usr/bin/env node
// hack-setup: turns the idea in PROJECT.md into a GitHub repository where a small team and their agents can start at once.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPlan } from '../lib/model.js';
import { renderPlan } from '../lib/render.js';
import { generateFiles } from '../lib/generate.js';
import { apply, nextSteps, originRepo } from '../lib/apply.js';
import { doctor, has, whyMissing } from '../lib/doctor.js';
import { git } from '../lib/push.js';

const PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'package.json'), 'utf8')).version;

const HELP = `hack-setup ${VERSION}
Turns an idea into a GitHub repository where a small team and their coding agents can start at once.

Usage: npx team-repo-setup <command> [options]

Commands
  init                 write starter PROJECT.md and HACKATHON.md (only for an event) into the current directory
  plan                 preview labels, milestones, issues, and files (changes nothing)
  apply --repo O/N [--push] create or reuse everything on GitHub and write files (asks to confirm); HACKATHON.md is optional
  doctor               check this machine and repository
  status               backlog progress (runs tools/task status)
  work -- <cmd...>     run your agent with a session log the responder can read
  respond [--once]     answer board mentions from your worker's context (runs tools/respond)
  skill                print the packaged SKILL.md exactly, with no extra text
  skill install        install for Claude and Factory, plus each --dir PATH

Options
  --project FILE       default PROJECT.md          --hackathon FILE   default HACKATHON.md
  --dir PATH           target clone (default .)    --yes              skip the confirmation
                       skill install: repeat for extra skill directories
  --json               plan as JSON                --out FILE         also write the plan to FILE
  --only tasks         apply: only create missing labels, milestones, tasks, and prerequisites, and update what waits for them
  --no-protect         apply: skip repository settings and branch protection
  --push               apply: commit the setup and push it (open or reuse a setup pull request)
  --force              also overwrite files that you edited or that are not from hack-setup (init: your input files)
  --log FILE           work: session log path (default .hack/session.log)
  --interval MIN       respond: minutes between two looks at the board, 1 to 30 (default from .hack/config)

Needs bash, git, gh (authenticated), and any agent CLI.`;

const FLAGS = ['yes', 'json', 'force', 'no-protect', 'push', 'once', 'help', 'version', 'dry-run'];
const VALUES = ['project', 'hackathon', 'dir', 'repo', 'only', 'out', 'log', 'interval'];

function die(message) {
  console.error(`hack-setup: ${message}`);
  process.exit(1);
}

// Options by their name, all other words in _, every --dir in dirs, and everything after -- in rest.
function parseArgs(args) {
  const o = { _: [], dirs: [], rest: [] };
  while (args.length) {
    const word = args.shift();
    if (word === '--') {
      o.rest = args;
      break;
    }
    const [, name, given] = /^--([^=]*)(?:=(.*))?$/s.exec(word === '-h' ? '--help' : word) || [];
    if (name === undefined) {
      o._.push(word);
    } else if (FLAGS.includes(name)) {
      if (given !== undefined) die(`--${name} takes no value`);
      o[name] = true;
    } else if (VALUES.includes(name)) {
      const isMissing = given === undefined ? !args[0] || args[0].startsWith('--') : name === 'dir' && !given;
      if (isMissing) die(name === 'dir' ? '--dir requires a directory value' : `--${name} requires a value`);
      o[name] = given ?? args.shift();
      if (name === 'dir') o.dirs.push(o.dir);
    } else {
      die(`unknown option --${name}; see --help`);
    }
  }
  return o;
}

function skill(o) {
  const source = path.join(PACKAGE, 'SKILL.md');
  if (o._.length === 1) {
    process.stdout.write(fs.readFileSync(source));
    return;
  }
  if (o._.length !== 2 || o._[1] !== 'install') die('usage: npx team-repo-setup skill [install [--dir PATH...]]');
  const folders = ['.claude/skills', '.factory/skills'].map((folder) => path.join(os.homedir(), folder));
  for (const folder of new Set([...folders, ...o.dirs].map((dir) => path.resolve(dir)))) {
    const target = path.join(folder, 'hack-setup/SKILL.md');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    console.log(`wrote ${target}`);
  }
}

function init(o) {
  for (const name of ['PROJECT.md', 'HACKATHON.md']) {
    const target = path.resolve(o.dir || '.', name);
    if (fs.existsSync(target) && !o.force) {
      console.log(`exists, kept: ${name}`);
      continue;
    }
    fs.copyFileSync(path.join(PACKAGE, 'templates/inputs', name), target);
    console.log(`wrote ${name}`);
  }
  console.log('Fill the files in (names only, never secret values; no event? Delete HACKATHON.md), then run: npx team-repo-setup plan');
}

// The top of the clone that the folder is in; outside of git, the folder itself.
const topOf = (dir) => path.resolve(dir, (git(dir, ['rev-parse', '--show-cdup']).stdout || '').trim());

function loadPlan(o) {
  const here = path.resolve(o.dir || '.');
  const dir = topOf(here);
  const find = (option, name) => {
    const file = [here, dir].map((folder) => path.resolve(folder, o[option] || name)).find((place) => fs.existsSync(place));
    if (o[option] && !file) die(`--${option} ${o[option]}: there is no such file`);
    return file;
  };
  const project = find('project', 'PROJECT.md');
  const hackathon = find('hackathon', 'HACKATHON.md');
  if (!project) die(`${path.relative(process.cwd(), path.join(here, 'PROJECT.md'))} not found (run npx team-repo-setup init)`);
  const inputs = [project, hackathon].filter(Boolean);
  try {
    const [projectText, hackathonText = null] = inputs.map((file) => fs.readFileSync(file, 'utf8'));
    const plan = buildPlan(projectText, hackathonText, {
      exists: (name) => fs.existsSync(path.join(dir, name)),
      names: { project: path.basename(project), hackathon: hackathon && path.basename(hackathon) },
    });
    return { plan, dir, inputs };
  } catch (e) {
    return die(`could not read input file: ${e.message}`);
  }
}

function preview(o) {
  const { plan } = loadPlan(o);
  const files = [...generateFiles(plan, { boardIssue: '<board>' }).keys()];
  const text = o.json ? JSON.stringify({ ...plan, files }, null, 2) : renderPlan(plan, { files });
  console.log(text);
  if (o.out) fs.writeFileSync(o.out, `${text}\n`);
  process.exitCode = plan.errors.length ? 2 : 0;
}

async function applyPlan(o) {
  if (![undefined, 'tasks'].includes(o.only)) die('--only takes only the word tasks');
  const { plan, dir, inputs } = loadPlan(o);
  const { repo, yes, push, force, only } = o;
  const facts = await apply(plan, { repo, dir, inputs, yes, push, force, only, protect: !o['no-protect'] });
  const { created, reused, updated, warnings } = facts.summary;
  console.log(`\nCreated ${created}, reused ${reused}, updated ${updated}.`);
  for (const f of facts.files) if (f.action !== 'unchanged') console.log(`  ${f.action.padEnd(9)} ${f.path}`);
  for (const warning of warnings) console.log(`warning: ${warning}`);
  if (facts.full) console.log(`\n${nextSteps(facts)}`);
}

function repoRoot() {
  const r = git('.', ['rev-parse', '--show-toplevel']);
  if (r.status !== 0) die('not inside a git repository');
  return r.stdout.trim();
}

// A worktree can hold the branch of somebody else. The responder starts by itself and with your login, so it comes from here.
function mainCheckout() {
  const r = git('.', ['worktree', 'list', '--porcelain']);
  if (r.status !== 0) die('not inside a git repository');
  return /^worktree (.*)/.exec(r.stdout)[1];
}

function runRepoTool(root, name, args) {
  const tool = path.join(root, 'tools', name);
  const repo = originRepo(root);
  if (!fs.existsSync(tool)) die(repo ? whyMissing(root, repo, `tools/${name}`) : `${root} is not a GitHub clone`);
  process.exitCode = spawnSync(tool, args, { stdio: 'inherit' }).status ?? 1;
}

function respond(o) {
  const args = ['once', 'dry-run'].filter((name) => o[name]).map((name) => `--${name}`);
  runRepoTool(mainCheckout(), 'respond', o.interval ? [...args, '--interval', o.interval] : args);
}

// Runs the agent, and beside it the responder, which answers board mentions. The responder knows the default session log
// by itself and is told only about another one.
function work(o) {
  const command = [...o._.slice(1), ...o.rest];
  if (!command.length) die('usage: npx team-repo-setup work [--log FILE] -- <agent command...>');
  const root = repoRoot();
  if (!has(command[0])) die(`could not start ${command[0]}: is it installed?`);
  refuseLinks(root);
  fs.mkdirSync(path.join(root, '.hack'), { recursive: true });
  writeStatusFile(root);
  const log = path.resolve(o.log || path.join(root, '.hack/session.log'));
  const responder = startResponder(root, o.log ? { HACK_SESSION_LOG: log } : {});
  try {
    process.exitCode = runAgent(command, log).status ?? 1;
  } finally {
    try {
      if (responder?.pid) process.kill(-responder.pid, 'SIGTERM');
    } catch { /* it has ended already */ }
  }
}

// A branch can bring a link in place of a file that `work` reads or writes. All that the agent prints would then go to
// ~/.zshrc, for example.
function refuseLinks(root) {
  for (const name of ['.hack', '.hack/session.log', '.hack/status.md', '.hack/status.template.md']) {
    const file = path.join(root, name);
    const isLink = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink();
    if (isLink) die(`${file} is a symbolic link, and work does not follow it, because it can lead anywhere. Remove it: rm "${file}"`);
  }
}

function writeStatusFile(root) {
  const status = path.join(root, '.hack/status.md');
  const template = path.join(root, '.hack/status.template.md');
  if (fs.existsSync(status) || !fs.existsSync(template)) return;
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const issue = /^(\d+)-/.exec(branch)?.[1];
  fs.writeFileSync(status, fs.readFileSync(template, 'utf8')
    .replace('{{TASK}}', issue ? `#${issue}` : '(none yet)')
    .replace('{{BRANCH}}', branch)
    .replace('{{UPDATED}}', new Date().toISOString()));
}

function startResponder(root, extraEnv) {
  const tool = path.join(mainCheckout(), 'tools/respond');
  if (!fs.existsSync(tool)) {
    console.error('hack-setup: tools/respond is missing; continuing without the responder');
    return null;
  }
  const failed = (e) => console.error(`hack-setup: responder could not start: ${e.message}; continuing without it`);
  try {
    const stateDir = path.resolve(root, git(root, ['rev-parse', '--git-common-dir']).stdout.trim(), 'hack-setup');
    fs.mkdirSync(stateDir, { recursive: true });
    const output = fs.openSync(path.join(stateDir, 'respond.log'), 'a');
    const env = { ...process.env, HACK_PARENT_PID: String(process.pid), ...extraEnv };
    const responder = spawn(tool, [], { cwd: root, env, detached: true, stdio: ['ignore', output, output] });
    responder.on('error', failed); // arrives when the agent has ended, because this process waits for the agent
    responder.unref();
    fs.closeSync(output);
    return responder;
  } catch (e) {
    failed(e);
    return null;
  }
}

// `script` writes a copy of the terminal into the log. It exists in two kinds with different options: the one of util-linux
// ends with the exit code of the agent only with -e.
function runAgent(command, log) {
  const options = { stdio: 'inherit', env: { ...process.env, HACK_SESSION_LOG: log } };
  const hasScript = has('script');
  if (!hasScript || !process.stdin.isTTY) {
    console.error(`hack-setup: ${hasScript ? 'not a terminal' : '`script` not found'}; running without a session log`);
    return spawnSync(command[0], command.slice(1), options);
  }
  fs.appendFileSync(log, `\n===== hack-setup work session ${new Date().toISOString()}: ${command.join(' ')} =====\n`);
  const isUtilLinux = /util-linux/.test(spawnSync('script', ['--version'], { encoding: 'utf8' }).stdout);
  if (!isUtilLinux) return spawnSync('script', ['-q', '-a', '-F', log, ...command], options);
  const quoted = command.map((word) => `'${word.replace(/'/g, `'\\''`)}'`).join(' ');
  return spawnSync('script', ['-q', '-e', '-a', '-f', '-c', quoted, log], options);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const command = o._[0];
  if (o.dir && ['status', 'respond', 'work'].includes(command)) process.chdir(o.dir); // the tools ask git where they are
  if (o.version) console.log(VERSION);
  else if (!command || o.help || command === 'help') console.log(HELP);
  else if (command === 'skill') skill(o);
  else if (command === 'init') init(o);
  else if (command === 'plan') preview(o);
  else if (command === 'apply') await applyPlan(o);
  else if (command === 'doctor') process.exitCode = doctor(topOf(path.resolve(o.dir || '.')));
  else if (command === 'status') runRepoTool(repoRoot(), 'task', ['status']);
  else if (command === 'respond') respond(o);
  else if (command === 'work') work(o);
  else die(`unknown command "${command}". Run npx team-repo-setup --help`);
}

main().catch((e) => die(e.message));
