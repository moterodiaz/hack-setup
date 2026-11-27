// Checks that a repository and this machine are ready. Read-only.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { api, list } from './gh.js';
import { originRepo } from './apply.js';

function has(cmd) {
  return spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
}
function readConfig(dir) {
  const f = path.join(dir, '.hack', 'config');
  const cfg = {};
  if (!fs.existsSync(f)) return null;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0 && !line.startsWith('#')) cfg[line.slice(0, i)] = line.slice(i + 1);
  }
  return cfg;
}

export function doctor(dir, { log = console.log } = {}) {
  const results = [];
  const ok = (m) => results.push(['ok', m]);
  const warn = (m) => results.push(['warn', m]);
  const fail = (m) => results.push(['FAIL', m]);

  for (const c of ['bash', 'git', 'gh']) (has(c) ? ok : fail)(`${c} is installed`);
  (has('script') ? ok : warn)('`script` is available (session logs for `hack-setup work`)');
  const bashv = spawnSync('bash', ['-c', 'echo ${BASH_VERSINFO[0]}'], { encoding: 'utf8' }).stdout.trim();
  if (bashv) ok(`bash major version ${bashv}`);
  let login = '';
  try { login = api('user', { jq: '.login' }).trim(); ok(`gh is authenticated as @${login}`); } catch { fail('gh is not authenticated (run: gh auth login)'); }

  const repo = originRepo(dir);
  if (!repo) { fail(`${dir} is not a GitHub clone`); return finish(); }
  ok(`repository ${repo}`);
  const cfg = readConfig(dir);
  if (!cfg) { fail('.hack/config is missing (run hack-setup apply)'); return finish(); }
  ok('.hack/config present');
  for (const f of ['tools/board', 'tools/task', 'tools/respond', 'tools/wt']) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) fail(`${f} is missing`);
    else if (!(fs.statSync(p).mode & 0o111)) fail(`${f} is not executable (chmod +x ${f})`);
  }
  for (const f of ['hack-ci.yml', 'hack-pipeline.yml', 'hack-sweeper.yml', 'hack-verify.yml']) {
    if (!fs.existsSync(path.join(dir, '.github', 'workflows', f))) fail(`.github/workflows/${f} is missing`);
  }
  const agents = path.join(dir, 'AGENTS.md');
  (fs.existsSync(agents) && fs.readFileSync(agents, 'utf8').includes('hack-setup:begin') ? ok : warn)('AGENTS.md has the hack-setup instructions');
  const gi = path.join(dir, '.gitignore');
  (fs.existsSync(gi) && fs.readFileSync(gi, 'utf8').includes('.hack/status.md') ? ok : fail)('.gitignore keeps status, inbox, session log, and .env files out of git');

  const agentBin = (cfg.AGENT_CMD || '').trim().split(/\s+/)[0];
  if (agentBin) (has(agentBin) ? ok : warn)(`responder agent command "${agentBin}" is on PATH`);

  try {
    const b = api(`repos/${repo}/issues/${cfg.BOARD_ISSUE}`);
    const labels = (b.labels || []).map((l) => l.name);
    ok(`board issue #${cfg.BOARD_ISSUE}: ${b.title}`);
    if (labels.includes('pause')) warn('the board has the pause label: every bot is stopped');
  } catch { fail(`board issue #${cfg.BOARD_ISSUE || '?'} not found`); }
  try {
    const names = new Set(list(`repos/${repo}/labels`, '.[] | .name'));
    const missing = ['task', 'prereq', 'blocked', 'in-progress', 'pause', 'verified', 'needs-human'].filter((n) => !names.has(n));
    (missing.length ? fail : ok)(missing.length ? `labels missing: ${missing.join(', ')}` : 'labels present');
  } catch (e) { warn(`could not list labels: ${e.message}`); }
  try {
    const secrets = new Set(list(`repos/${repo}/actions/secrets`, '.secrets[] | .name'));
    (secrets.has('BOT_PUSH_TOKEN') ? ok : fail)('secret BOT_PUSH_TOKEN is set');
    if (cfg.FIXER === 'claude' || cfg.REVIEWER === 'claude') (secrets.has('CLAUDE_CODE_OAUTH_TOKEN') || secrets.has('ANTHROPIC_API_KEY') ? ok : fail)('secret CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY is set');
    const intf = path.join(dir, '.hack', 'integrations.tsv');
    if (fs.existsSync(intf)) {
      for (const line of fs.readFileSync(intf, 'utf8').split('\n')) {
        if (!line || line.startsWith('#')) continue;
        const [key, , , , names] = line.split('\t');
        for (const n of (names || '').split(' ').filter(Boolean)) (secrets.has(n) ? ok : warn)(`integration ${key}: secret ${n} ${secrets.has(n) ? 'is set' : 'is not set yet'}`);
      }
    }
  } catch { warn('could not list secrets (needs admin access); skipped secret checks'); }
  try {
    const p = api(`repos/${repo}/branches/${cfg.DEFAULT_BRANCH || 'main'}/protection`);
    const ctx = p.required_status_checks ? p.required_status_checks.contexts || [] : [];
    (ctx.includes(cfg.REQUIRED_CHECK || 'ci') ? ok : warn)(`branch protection requires ${cfg.REQUIRED_CHECK || 'ci'}`);
    (p.required_status_checks && p.required_status_checks.strict ? ok : warn)('branch protection requires up-to-date branches');
  } catch { warn(`no branch protection on ${cfg.DEFAULT_BRANCH || 'main'} (merges are still gated by the merge-gate script)`); }
  try {
    const r = api(`repos/${repo}`);
    (r.allow_update_branch ? ok : warn)('"Update branch" is allowed');
  } catch { /* already reported */ }
  return finish();

  function finish() {
    for (const [lvl, m] of results) log(`${lvl.padEnd(4)}  ${m}`);
    const fails = results.filter((r) => r[0] === 'FAIL').length;
    log(fails ? `\n${fails} problem(s) to fix.` : '\nAll required checks passed.');
    return fails ? 1 : 0;
  }
}
