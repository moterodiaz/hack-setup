#!/usr/bin/env node
// hack-setup: turn PROJECT.md and HACKATHON.md into a self-running hackathon repository.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPlan } from '../lib/model.js';
import { renderPlan } from '../lib/render.js';
import { generateFiles } from '../lib/generate.js';
import { apply, nextSteps } from '../lib/apply.js';
import { doctor } from '../lib/doctor.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')).version;

const HELP = `hack-setup ${VERSION}

Usage: hack-setup <command> [options]

Commands
  init                 write starter PROJECT.md and HACKATHON.md into the current directory
  plan                 preview labels, milestones, issues, and files (changes nothing)
  apply --repo O/N     create or reuse everything on GitHub and write files (asks to confirm)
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
  --only tasks         apply: only labels, milestones, and issues (used by tools/task fill)
  --no-protect         apply: skip repository settings and branch protection
  --force              overwrite files hack-setup did not create
  --log FILE           work: session log path (default .hack/session.log)
  --interval MIN       respond: poll interval, 3-5 minutes (default from .hack/config)

Needs bash, git, gh (authenticated), and any agent CLI.`;

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o.rest = argv.slice(i + 1); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = a.slice(2, eq < 0 ? undefined : eq);
      const v = eq < 0 ? undefined : a.slice(eq + 1);
      const flags = ['yes', 'json', 'force', 'no-protect', 'once', 'help', 'version', 'dry-run'];
      if (flags.includes(k)) o[k] = true;
      else {
        if (k === 'dir' && (v === '' || (v === undefined && (!argv[i + 1] || argv[i + 1].startsWith('--'))))) {
          die('--dir requires a directory value');
        }
        const value = v !== undefined ? v : argv[++i];
        o[k] = value;
        if (k === 'dir') (o.dirs ||= []).push(value);
      }
    } else o._.push(a);
  }
  return o;
}

function die(msg, code = 1) { console.error(`hack-setup: ${msg}`); process.exit(code); }

function loadPlan(o) {
  const dir = path.resolve(o.dir || '.');
  const pf = path.resolve(dir, o.project || 'PROJECT.md');
  const hf = path.resolve(dir, o.hackathon || 'HACKATHON.md');
  for (const f of [pf, hf]) if (!fs.existsSync(f)) die(`${path.relative(process.cwd(), f) || f} not found (run hack-setup init)`);
  return buildPlan(fs.readFileSync(pf, 'utf8'), fs.readFileSync(hf, 'utf8'));
}

function repoRoot(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (r.status !== 0) die('not inside a git repository');
  return r.stdout.trim();
}

function runRepoTool(tool, args) {
  const root = repoRoot(process.cwd());
  const p = path.join(root, 'tools', tool);
  if (!fs.existsSync(p)) die(`tools/${tool} not found in ${root}; run hack-setup apply first`);
  const r = spawnSync(p, args, { stdio: 'inherit' });
  process.exit(r.status === null ? 1 : r.status);
}

