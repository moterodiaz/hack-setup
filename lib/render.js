// Renders issue bodies and the human-readable plan preview.
// Bodies returned here do NOT include the hash line; lib/apply.js adds it when writing issues.

const MARK = (key) => `<!-- hack-setup:key=${key} -->`;

const bullet = (xs, empty = 'None') => (xs && xs.length ? xs.map((x) => `- ${x}`).join('\n') : empty);
const code = (s) => '`' + String(s).replace(/`/g, "'") + '`';

function depLine(plan, num, key, why) {
  const n = num(key);
  const t = [...plan.tasks, ...plan.finals].find((x) => x.key === key);
  const label = t ? t.title : key;
  return n ? `#${n} ${label}${why ? ` (${why})` : ''}` : `${key} ${label}${why ? ` (${why})` : ''}`;
}

export function taskBody(plan, t, num = () => null) {
  const deps = t.deps.map((k) => depLine(plan, num, k, t.depReasons ? t.depReasons[k] : ''));
  const intLines = t.integrations.map((k) => {
    const n = num(`prereq:${k}`);
    return n ? `${k} (prereq #${n} must be verified)` : k;
  });
  return [
    MARK(t.key),
    '## Goal', t.goal || t.title, '',
    '## Requirement', t.reqId ? `${t.reqId}: ${t.reqTitle}` : 'Final phase', '',
    '## Area', t.area || 'none', '',
    '## Files', bullet((t.files || []).map(code)), '',
    '## Acceptance check', t.acceptance || 'Describe how a reviewer can confirm this works.', '',
    '## Depends on', bullet(deps), '',
    '## Integrations', bullet(intLines), '',
    '## How to work this task',
    'Claim it with `tools/task claim N`. This creates the worktree and prints the `cd` command.',
    'Stay inside the files above. Finish with `tools/task pr "<what changed>"`.',
    '',
  ].join('\n');
}

export function finalBody(plan, t, num = () => null) {
  const base = taskBody(plan, t, num);
  const ctx = [];
  if (t.key === 'final:architecture') {
    ctx.push('## Context', 'Architecture notes from PROJECT.md (check them against the merged code; the code wins):', '', plan.project.architecture || '_none provided_', '');
    ctx.push('External services to show:', bullet(plan.integrations.map((i) => `${i.name} (${i.key})`)), '');
    ctx.push('## Instructions',
      '1. Read the merged tree on the default branch, not the plan. List real components (directories, services, jobs) and the calls between them.',
      '2. Draw one Mermaid `flowchart` in README.md under `## Architecture`: components, data flow arrows labeled with the protocol or payload, and external services in their own subgraph.',
      '3. Do not draw anything that does not exist in the code.', '');
  } else {
    ctx.push('## Context', 'Sponsor tracks from HACKATHON.md:', '');
    for (const tr of plan.tracks) {
      ctx.push(`### ${tr.name}${tr.sponsor ? ` (${tr.sponsor})` : ''}`);
      ctx.push('Judging criteria:', bullet(tr.criteria));
      for (const k of tr.integrations) {
        const it = plan.integrations.find((i) => i.key === k);
        if (!it) continue;
        const pn = num(`prereq:${k}`);
        ctx.push(`Integration ${code(k)}: ${it.name}${pn ? `, prereq #${pn}` : ''}${it.mock ? `. Declared mock: ${it.mock}` : ''}`);
      }
      ctx.push('');
    }
    ctx.push('## Instructions',
      'Read what was done: `gh pr list --state merged --limit 200 --json number,title,body`.',
      'For each track write a subsection under `## Sponsor integrations` in README.md with:',
      '1. **How it is integrated**: the files involved, the request flow, and a small Mermaid diagram.',
      '2. **Why this product**: the concrete reason it was chosen over alternatives.',
      '3. **Why it matters for this track**: tie it to each judging criterion above.',
      '4. **Evidence**: say whether the demo path is live or mocked. Check the prereq verification state and search the code for mocks or fallbacks; if anything is mocked, say so plainly.',
      'Every claim must match what actually runs on the default branch.', '');
  }
  return base + ctx.join('\n');
}

export function prereqBody(plan, p, num = () => null) {
  const it = p.integration;
  const secretRows = it.secrets.length
    ? ['| Secret name | Where it goes |', '|---|---|', ...it.secrets.map((s) => `| ${code(s.name)} | ${s.dest.join(', ')} |`)].join('\n')
    : 'None declared.';
  const unblocks = p.unblocks.map((k) => depLine(plan, num, k, ''));
  const manual = /^manual\b/i.test(it.verify);
  const verification = manual
    ? `Manual check: ${it.verify.replace(/^manual\s*:?\s*/i, '')}\nRun \`tools/task verify ${it.key} --manual\`.`
    : it.verify ? code(it.verify) : `None declared. Verify by hand, then run \`tools/task verify ${it.key} --manual\`.`;
  return [
    MARK(p.key),
    '## Goal', `Get working access to ${it.name} and store its credentials before feature work starts, so no task waits on a missing key.`, '',
    '## Integration', `${code(it.key)}: ${it.name}${it.sponsor ? ` from ${it.sponsor}` : ''}${it.track ? `. Serves track: ${it.track}` : ''}`,
    ...(it.docs ? [`Docs: ${it.docs}`] : []), '',
    '## Owner', it.owner ? `@${it.owner}` : 'Unassigned', '',
    '## Access needed', bullet(it.access, 'Not specified. Ask the sponsor table or check the event page.'), '',
    '## Secrets (names only)', secretRows, '',
    '## Setup steps', bullet(it.setup, 'No extra steps declared.'), '',
    '## How to store secrets',
    'Never paste a value into an issue, PR, commit, chat, or agent prompt. Use hidden input only:',
    '`tools/task secret NAME` stores the value in every listed destination and checks it at once.', '',
    '## Verification check', verification, '',
    manual ? '' : 'Run `tools/task verify ' + it.key + '` locally (loads `.env.local` files) or dispatch the `hack-verify` workflow. A pass posts evidence here, adds `verified`, and closes this issue. A later failure reopens it and re-blocks dependent tasks.', '',
    '## Unblocks', bullet(unblocks), '',
    it.mock ? `## Fallback\n${it.mock}\n` : '',
  ].join('\n');
}

export function boardBody(plan) {
  const team = plan.team.map((m) => `| ${m.name} | @${m.login} | ${m.role} | ${m.owns.map(code).join(', ')} |`).join('\n');
  return [
    MARK('board'),
    `Message board for **${plan.project.name}**${plan.hackathon.name ? ' (' + plan.hackathon.name + ')' : ''}. Agents and people post here; humans have the final say.`, '',
    '## Rules',
    "- Start every post with your name and role, for example `[Ada's agent]`.",
    '- Mention people by GitHub login to reach them.',
    '- Put the label `pause` on this issue to stop every bot. Remove it to resume.', '',
    '## Team', '| Name | Login | Role | Owns |', '|---|---|---|---|', team, '',
  ].join('\n');
}

export function renderPlan(plan, opts = {}) {
  const out = [];
  const c = plan.config;
  out.push(`# hack-setup plan: ${plan.project.name}`, '');
  if (plan.hackathon.name) out.push(`Hackathon: ${plan.hackathon.name}.`);
  out.push(`Team: ${plan.team.length}. Requirements: ${plan.project.requirements.length}. Preview only; nothing was changed.`, '');
  if (plan.errors.length) out.push('## Errors (fix these before apply)', bullet(plan.errors), '');
  if (plan.warnings.length) out.push('## Warnings', bullet(plan.warnings), '');
  out.push('## First hour', '| Person | Can start now | Prerequisites they own |', '|---|---|---|');
  for (const person of plan.start || []) {
    out.push(`| ${person.name} (@${person.login}) | ${person.ready.join(', ') || '-'} | ${person.prereqs.join(', ') || '-'} |`);
  }
  out.push('');
  if (plan.guesses && plan.guesses.length) {
    out.push('## Guesses to confirm', ...plan.guesses.map((g) => `- ${g.text || g}`), '');
  }
  out.push('## Team and areas', '| Area | Paths | Owner | Test command |', '|---|---|---|---|');
  for (const a of plan.areas) out.push(`| ${a.name} | ${a.paths.map(code).join(', ') || '-'} | ${a.owner ? '@' + a.owner : 'unowned'} | ${a.command ? code(a.command) : '-'} |`);
  out.push('');
  if (plan.hot.length) {
    out.push('## Hot files (exclusive claim)', '| Path | Kind | Owner |', '|---|---|---|');
    for (const h of plan.hot) out.push(`| ${code(h.path)} | ${h.kind} | ${h.owner ? '@' + h.owner : '-'} |`);
    out.push('');
  }
  out.push('## Milestones', ...plan.milestones.map((m) => `- ${m.title}${m.when ? ` (due ${m.when})` : ''}`), '');
  out.push('## Labels', plan.labels.map((l) => code(l.name)).join(', '), '');
  out.push('## Message board', '- One pinned issue "Message Board", created or reused.', '');
  out.push('## Phase 0: prerequisites', '| Issue | Owner | Secrets (names) | Verify | Unblocks |', '|---|---|---|---|---|');
  for (const p of plan.prereqs) {
    const it = p.integration;
    out.push(`| ${p.title} | ${it.owner ? '@' + it.owner : '-'} | ${it.secrets.map((s) => code(s.name)).join(', ') || '-'} | ${it.verify ? 'yes' : 'manual'} | ${p.unblocks.join(', ') || '-'} |`);
  }
  out.push('');
  out.push('## Feature tasks', '| Key | Title | Area | Phase | Files | Depends on | Integrations | Suggested owner |', '|---|---|---|---|---|---|---|---|');
  for (const t of plan.tasks) {
    out.push(`| ${t.key} | ${t.title} | ${t.area} | ${t.phase} | ${t.files.map(code).join(', ') || '-'} | ${t.deps.map((d) => `${d}${t.depReasons[d] && t.depReasons[d].startsWith('shares') ? ' (shared files)' : ''}`).join(', ') || '-'} | ${t.integrations.join(', ') || '-'} | ${t.assigneeHint ? '@' + t.assigneeHint : 'anyone'} |`);
  }
  out.push('');
  out.push(`## Final phase (phase ${plan.finalPhase}, depends on all feature tasks)`);
  for (const f of plan.finals) out.push(`- ${f.key}: ${f.title}`);
  out.push('');
  const model = [c.reviewer, c.fixer].includes('claude') ? ` Claude model: ${c.claudeModel}.` : '';
  out.push('## Automation', `- Reviewer: ${c.reviewer}${c.reviewerLogin ? ` (${c.reviewerLogin})` : ''}. Fixer: ${c.fixer}.${model} Merge: ${c.mergeMethod}, one at a time, head SHA pinned.`,
    `- Required check: ${code(c.requiredCheck)}. Max fix attempts per PR: ${c.maxFixAttempts}. Stale claims released after ${c.staleClaimHours} h.`,
    `- Sweeper: ${code(c.sweepCron)}. Progress summary: ${code(c.summaryCron)}.`,
    `- Responder: ${code(c.agentCommand)} every ${c.pollMinutes} min.`, '');
  const commands = plan.integrations.map((it) => [`Verify ${it.key}`, it.verify]);
  commands.push(['Fix command', c.fixCommand], ['Fix secret', c.fixSecret], ['Context command', c.contextCommand]);
  const given = commands.filter(([, text]) => text).map(([name, text]) => `${name}: ${text}`);
  if (given.length) out.push('## Other commands that run on the computers of the team and in the workflows', '```text', ...given, '```', '');
  if (opts.files) out.push('## Files written into the target repo', ...opts.files.map((f) => `- ${code(f)}`), '');
  out.push('## Repository settings applied',
    '- Branch protection: required check, conversation resolution, no force pushes, no deletions, admins included.',
    '- Delete branches on merge.', '');
  return out.join('\n');
}
