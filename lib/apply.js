// Creates or reuses everything on GitHub and writes the generated files. Safe to re-run.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { api, list, graphql } from './gh.js';
import { taskBody, finalBody, prereqBody, boardBody, MARK } from './render.js';
import { generateFiles, writeFiles } from './generate.js';
import { spawnSync } from 'node:child_process';

const KEY_RE = /<!-- hack-setup:key=(\S+) -->/;

export function originRepo(dir) {
  const r = spawnSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
  if (r.status !== 0) return '';
  const url = r.stdout.trim();
  const m = /github\.com[:/]+([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url) || /^(?:https?|ssh):\/\/[^/]+\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url) || /^[^@]+@[^:]+:([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return m ? m[1] : '';
}

async function confirm(repo) {
  if (!process.stdin.isTTY) throw new Error('apply needs confirmation; re-run in a terminal or pass --yes');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((res) => rl.question(`This creates labels, milestones, issues, files, and settings in ${repo}.\nType the repo name to continue: `, res));
  rl.close();
  if (answer.trim() !== repo) throw new Error('confirmation did not match; nothing changed');
}

function replaceSection(body, name, content) {
  const re = new RegExp(`(^|\\n)## ${name}[^\\n]*\\n[\\s\\S]*?(?=\\n## |$)`);
  if (!re.test(body)) return body;
  return body.replace(re, (m, lead) => `${lead}## ${name}\n${content}\n`);
}

function topo(tasks) {
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const out = [];
  const seen = new Set();
  const visit = (t) => {
    if (seen.has(t.key)) return;
    seen.add(t.key);
    for (const d of t.deps) if (byKey.has(d)) visit(byKey.get(d));
    out.push(t);
  };
  tasks.forEach(visit);
  return out;
}

export async function apply(plan, opts) {
  const { repo, dir, yes = false, only = 'all', protect = true, log = console.log } = opts;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('apply needs an explicit target: --repo owner/name');
  if (plan.errors.length) throw new Error('the plan has errors; run `hack-setup plan` and fix them first:\n- ' + plan.errors.join('\n- '));
  const writeLocal = only === 'all';
  if (writeLocal) {
    const origin = originRepo(dir);
    if (!origin) throw new Error(`${dir} is not a git clone with an origin remote; pass --dir <path to your clone of ${repo}>`);
    if (origin.toLowerCase() !== repo.toLowerCase()) throw new Error(`${dir} is a clone of ${origin}, not ${repo}; nothing changed`);
  }
  const repoInfo = api(`repos/${repo}`);
  if (!yes) await confirm(repo);
  const summary = { created: [], reused: [], updated: [], warnings: [] };

  // Labels
  const haveLabels = new Set(list(`repos/${repo}/labels`, '.[] | .name').map((n) => n.toLowerCase()));
  for (const l of plan.labels) {
    if (haveLabels.has(l.name.toLowerCase())) continue;
    api(`repos/${repo}/labels`, { method: 'POST', body: l });
    summary.created.push(`label ${l.name}`);
  }
  // Milestones
  const ms = new Map(list(`repos/${repo}/milestones?state=all`, '.[] | {title, number}').map((m) => [m.title, m.number]));
  for (const m of plan.milestones) {
    if (ms.has(m.title)) continue;
    const body = { title: m.title, description: m.description || '' };
    if (m.due) body.due_on = m.due;
    const r = api(`repos/${repo}/milestones`, { method: 'POST', body });
    ms.set(m.title, r.number);
    summary.created.push(`milestone ${m.title}`);
  }
  const msFor = (phase) => ms.get(plan.milestones.find((m) => m.phase === phase)?.title);

  // Existing issues by hidden key
  const existing = new Map();
  for (const it of list(`repos/${repo}/issues?state=all`, '.[] | select(.pull_request | not) | {number, body, state}')) {
    const m = KEY_RE.exec(it.body || '');
    if (m && !existing.has(m[1])) existing.set(m[1], it);
  }
  const num = (key) => existing.get(key)?.number || null;
  const create = (key, title, body, labels, milestone, assignees = []) => {
    if (existing.has(key)) { summary.reused.push(`#${existing.get(key).number} ${title}`); return existing.get(key); }
    const req = { title, body, labels };
    if (milestone) req.milestone = milestone;
    if (assignees.length) req.assignees = assignees;
    const r = api(`repos/${repo}/issues`, { method: 'POST', body: req });
    const rec = { number: r.number, body, state: 'open', created: true, node_id: r.node_id };
    existing.set(key, rec);
    summary.created.push(`#${r.number} ${title}`);
    log(`  created #${r.number} ${title}`);
    return rec;
  };

  // Board
  let board = existing.get('board');
  if (only === 'all') {
    board = create('board', 'Message Board', boardBody(plan), ['board']);
    if (board.created) {
      try {
        graphql('mutation($id:ID!){pinIssue(input:{issueId:$id}){issue{number}}}', { id: board.node_id });
      } catch (e) { summary.warnings.push(`could not pin the board issue: ${e.message}`); }
    }
  }
  // Prereqs, then tasks in dependency order, then finals
  for (const p of plan.prereqs) create(p.key, p.title, prereqBody(plan, p, num), ['prereq', 'phase:0'], msFor(0), p.assignees);
  for (const t of topo(plan.tasks)) {
    const labels = ['task', `area:${t.area}`, `phase:${t.phase}`];
    if (t.deps.length || t.integrations.length) labels.push('blocked');
    create(t.key, t.title, taskBody(plan, t, num), labels, msFor(t.phase));
  }
  for (const f of plan.finals) create(f.key, f.title, finalBody(plan, f, num), ['task', 'final', `area:${f.area}`, `phase:${f.phase}`, 'blocked'], msFor(f.phase));
  // Prereq "Unblocks" lists need task numbers, which exist only now.
  for (const p of plan.prereqs) {
    const rec = existing.get(p.key);
    if (!rec || rec.state === 'closed') continue;
    const fresh = prereqBody(plan, p, num);
    const want = /## Unblocks\n([\s\S]*?)(?=\n## |$)/.exec(fresh)[1].trim();
    const next = replaceSection(rec.body || '', 'Unblocks', want);
    if (next !== rec.body) {
      api(`repos/${repo}/issues/${rec.number}`, { method: 'PATCH', body: { body: next } });
      summary.updated.push(`#${rec.number} unblocks list`);
    }
  }

  // Files
  let fileResults = [];
  if (writeLocal) {
    const files = generateFiles(plan, { boardIssue: board ? board.number : '' });
    fileResults = writeFiles(dir, files, { force: opts.force });
    for (const r of fileResults) if (r.action === 'conflict') summary.warnings.push(`${r.path} exists and was not written by hack-setup; left unchanged (use --force to overwrite)`);
  }

  // Repository settings
  if (only === 'all' && protect) {
    try {
      api(`repos/${repo}`, { method: 'PATCH', body: { allow_auto_merge: true, allow_update_branch: true, delete_branch_on_merge: true } });
      summary.updated.push('repo merge settings');
    } catch (e) { summary.warnings.push(`could not update repo settings: ${e.message}`); }
    const branch = repoInfo.default_branch || plan.config.defaultBranch;
    if (branch !== plan.config.defaultBranch) summary.warnings.push(`default branch is ${branch} but HACKATHON.md says ${plan.config.defaultBranch}`);
    try {
      api(`repos/${repo}/branches/${branch}/protection`, {
        method: 'PUT',
        body: {
          required_status_checks: { strict: true, contexts: [plan.config.requiredCheck] },
          enforce_admins: true,
          required_pull_request_reviews: null,
          restrictions: null,
          required_conversation_resolution: true,
          allow_force_pushes: false,
          allow_deletions: false,
        },
      });
      summary.updated.push(`branch protection on ${branch}`);
    } catch (e) { summary.warnings.push(`could not protect ${branch} (needs admin, and a paid plan for private repos): ${e.message}`); }
  }
  return { summary, fileResults, board: board ? board.number : null };
}

export function nextSteps(plan, repo, board) {
  const c = plan.config;
  const s = [
    'Next steps:',
    '1. Commit the generated files on a branch and open a bootstrap PR. Merge it once `' + c.requiredCheck + '` passes:',
    '     git checkout -b hack-setup && git add .hack tools .github devlog AGENTS.md .gitignore && git commit -m "chore: hack-setup" && git push -u origin hack-setup',
    '2. Store the bot secrets with hidden input (never paste values into chat or files):',
    '     gh secret set BOT_PUSH_TOKEN      # fine-grained token: contents + pull requests (read/write) on this repo',
  ];
  if (c.fixer === 'claude' || c.reviewer === 'claude') s.push('     gh secret set CLAUDE_CODE_OAUTH_TOKEN   # from `claude setup-token` (or set ANTHROPIC_API_KEY)');
  if (c.reviewer === 'greptile') s.push('3. Install the Greptile GitHub app on ' + repo + ' and enable automatic reviews.');
  else s.push('3. Reviewer: ' + c.reviewer + '.');
  s.push(`4. Everyone: work your Phase 0 prerequisite issues first, then \`tools/task next\`. Board: issue #${board || '?'}.`);
  s.push('5. Each person runs two terminals: `hack-setup work -- <agent command>` and `hack-setup respond`.');
  return s.join('\n');
}

export { MARK };