function work(o) {
  const cmd = o.rest || [];
  if (!cmd.length) die('usage: hack-setup work [--log FILE] -- <agent command...>');
  const root = repoRoot(process.cwd());
  const hackDir = path.join(root, '.hack');
  fs.mkdirSync(hackDir, { recursive: true });
  const status = path.join(hackDir, 'status.md');
  const tpl = path.join(root, '.hack', 'status.template.md');
  if (!fs.existsSync(status) && fs.existsSync(tpl)) {
    const branch = spawnSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const issue = (/^(\d+)-/.exec(branch) || [])[1];
    fs.writeFileSync(status, fs.readFileSync(tpl, 'utf8').replace('{{TASK}}', issue ? `#${issue}` : '(none yet)').replace('{{BRANCH}}', branch).replace('{{UPDATED}}', new Date().toISOString()));
  }
  const inbox = path.join(hackDir, 'inbox.md');
  if (fs.existsSync(inbox) && /^## \d{4}-/m.test(fs.readFileSync(inbox, 'utf8').split('## Handled')[0])) {
    console.error('hack-setup: you have unhandled items in .hack/inbox.md');
  }
  const log = path.resolve(o.log || path.join(hackDir, 'session.log'));
  const env = { ...process.env, HACK_SESSION_LOG: log };
  const hasScript = spawnSync('sh', ['-c', 'command -v script'], { encoding: 'utf8' }).status === 0;
  let r;
  if (!hasScript || !process.stdin.isTTY) {
    console.error(`hack-setup: ${hasScript ? 'not a terminal' : '`script` not found'}; running without a session log`);
    r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', env });
  } else {
    fs.appendFileSync(log, `\n===== hack-setup work session ${new Date().toISOString()}: ${cmd.join(' ')} =====\n`);
    const isUtilLinux = /util-linux/.test(spawnSync('script', ['--version'], { encoding: 'utf8' }).stdout || '');
    const quoted = cmd.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
    // BSD/macOS: script -q -a FILE cmd...   util-linux: script -q -a -c "cmd" FILE
    r = isUtilLinux
      ? spawnSync('script', ['-q', '-a', '-f', '-c', quoted, log], { stdio: 'inherit', env })
      : spawnSync('script', ['-q', '-a', '-F', log, ...cmd], { stdio: 'inherit', env });
  }
  process.exit(r.status === null ? 1 : r.status);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const cmd = o._[0];
  if (o.version) { console.log(VERSION); return; }
  if (!cmd || o.help || cmd === 'help') { console.log(HELP); return; }
  switch (cmd) {
    case 'skill': {
      const src = path.join(HERE, '..', 'SKILL.md');
      if (o._.length === 1) {
        process.stdout.write(fs.readFileSync(src));
        return;
      }
      if (o._.length !== 2 || o._[1] !== 'install') die('usage: hack-setup skill [install [--dir PATH...]]');
      const roots = [path.join(os.homedir(), '.claude', 'skills'), path.join(os.homedir(), '.factory', 'skills'), ...(o.dirs || [])];
      for (const root of new Set(roots.map((p) => path.resolve(p)))) {
        const dst = path.join(root, 'hack-setup', 'SKILL.md');
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        console.log(`wrote ${dst}`);
      }
      return;
    }
    case 'init': {
      const dir = path.resolve(o.dir || '.');
      for (const name of ['PROJECT.md', 'HACKATHON.md']) {
        const dst = path.join(dir, name);
        if (fs.existsSync(dst) && !o.force) { console.log(`exists, kept: ${name}`); continue; }
        fs.copyFileSync(path.join(HERE, '..', 'templates', 'inputs', name), dst);
        console.log(`wrote ${name}`);
      }
      console.log('Fill both files in (names only, never secret values), then run: hack-setup plan');
      return;
    }
    case 'plan': {
      const plan = loadPlan(o);
      const files = [...generateFiles(plan, { boardIssue: '<board>' }).keys()];
      if (o.json) {
        const { phaseName, ...rest } = plan;
        console.log(JSON.stringify({ ...rest, files }, null, 2));
      } else {
        const text = renderPlan(plan, { files });
        console.log(text);
        if (o.out) fs.writeFileSync(path.resolve(o.out), text + '\n');
      }
      process.exit(plan.errors.length ? 2 : 0);
      break;
    }
    case 'apply': {
      const plan = loadPlan(o);
      const dir = path.resolve(o.dir || '.');
      const res = await apply(plan, { repo: o.repo, dir, yes: !!o.yes, only: o.only || 'all', protect: !o['no-protect'], force: !!o.force });
      const s = res.summary;
      console.log(`\nCreated ${s.created.length}, reused ${s.reused.length}, updated ${s.updated.length}.`);
      for (const r of res.fileResults) if (r.action !== 'unchanged') console.log(`  ${r.action.padEnd(9)} ${r.path}`);
      for (const w of s.warnings) console.log(`warning: ${w}`);
      if ((o.only || 'all') === 'all') console.log('\n' + nextSteps(plan, o.repo, res.board));
      return;
    }
    case 'doctor':
      process.exit(doctor(path.resolve(o.dir || '.')));
      break;
    case 'status':
      runRepoTool('task', ['status']);
      break;
    case 'respond': {
      const args = [];
      if (o.once) args.push('--once');
      if (o['dry-run']) args.push('--dry-run');
      if (o.interval) args.push('--interval', String(o.interval));
      runRepoTool('respond', args);
      break;
    }
    case 'work':
      work(o);
      break;
    default:
      die(`unknown command "${cmd}". Run hack-setup --help`);
  }
}

main().catch((e) => die(e.message));
