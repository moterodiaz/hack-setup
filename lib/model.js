import { parseMarkdown, findSection, parseTable, parseFields, fieldText, fieldList, splitList, stripTicks, norm } from './md.js';

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const SECRET_RE = /^[A-Z_][A-Z0-9_]*$/;
const CRON_RE = /^(\S+\s+){4}\S+$/;

export function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function login(s) {
  return stripTicks(s).replace(/^@/, '');
}

function paths(s) {
  return splitList(String(s || '').replace(/\s+(?=[^,]*\/)/g, ', ')).map(stripTicks).filter(Boolean);
}

// Same rule as tools/lib/hack-common.sh: a literal path, a directory ending in "/", or a glob.
export function isGlob(p) { return /[*?[]/.test(p); }
export function globPrefix(p) { const i = p.search(/[*?[]/); return i < 0 ? p : p.slice(0, i); }
export function globToRegex(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') { re += '.*'; while (g[i + 1] === '*') i++; }
    else if (c === '?') re += '.';
    else if (c === '[') { const j = g.indexOf(']', i); if (j > i) { re += g.slice(i, j + 1); i = j; } else re += '\\['; }
    else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}
export function pathsOverlap(a, b) {
  if (a === b) return true;
  const ga = isGlob(a), gb = isGlob(b);
  if (!ga && !gb) return (a.endsWith('/') && b.startsWith(a)) || (b.endsWith('/') && a.startsWith(b));
  if (!ga || !gb) {
    const [lit, glob] = ga ? [b, a] : [a, b];
    if (globToRegex(glob).test(lit)) return true;
    if (lit.endsWith('/')) { const p = globPrefix(glob); return p.startsWith(lit) || lit.startsWith(p); }
    return false;
  }
  const pa = globPrefix(a), pb = globPrefix(b);
  return pa.startsWith(pb) || pb.startsWith(pa);
}
export function listsOverlap(xs, ys) {
  const hits = [];
  for (const x of xs) for (const y of ys) if (pathsOverlap(x, y)) hits.push(x === y ? x : `${x} ~ ${y}`);
  return hits;
}

export function parseProject(text) {
  const doc = parseMarkdown(text);
  const errors = [];
  const warnings = [];
  const name = doc.title.replace(/^project\s*:\s*/i, '').trim() || 'Untitled project';
  const brief = (findSection(doc, 'brief', 'overview', 'summary') || {}).body || '';
  const architecture = (findSection(doc, 'architecture') || {}).body || '';

  const team = parseTable((findSection(doc, 'team') || {}).body).map((r) => ({
    name: r.name || '',
    login: login(r.login || r.github || r.githublogin || ''),
    role: r.role || '',
    owns: paths(r.owns || r.ownedpaths || r.paths || ''),
  }));
  team.forEach((m) => {
    if (!m.name) errors.push('Team: a row has no name');
    if (!LOGIN_RE.test(m.login)) errors.push(`Team: "${m.name}" has an invalid GitHub login "${m.login}"`);
  });

  const areas = parseTable((findSection(doc, 'test commands', 'areas') || {}).body).map((r) => ({
    name: slug(r.area || r.name),
    paths: paths(r.paths || r.path || ''),
    command: stripTicks(r.command || r.test || r.testcommand || ''),
    owner: '',
  })).filter((a) => a.name);
  for (const a of areas) {
    const owner = team.find((m) => listsOverlap(m.owns, a.paths).length);
    a.owner = owner ? owner.login : '';
  }

  const hotSec = findSection(doc, 'shared contracts', 'hot files', 'contracts');
  const hot = parseTable(hotSec && hotSec.body).map((r) => ({
    path: stripTicks(r.path || r.file || ''),
    kind: /contract/i.test(r.kind || r.type || '') ? 'contract' : (r.kind || r.type || 'hot').toLowerCase(),
    owner: login(r.owner || ''),
    note: r.notes || r.note || r.purpose || '',
  })).filter((h) => h.path);

  const phases = parseTable((findSection(doc, 'phases') || {}).body).map((r) => ({
    num: parseInt(String(r.phase || r.number || '').replace(/\D+/g, ''), 10),
    name: r.name || r.title || '',
    goal: r.goal || r.description || '',
  })).filter((p) => Number.isInteger(p.num));

  const reqSec = findSection(doc, 'requirements');
  const requirements = [];
  for (const ss of (reqSec ? reqSec.subsections : [])) {
    const m = /^(REQ-[A-Za-z0-9_-]+)\s*[:.\-–—]\s*(.+)$/.exec(ss.name.trim());
    if (!m) { warnings.push(`Requirements: heading "${ss.name}" is not "REQ-<id>: <title>", skipped`); continue; }
    const f = parseFields(ss.body);
    const tasks = (f.tasks ? f.tasks.items : []).map((line, i) => parseTaskLine(line, i + 1));
    requirements.push({
      id: m[1],
      title: m[2].trim(),
      area: slug(fieldText(f, 'area')),
      phase: parseInt(fieldText(f, 'phase').replace(/\D+/g, '') || '1', 10),
      acceptance: fieldText(f, 'acceptance', 'acceptance check'),
      files: fieldList(f, 'files', 'paths').map(stripTicks),
      dependsOn: fieldList(f, 'depends on', 'depends').map((x) => x.toUpperCase().startsWith('REQ-') ? x : x),
      integrations: fieldList(f, 'integrations', 'integration').map(slug),
      goal: fieldText(f, 'goal', 'description'),
      tasks,
    });
  }
  const testCommands = areas.filter((a) => a.command);
  return { name, brief, architecture, team, areas, hot, phases, requirements, testCommands, errors, warnings };
}

function parseTaskLine(line, n) {
  const parts = line.split(/\s+\|\s+/);
  const t = { n, title: parts[0].trim(), area: '', files: [], depends: [], integrations: [], acceptance: '' };
  for (const p of parts.slice(1)) {
    const m = /^([A-Za-z ]+):\s*(.*)$/.exec(p.trim());
    if (!m) continue;
    const k = norm(m[1]);
    if (k === 'area') t.area = slug(m[2]);
    else if (k === 'files' || k === 'paths') t.files = splitList(m[2]).map(stripTicks);
    else if (k === 'depends' || k === 'dependson') t.depends = splitList(m[2]);
    else if (k.startsWith('integration')) t.integrations = splitList(m[2]).map(slug);
    else if (k.startsWith('accept')) t.acceptance = m[2].trim();
  }
  return t;
}

export function parseHackathon(text) {
  const doc = parseMarkdown(text);
  const errors = [];
  const warnings = [];
  const name = doc.title.replace(/^hackathon\s*:\s*/i, '').trim() || 'Hackathon';
  const channels = parseTable((findSection(doc, 'channels') || {}).body).map((r) => ({
    channel: r.channel || r.name || '', where: r.where || r.link || r.url || '', use: r.use || r.purpose || '',
  }));
  const tracksSec = findSection(doc, 'sponsor tracks', 'tracks');
  let tracks = parseTable(tracksSec && tracksSec.body).map((r) => ({
    name: r.track || r.name || '',
    sponsor: r.sponsor || '',
    criteria: String(r.criteria || r.judgingcriteria || '').split(/;\s*/).map((s) => s.trim()).filter(Boolean),
    integrations: splitList(r.integrations || r.integration || '').map(slug),
  })).filter((t) => t.name);
  if (!tracks.length && tracksSec) {
    tracks = tracksSec.subsections.map((ss) => {
      const f = parseFields(ss.body);
      return { name: ss.name.replace(/^track\s*:\s*/i, ''), sponsor: fieldText(f, 'sponsor'), criteria: fieldList(f, 'criteria', 'judging criteria'), integrations: fieldList(f, 'integrations').map(slug) };
    });
  }
  const intSec = findSection(doc, 'integrations', 'credentials');
  const integrations = (intSec ? intSec.subsections : []).map((ss) => {
    const f = parseFields(ss.body);
    const key = slug(ss.name.replace(/\(.*\)/, ''));
    const sf = f.secrets || f.secretnames;
    const rawSecrets = sf ? [...(sf.value ? sf.value.split(/;\s*/) : []), ...sf.items] : [];
    const secrets = rawSecrets.filter((s) => s.trim()).map((s) => {
      const m = /^`?([A-Za-z_][A-Za-z0-9_]*)`?\s*(?:->|→|=>|:)?\s*(.*)$/.exec(s.trim());
      const dest = m && m[2].trim() ? m[2].split(/,\s*/).map(stripTicks).filter(Boolean) : ['GitHub Actions secret'];
      return m ? { name: m[1], dest } : { name: s.trim(), dest };
    });
    return {
      key,
      name: fieldText(f, 'name', 'product') || ss.name,
      sponsor: fieldText(f, 'sponsor'),
      owner: login(fieldText(f, 'owner')),
      track: fieldText(f, 'track', 'tracks'),
      access: f.access ? [f.access.value, ...f.access.items].filter(Boolean) : [],
      secrets,
      setup: f.setup ? [f.setup.value, ...f.setup.items].filter(Boolean) : (f.setupsteps ? [f.setupsteps.value, ...f.setupsteps.items].filter(Boolean) : []),
      verify: stripTicks(fieldText(f, 'verify', 'verification', 'verification check')),
      mock: fieldText(f, 'mock', 'fallback'),
      docs: fieldText(f, 'docs', 'documentation'),
    };
  });
  integrations.forEach((it) => {
    if (!it.owner) errors.push(`Integration "${it.key}": no Owner`);
    else if (!LOGIN_RE.test(it.owner)) errors.push(`Integration "${it.key}": invalid owner login "${it.owner}"`);
    if (!it.verify) warnings.push(`Integration "${it.key}": no Verify command; it can only be verified by hand`);
    it.secrets.forEach((s) => { if (!SECRET_RE.test(s.name)) errors.push(`Integration "${it.key}": secret name "${s.name}" must be UPPER_SNAKE_CASE`); });
  });
  for (const t of tracks) {
    if (!t.integrations.length) {
      t.integrations = integrations.filter((i) => norm(i.track).includes(norm(t.name)) || (t.sponsor && norm(i.sponsor) === norm(t.sponsor))).map((i) => i.key);
    }
  }
  const deadlines = parseTable((findSection(doc, 'deadlines') || {}).body).map((r) => ({
    milestone: r.milestone || r.what || r.name || '', when: r.when || r.date || r.due || '',
  }));

  const auto = parseFields((findSection(doc, 'automation', 'automation policy') || {}).body);
  const resp = parseFields((findSection(doc, 'responder', 'responder settings') || {}).body);
  const reviewer = (fieldText(auto, 'reviewer') || 'greptile').toLowerCase();
  const fixer = (fieldText(auto, 'fixer') || 'claude').toLowerCase();
  let poll = parseInt(fieldText(resp, 'poll minutes', 'poll interval', 'interval') || '4', 10);
  if (!Number.isInteger(poll)) poll = 4;
  if (poll < 3 || poll > 5) { warnings.push(`Responder poll interval ${poll} min is outside 3-5; clamped`); poll = Math.min(5, Math.max(3, poll)); }
  const config = {
    reviewer,
    reviewerLogin: fieldText(auto, 'reviewer login') || (reviewer === 'greptile' ? 'greptile-apps[bot]' : reviewer === 'claude' ? 'github-actions[bot]' : ''),
    fixer,
    fixCommand: stripTicks(fieldText(auto, 'fix command')),
    mergeMethod: (fieldText(auto, 'merge method') || 'squash').toLowerCase(),
    maxFixAttempts: parseInt(fieldText(auto, 'max fix attempts') || '5', 10),
    staleClaimHours: parseInt(fieldText(auto, 'stale claim hours') || '3', 10),
    sweepCron: stripTicks(fieldText(auto, 'sweep cron')) || '*/15 * * * *',
    summaryCron: stripTicks(fieldText(auto, 'summary cron')) || '0 */3 * * *',
    projectUrl: stripTicks(fieldText(auto, 'project board', 'project url')),
    defaultBranch: stripTicks(fieldText(auto, 'default branch')) || 'main',
    requiredCheck: stripTicks(fieldText(auto, 'required check')) || 'ci',
    agentCommand: stripTicks(fieldText(resp, 'agent command')) || 'claude -p',
    pollMinutes: poll,
  };
  if (!['greptile', 'claude', 'none'].includes(config.reviewer)) errors.push(`Automation: reviewer must be greptile, claude, or none (got "${config.reviewer}")`);
  if (!['claude', 'command', 'none'].includes(config.fixer)) errors.push(`Automation: fixer must be claude, command, or none (got "${config.fixer}")`);
  if (config.fixer === 'command' && !config.fixCommand) errors.push('Automation: fixer "command" needs a "Fix command"');
  if (!['squash', 'merge', 'rebase'].includes(config.mergeMethod)) errors.push(`Automation: merge method must be squash, merge, or rebase`);
  if (!(config.maxFixAttempts >= 1 && config.maxFixAttempts <= 20)) errors.push('Automation: max fix attempts must be 1-20');
  if (!(config.staleClaimHours >= 1)) errors.push('Automation: stale claim hours must be at least 1');
  for (const k of ['sweepCron', 'summaryCron']) if (!CRON_RE.test(config[k])) errors.push(`Automation: ${k} "${config[k]}" is not a 5-field cron expression`);
  return { name, channels, tracks, integrations, deadlines, config, errors, warnings };
}

const LABEL_COLORS = {
  task: '1d76db', prereq: 'b60205', blocked: 'e99695', 'in-progress': 'fbca04', pause: '000000',
  verified: '0e8a16', 'needs-human': 'd93f0b', board: '5319e7', final: '006b75',
};
const LABEL_DESC = {
  task: 'Unit of work, one PR', prereq: 'Phase 0 integration or credential setup', blocked: 'Waiting on a dependency or an unverified integration',
  'in-progress': 'Claimed by someone', pause: 'Emergency stop for bots (on a PR, or on the board for everything)', verified: 'Integration passed its verification check',
  'needs-human': 'Automation gave up; a person must look', board: 'The team message board', final: 'Final-phase documentation task',
};

export function buildPlan(projectText, hackathonText) {
  const p = parseProject(projectText);
  const h = parseHackathon(hackathonText);
  const errors = [...p.errors, ...h.errors];
  const warnings = [...p.warnings, ...h.warnings];
  const logins = new Set(p.team.map((m) => m.login.toLowerCase()));
  const areaNames = new Set(p.areas.map((a) => a.name));
  const intKeys = new Set(h.integrations.map((i) => i.key));

  for (const it of h.integrations) if (it.owner && !logins.has(it.owner.toLowerCase())) errors.push(`Integration "${it.key}": owner @${it.owner} is not in the team table`);
  for (const hf of p.hot) if (hf.owner && !logins.has(hf.owner.toLowerCase())) warnings.push(`Hot file ${hf.path}: owner @${hf.owner} is not in the team table`);
  for (const t of h.tracks) for (const k of t.integrations) if (!intKeys.has(k)) errors.push(`Track "${t.name}": unknown integration "${k}"`);
  if (!p.team.length) errors.push('PROJECT.md: the Team table is empty');
  if (!p.requirements.length) errors.push('PROJECT.md: no requirements found (use "### REQ-1: Title" under "## Requirements")');

  const seen = new Set();
  for (const r of p.requirements) {
    if (seen.has(r.id)) errors.push(`Requirement ${r.id} is defined twice`);
    seen.add(r.id);
  }

  const phaseNums = [...new Set([...p.phases.map((x) => x.num), ...p.requirements.map((r) => r.phase)])].filter((n) => n > 0).sort((a, b) => a - b);
  const finalPhase = (phaseNums.length ? phaseNums[phaseNums.length - 1] : 1) + 1;
  const phaseName = (n) => {
    if (n === 0) return 'Phase 0: Prerequisites';
    if (n === finalPhase) return `Phase ${n}: Final docs and submission`;
    const ph = p.phases.find((x) => x.num === n);
    return `Phase ${n}: ${ph && ph.name ? ph.name : 'Build'}`;
  };
  const dueFor = (n) => {
    const nm = phaseName(n);
    const d = h.deadlines.find((x) => norm(x.milestone) === norm(`phase ${n}`) || norm(nm).includes(norm(x.milestone)) && norm(x.milestone).length > 3 || (n === finalPhase && /submi|final/i.test(x.milestone)));
    if (!d) return '';
    const t = Date.parse(d.when);
    return Number.isNaN(t) ? '' : new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  };

  const hotPaths = p.hot.map((x) => x.path);
  const contractPaths = p.hot.filter((x) => x.kind === 'contract').map((x) => x.path);
  const tasks = [];
  for (const r of p.requirements) {
    const list = r.tasks.length ? r.tasks : [{ n: 0, title: r.title, area: '', files: [], depends: [], integrations: [], acceptance: '' }];
    for (const t of list) {
      const key = r.tasks.length ? `task:${r.id}:${t.n}` : `task:${r.id}`;
      const area = t.area || r.area;
      const files = t.files.length ? t.files : r.files;
      const task = {
        key, kind: 'task', reqId: r.id, reqTitle: r.title,
        title: r.tasks.length ? `${r.id}: ${t.title}` : `${r.id}: ${r.title}`,
        goal: r.goal || r.title + (r.tasks.length ? ` (part: ${t.title})` : ''),
        area, phase: r.phase, files,
        acceptance: t.acceptance || r.acceptance,
        integrations: [...new Set([...r.integrations, ...t.integrations])],
        explicitDeps: t.depends, reqDeps: r.dependsOn, deps: [], depReasons: {},
        order: tasks.length,
      };
      if (!area) errors.push(`${key}: no Area`);
      else if (areaNames.size && !areaNames.has(area)) errors.push(`${key}: area "${area}" is not in the Test commands table`);
      if (!files.length) warnings.push(`${key}: no Files declared; overlap checks cannot protect it`);
      if (!task.acceptance) warnings.push(`${key}: no Acceptance check`);
      for (const k of task.integrations) if (!intKeys.has(k)) errors.push(`${key}: unknown integration "${k}"`);
      task.touchesContract = listsOverlap(files, contractPaths).length > 0;
      task.touchesHot = listsOverlap(files, hotPaths).length > 0;
      tasks.push(task);
    }
  }
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const addDep = (t, k, why) => { if (k !== t.key && !t.deps.includes(k)) { t.deps.push(k); t.depReasons[k] = why; } };
  for (const t of tasks) {
    for (const d of t.reqDeps) {
      const ks = tasks.filter((x) => x.reqId === d).map((x) => x.key);
      if (!ks.length) errors.push(`${t.key}: depends on unknown requirement ${d}`);
      ks.forEach((k) => addDep(t, k, `requirement ${d}`));
    }
    for (const d of t.explicitDeps) {
      const k = d.startsWith('task:') ? d : `task:${d}`;
      const ks = byKey.has(k) ? [k] : tasks.filter((x) => x.reqId === d).map((x) => x.key);
      if (!ks.length) errors.push(`${t.key}: depends on unknown task ${d}`);
      ks.forEach((kk) => addDep(t, kk, `declared`));
    }
  }
  // Overlapping file sets are serialized: contracts land first, then lower phase, then declaration order.
  const rank = (t) => [t.phase, t.touchesContract ? 0 : 1, t.order];
  const sorted = [...tasks].sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
  const reaches = (from, to, seenSet = new Set()) => {
    if (from === to) return true;
    if (seenSet.has(from)) return false;
    seenSet.add(from);
    return (byKey.get(from)?.deps || []).some((d) => reaches(d, to, seenSet));
  };
  for (let j = 0; j < sorted.length; j++) {
    for (let i = 0; i < j; i++) {
      const a = sorted[i], b = sorted[j];
      const hits = listsOverlap(b.files, a.files);
      if (!hits.length) continue;
      if (reaches(b.key, a.key) || reaches(a.key, b.key)) continue;
      addDep(b, a.key, `shares files with it (${hits.slice(0, 3).join(', ')})`);
    }
  }
  // Cycle check
  const state = new Map();
  const visit = (k, stack) => {
    if (state.get(k) === 2) return;
    if (state.get(k) === 1) { errors.push(`Dependency cycle: ${[...stack, k].join(' -> ')}`); return; }
    state.set(k, 1);
    for (const d of byKey.get(k)?.deps || []) visit(d, [...stack, k]);
    state.set(k, 2);
  };
  tasks.forEach((t) => visit(t.key, []));

  const prereqs = h.integrations.map((it) => ({
    key: `prereq:${it.key}`, kind: 'prereq', integration: it,
    title: `Prereq: ${it.name} access and secrets${it.track ? ` (${it.track})` : ''}`,
    area: '', phase: 0, files: [], deps: [], integrations: [], assignees: it.owner ? [it.owner] : [],
    unblocks: tasks.filter((t) => t.integrations.includes(it.key)).map((t) => t.key),
  }));
  for (const t of tasks) t.assigneeHint = (p.areas.find((a) => a.name === t.area) || {}).owner || '';

  const featureKeys = tasks.map((t) => t.key);
  const docsArea = { name: 'docs', paths: ['README.md', 'docs/'], command: '', owner: '' };
  if (!p.areas.find((a) => a.name === 'docs')) p.areas.push(docsArea);
  const finals = [
    {
      key: 'final:architecture', kind: 'final', title: 'Final: README architecture diagram',
      goal: 'Add a Mermaid architecture diagram to README.md that shows components, data flow, and external services, built from the code as merged.',
      area: 'docs', phase: finalPhase, files: ['README.md'], deps: [...featureKeys], integrations: [],
      acceptance: 'README.md has a "## Architecture" section with a Mermaid diagram that renders on GitHub. Every box maps to a real directory or service in the merged code.',
    },
    {
      key: 'final:sponsors', kind: 'final', title: 'Final: Sponsor integration section',
      goal: 'Add a "## Sponsor integrations" section to README.md: for each track, how the sponsor product is integrated, why it was chosen, why it matters for that track\'s judging criteria, and evidence (live or mocked).',
      area: 'docs', phase: finalPhase, files: ['README.md', 'docs/'], deps: [...featureKeys, 'final:architecture'], integrations: [],
      acceptance: 'One subsection per track with files, flow, a small diagram, rationale tied to the judging criteria, and evidence. Every claim matches what runs in the merged code; mocked paths are labeled as mocked.',
    },
  ];

  const labels = ['task', 'prereq', 'blocked', 'in-progress', 'pause', 'verified', 'needs-human', 'board', 'final'].map((n) => ({ name: n, color: LABEL_COLORS[n], description: LABEL_DESC[n] }));
  for (const a of p.areas) labels.push({ name: `area:${a.name}`, color: 'c5def5', description: `Area ${a.name}${a.paths.length ? ': ' + a.paths.join(', ') : ''}`.slice(0, 100) });
  const allPhases = [0, ...phaseNums, finalPhase];
  for (const n of allPhases) labels.push({ name: `phase:${n}`, color: 'ededed', description: phaseName(n).slice(0, 100) });
  const milestones = allPhases.map((n) => ({ title: phaseName(n), phase: n, description: n === 0 ? 'Every sponsor integration and credential is set up and verified.' : n === finalPhase ? 'Architecture diagram, sponsor integration write-up, and submission.' : ((p.phases.find((x) => x.num === n) || {}).goal || ''), due: dueFor(n) }));

  return {
    project: p, hackathon: h, config: h.config, team: p.team, areas: p.areas, hot: p.hot,
    integrations: h.integrations, tracks: h.tracks, finalPhase, phaseName,
    labels, milestones, prereqs, tasks, finals, errors, warnings,
  };
}
