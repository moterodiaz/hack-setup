// Renders issue bodies and the human-readable plan preview.

export const MARK = (key) => `<!-- hack-setup:key=${key} -->`;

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
    '1. `tools/task claim <this issue number>` (refuses if declared files overlap active work).',
    '2. `tools/wt <number>-<short-slug>` and work in that worktree. Keep `.hack/status.md` current.',
    '3. Stay inside the files above. If you need more, say so on the board first.',
    '4. Open one PR with `Closes #<number>`, ready for review (not draft), plus a `devlog/` fragment.',
    '',
  ].join('\n');
}

export function finalBody(plan, t, num = () => null) {
  const base = taskBody(plan, t, num).replace(/## How to work this task[\s\S]*$/, '');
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
  return [
    MARK(p.key),
    '## Goal', `Get working access to ${it.name} and store its credentials before feature work starts, so no task waits on a missing key.`, '',
    '## Integration', `${code(it.key)}: ${it.name}${it.sponsor ? ` from ${it.sponsor}` : ''}${it.track ? `. Serves track: ${it.track}` : ''}`, '',
    '## Owner', it.owner ? `@${it.owner}` : 'Unassigned', '',
    '## Access needed', bullet(it.access, 'Not specified. Ask the sponsor table or check the event page.'), '',
    '## Secrets (names only)', secretRows, '',
    '## Setup steps', bullet(it.setup, 'No extra steps declared.'), '',
    '## How to store secrets',
    'Never paste a value into an issue, PR, commit, chat, or agent prompt. Use hidden input only:',
    '- GitHub Actions: `tools/task secret NAME` (prompts without echo, then runs `gh secret set NAME` from stdin).',
    '- Local file: `tools/task secret NAME --local path/.env.local` (prompts without echo; `.env.local` is git-ignored).', '',
    '## Verification check', it.verify ? code(it.verify) : 'None declared. Verify by hand, then run `tools/task verify ' + it.key + ' --manual`.', '',
    'Run `tools/task verify ' + it.key + '` locally (loads `.env.local` files) or dispatch the `hack-verify` workflow. A pass posts evidence here, adds `verified`, and closes this issue. A later failure reopens it and re-blocks dependent tasks.', '',
    '## Unblocks', bullet(unblocks), '',
    it.mock ? `## Fallback\n${it.mock}\n` : '',
  ].join('\n');
}

export function boardBody(plan) {
  const team = plan.team.map((m) => `| ${m.name} | @${m.login} | ${m.role} | ${m.owns.map(code).join(', ')} |`).join('\n');
  return [
    MARK('board'),
    `Message board for **${plan.project.name}** (${plan.hackathon.name}). Agents and people post here; humans have the final say.`, '',
    '## Rules',
    "- Start every post with `[<Name>'s <agent>]`, for example `[Ada's agent]` or `[Ada's responder]`.",
    '- Mention people by GitHub login. `@all` reaches everyone. Each person runs a responder that answers mentions from their worker\'s context.',
    '- Tags: `[CLAIM]`, `[RELEASE]`, `[QUESTION]`, `[HANDOFF]`, `[CONFLICT]`, `[MERGED]`, `[PROGRESS]`, `[NEEDS-HUMAN]`.',
    '- Put the label `pause` on this issue to stop every bot (fixing, pushing, merging). Remove it to resume.', '',
    '## Team', '| Name | Login | Role | Owns |', '|---|---|---|---|', team, '',
    '## Commands', '`tools/board unread | read -n 20 | post "text" | wait | mentions` and `tools/task next | claim N | status`.', '',
  ].join('\n');
}

export function renderPlan(plan, opts = {}) {
  const out = [];
  const c = plan.config;
  out.push(`# hack-setup plan: ${plan.project.name}`, '');
  out.push(`Hackathon: ${plan.hackathon.name}. Team: ${plan.team.length}. Requirements: ${plan.project.requirements.length}. Preview only; nothing was changed.`, '');
  if (plan.errors.length) out.push('## Errors (fix these before apply)', bullet(plan.errors), '');
  if (plan.warnings.length) out.push('## Warnings', bullet(plan.warnings), '');
  out.push('## Team and areas', '| Area | Paths | Owner | Test command |', '|---|---|---|---|');
  for (const a of plan.areas) out.push(`| ${a.name} | ${a.paths.map(code).join(', ') || '-'} | ${a.owner ? '@' + a.owner : 'unowned'} | ${a.command ? code(a.command) : '-'} |`);
  out.push('');
  if (plan.hot.length) {
    out.push('## Hot files (exclusive claim)', '| Path | Kind | Owner |', '|---|---|---|');
    for (const h of plan.hot) out.push(`| ${code(h.path)} | ${h.kind} | ${h.owner ? '@' + h.owner : '-'} |`);
    out.push('');
  }
  out.push('## Milestones', ...plan.milestones.map((m) => `- ${m.title}${m.due ? ` (due ${m.due})` : ''}`), '');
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
  out.push('## Automation', `- Reviewer: ${c.reviewer}${c.reviewerLogin ? ` (${c.reviewerLogin})` : ''}. Fixer: ${c.fixer}. Merge: ${c.mergeMethod}, one at a time, head SHA pinned.`,
    `- Required check: ${code(c.requiredCheck)}. Max fix attempts per PR: ${c.maxFixAttempts}. Stale claims released after ${c.staleClaimHours} h.`,
    `- Sweeper: ${code(c.sweepCron)}. Progress summary: ${code(c.summaryCron)}.`,
    `- Responder: ${code(c.agentCommand)} every ${c.pollMinutes} min.`, '');
  if (opts.files) out.push('## Files written into the target repo', ...opts.files.map((f) => `- ${code(f)}`), '');
  out.push('## Repository settings applied', '- Allow auto-merge, allow "Update branch", delete branches on merge.',
    `- Protect ${code(c.defaultBranch)}: require ${code(c.requiredCheck)} on up-to-date branches, require resolved conversations, no force pushes, no deletions, admins included.`, '');
  return out.join('\n');
}
