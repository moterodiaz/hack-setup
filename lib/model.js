// Turns PROJECT.md and HACKATHON.md into the plan: issues, dependencies, labels, milestones, errors and warnings.
import fs from 'node:fs';
import {
  parseMarkdown, isSection, findSections, joinSections, usualName, readTable, readFields, reportUnused, fieldText,
  fieldLines, splitList, splitPipes, stripTicks, isNone, norm, findGuesses,
} from './md.js';

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const SECRET_RE = /^[A-Z_][A-Z0-9_]*$/;
const WILDCARD_RE = /[*?]/;
const FILE_RE = /[*?]|\.[^/\]]*$|\/$|(^|\/)(Dockerfile|Makefile|LICENSE|README)$/i; // but not the folder [...slug]
const REQUIREMENT_RE = /^(REQ-[A-Za-z0-9_-]+)\s*[:.\-\u2013\u2014]\s*(.+)$/i;
const TASK_REF_RE = /^(REQ-[A-Za-z0-9_-]+):(\d+)$/;
const TASK_FIELD_RE = /\b(area|files|paths|depends(?:on)?|integrations?|acceptance)\s*:/i;
const DEFAULT_AGENT_COMMAND = 'claude -p --restricted --tools "Read,Glob,Grep" --strict-mcp-config';
const DEFAULT_PLACES = ['GitHub Actions secret', '.env.local'];
// A secret is stored at GitHub or in a local settings file: .dev.vars, web/.env.local, ios/Keys.xcconfig
const PLACE_RE = /^(github( (actions )?secrets?)?|(\S*\/)?\.[\w.-]+|\S+\.(env|vars|properties|xcconfig|toml))$/i;
// The jobs that get the secrets have the variables GH_TOKEN and ONLY already. GitHub stores no name that starts with GITHUB_.
const isTaken = (name, places) => ['GH_TOKEN', 'ONLY'].includes(name)
  || (name.startsWith('GITHUB_') && places.some((place) => /^github( |$)/i.test(place)));
const cannotBe = (name) => `cannot be named ${name}; choose another name `
  + '(GH_TOKEN, ONLY and names that start with GITHUB_ are taken at GitHub)';

// Every <...> of the untouched starter files.
const starterFile = (name) => fs.readFileSync(new URL(`../templates/inputs/${name}`, import.meta.url), 'utf8');
const PLACEHOLDERS = ['PROJECT.md', 'HACKATHON.md'].flatMap((name) => starterFile(name).match(/<[^>\n]+>/g));
const holdsStarterText = (text) => PLACEHOLDERS.some((placeholder) => text.includes(placeholder));

// The names of the sections and of their columns or fields. A / stands between names for the same thing, the usual one first.
// `lists`: the fields that may have bullets below them; without it none may.
const BRIEF = { sections: ['Brief', 'Overview', 'Summary'] };
const ARCHITECTURE = { sections: ['Architecture'] };
const TEAM = { sections: ['Team'], columns: ['name', 'login/github/githublogin', 'role', 'owns/ownedpaths/paths'] };
const AREAS = { sections: ['Test commands', 'Areas'], columns: ['area/name', 'paths/path', 'command/test/testcommand'] };
const HOT_FILES = { sections: ['Shared contracts', 'Hot files', 'Contracts'], columns: ['path/file', 'kind/type', 'owner', 'notes/note/purpose'] };
const PHASES = { sections: ['Phases'], columns: ['phase/number', 'name/title', 'goal/description'] };
const REQUIREMENTS = {
  sections: ['Requirements'],
  fields: ['Area', 'Phase', 'Goal/Description', 'Acceptance/Acceptance check', 'Files/Paths', 'Depends on/Depends',
    'Integrations/Integration', 'Tasks'],
  lists: ['Tasks', 'Integrations/Integration'],
};
const TASK_FIELDS = ['area', 'files/paths', 'depends/depends on', 'integrations/integration', 'acceptance/acceptance check/acceptance criteria'];
const TRACKS = { sections: ['Sponsor tracks', 'Tracks'], columns: ['track/name', 'sponsor', 'criteria/judgingcriteria', 'integrations/integration'] };
const INTEGRATIONS = {
  sections: ['Integrations', 'Credentials'],
  fields: ['Name/Product', 'Sponsor', 'Owner', 'Track/Tracks', 'Access', 'Secrets/Secret names', 'Setup/Setup steps',
    'Verify/Verification/Verification check', 'Mock/Fallback', 'Docs/Documentation'],
  lists: ['Access', 'Secrets/Secret names', 'Setup/Setup steps'],
};
const DEADLINES = { sections: ['Deadlines'], columns: ['milestone/what/name', 'when/date/due'] };
const AUTOMATION = {
  sections: ['Automation'],
  fields: ['Reviewer', 'Reviewer login', 'Fixer', 'Fix command', 'Fix secret', 'Claude model', 'Merge method', 'Max fix attempts',
    'Stale claim hours', 'Sweep cron', 'Summary cron', 'Required check', 'Project board'],
};
const RESPONDER = { sections: ['Responder'], fields: ['Agent command', 'Poll minutes/Poll interval/Interval', 'Context command'] };
const sectionNames = (kinds) => kinds.flatMap((kind) => kind.sections);
const PROJECT_SECTIONS = sectionNames([BRIEF, ARCHITECTURE, TEAM, AREAS, HOT_FILES, PHASES, REQUIREMENTS]);
const HACKATHON_SECTIONS = sectionNames([TRACKS, INTEGRATIONS, DEADLINES, AUTOMATION, RESPONDER]);
const KNOWN_SECTIONS = [...PROJECT_SECTIONS, ...HACKATHON_SECTIONS, 'Channels']; // older files have Channels, nothing reads it

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const loginOf = (text) => stripTicks(text).replace(/^@/, '');
const sameLogin = (a, b) => a.toLowerCase() === b.toLowerCase();
const upperRef = (ref) => (/^REQ-/i.test(ref) ? ref.toUpperCase() : ref);
const nameOf = (task) => task.key.replace('task:', '').replace(TASK_REF_RE, '$1, task $2'); // "REQ-1, task 2" for task:REQ-1:2

// The paths of a comma list. One that does not look like a file is a folder and gets its slash.
function pathList(text) {
  const paths = splitList(text).map((entry) => entry.replace(/^\.\//, '')).filter(Boolean);
  return paths.map((path) => (FILE_RE.test(path) ? path : `${path}/`));
}

function checkPaths(paths, line, file) {
  for (const path of paths) {
    const joined = /^(.+?)\s+(?:and|or)\s+(.+)$/i.exec(path);
    if (/^[/~]|(^|\/)\.\.(\/|$)/.test(path)) file.error(line, `path "${path}" must be relative to the repository`);
    else if (joined && /[/.]/.test(joined[1]) && /[/.]/.test(joined[2])) file.error(line, 'separate paths with a comma');
    else if (/\s/.test(path)) file.error(line, `path "${path}" contains a space; rename the file or use a wildcard`);
  }
}

// Whether two paths can mean the same file. * and ** stand for any text, ? for one character. Brackets belong to a name.
export function pathsOverlap(a, b) {
  const isInside = (x, y) => x.startsWith(y) || y.startsWith(x);
  const asFolder = (path) => `${path.replace(/\/$/, '')}/`;
  const fixedPart = (path) => path.slice(0, path.search(WILDCARD_RE));
  const [wild, plain] = WILDCARD_RE.test(a) ? [a, b] : [b, a];
  if (!WILDCARD_RE.test(wild)) return isInside(asFolder(a), asFolder(b));
  if (WILDCARD_RE.test(plain)) return isInside(fixedPart(a), fixedPart(b));
  const meaning = { '*': '.*', '?': '.' };
  const pattern = wild.replace(/[^\w/]/g, (mark) => meaning[mark] || `\\${mark}`);
  return new RegExp(`^${pattern}$`).test(plain) || (plain.endsWith('/') && isInside(fixedPart(wild), plain));
}

// The paths that two lists have in common, as text for a message.
function sharedPaths(xs, ys) {
  return xs.flatMap((x) => ys.filter((y) => pathsOverlap(x, y)).map((y) => (x === y ? x : `${x} ~ ${y}`)));
}

// Reads one of the two files. Its messages start with its name and the line, if there is one.
// The functions for them return nothing, so that a reader can leave a row out with `return file.error(...)`.
function openFile(name, source, errors, warnings) {
  const file = { name, ...parseMarkdown(source) };
  const place = (line) => (line ? `${name}:${line}` : name);
  file.starterLines = new Set(file.lines.filter((item) => holdsStarterText(item.text)).map((item) => item.line));
  const guesses = findGuesses(file.lines.map((item) => (file.starterLines.has(item.line) ? { text: '' } : item)));
  file.guesses = guesses.map(({ line, text }) => ({ where: place(line), text }));
  file.warn = (line, text) => void warnings.push(`${place(line)}: ${text}`);
  file.error = (line, text) => void errors.push({ text: `${place(line)}: ${text}`, line, file });
  file.errorAnyway = (line, text) => void errors.push({ text: `${place(line)}: ${text}` });
  const mark = file.lines.find(({ text }) => /^(<{7}|>{7}) /.test(text)); // ======= can also underline a heading
  if (mark) file.error(mark.line, 'a merge is not finished here: keep what is right and take out the lines <<<<<<<, ======= and >>>>>>>');
  if (file.openFence) file.error(file.openFence, 'unclosed code fence');
  if (file.openComment) file.error(file.openComment, 'unclosed comment');
  for (const line of file.keyLines) {
    file.errorAnyway(line, 'this looks like the value of a key. Take it out and write only the name of the secret; type the value '
      + 'later with tools/task secret NAME');
  }
  reportUnused(file.intro, 'the part above the first section', file);
  return file;
}

// The text of all sections of one kind, with their ### headings. A requirement there would never become an issue.
function readText(file, kind) {
  const { lines, subsections } = joinSections(file, kind);
  for (const { name, line } of subsections) {
    const id = (/^REQ-/.test(name) || /^REQ-\d/i.test(name)) && REQUIREMENT_RE.exec(name)?.[1].toUpperCase();
    if (id) file.error(line, `${id} belongs below ## Requirements, not below ## ${kind.sections[0]}`);
  }
  const parts = subsections.flatMap((part) => [{ text: `### ${part.name}` }, ...part.lines]);
  return [...lines, ...parts].map((item) => item.text).join('\n').trim();
}

function readTeam(file) {
  return readTable(file, TEAM, ({ name, role, ...row }, line, team) => {
    const login = loginOf(row.login);
    const owns = pathList(row.owns);
    const isStarterText = PLACEHOLDERS.includes(login);
    if (!name) file.error(line, 'team row has no name');
    if (isStarterText || login === '' || login === '?') file.errorAnyway(line, `the GitHub login of "${name}" is still missing`);
    else if (/^<[^>]+>$/.test(login)) file.errorAnyway(line, `the GitHub login of "${name}" is still missing (got ${login})`);
    else if (!LOGIN_RE.test(login)) file.error(line, `team member "${name}" has an invalid GitHub login "${login}"`);
    else if (team.some((member) => sameLogin(member.login, login))) file.error(line, `login "${login}" appears twice in the team table`);
    if (isStarterText) file.starterLines.delete(line); // the error about the login is enough for this line
    checkPaths(owns, line, file);
    return { name, login, role, owns };
  });
}

function readAreas(file, team) {
  return readTable(file, AREAS, (row, line, areas) => {
    const name = slug(row.area);
    const paths = pathList(row.paths);
    const command = stripTicks(row.command);
    const owners = team.filter((member) => sharedPaths(member.owns, paths).length).map((member) => member.login);
    if (!name) return file.error(line, 'area row has no name');
    if (areas.some((area) => area.name === name)) return file.error(line, `area "${name}" is defined twice`);
    if (!paths.length) file.error(line, `area "${name}" has no paths`);
    else if (team.length && !owners.length) file.warn(line, `Area ${name}: nobody owns its paths`);
    if (!command) file.warn(line, `Area ${name}: no Command; its pull requests merge without a test (write true to say so on purpose)`);
    checkPaths(paths, line, file);
    return { name, paths, command, owner: owners[0] || '', owners };
  });
}

function readHotFiles(file) {
  return readTable(file, HOT_FILES, (row, line, hotFiles) => {
    const path = stripTicks(row.path);
    if (!path) return file.error(line, 'hot file row has no path');
    if (hotFiles.some((hot) => hot.path === path)) return file.error(line, `path "${path}" appears twice in hot files`);
    checkPaths([path], line, file);
    const kind = /contract/i.test(row.kind) ? 'contract' : row.kind.toLowerCase() || 'hot';
    return { path, kind, owner: loginOf(row.owner), note: row.notes, _line: line };
  });
}

function readPhases(file) {
  return readTable(file, PHASES, ({ phase, name, goal }, line, phases) => {
    const num = Number(phase.match(/\d+/)?.[0]);
    if (Number.isNaN(num)) return file.error(line, 'phase row has no phase number');
    if (phases.some((earlier) => earlier.num === num)) return file.error(line, `phase ${num} is defined twice`);
    return { num, name, goal };
  });
}

function readRequirement(part, phases, file) {
  const [, name, title] = REQUIREMENT_RE.exec(part.name) || [];
  if (!name) {
    const known = REQUIREMENTS.fields.join(', ').replaceAll('/', ', ').toLowerCase();
    return file.error(part.line, `requirement heading "${part.name}" must be "REQ-<id>: <title>" (known fields: ${known})`);
  }
  const id = name.toUpperCase();
  const fields = readFields(part, REQUIREMENTS, `requirement ${id}`, file);
  const goal = fieldText(fields.goal);
  if (!goal) file.warn(part.line, `requirement ${id} has no Goal`);
  const phase = readPhaseOf(id, fields.phase, phases, file);
  const files = pathList(fieldText(fields.files));
  checkPaths(files, fields.files?.line, file);
  const { value, line, items = [] } = fields.tasks || {};
  if (value && !isNone(value)) file.error(line, `${id}: write each task as a bullet below "Tasks:"`);
  const tasks = items.map((item, i) => readTask(item, i + 1, file));
  return {
    id, title, area: slug(fieldText(fields.area)), phase, acceptance: fieldText(fields.acceptance),
    files, dependsOn: splitList(fieldText(fields.dependson)).map(upperRef),
    integrations: fieldLines(fields.integrations).flatMap(splitList).map(slug), goal, tasks,
    _line: part.line, _areaLine: fields.area?.line, _filesLine: fields.files?.line,
    _dependsOnLine: fields.dependson?.line, _integrationsLine: fields.integrations?.line,
  };
}

// The phase that a requirement names. Without a good one it belongs to phase 1.
function readPhaseOf(id, field, phases, file) {
  const text = fieldText(field);
  const num = Number(text);
  const known = phases.map((phase) => phase.num);
  const isKnown = !known.length || known.includes(num);
  if (!text) return 1;
  if (!Number.isInteger(num)) file.error(field.line, `${id}: phase "${text}" is not a number`);
  else if (!isKnown) file.error(field.line, `${id}: phase ${num} does not exist (phases: ${known.join(', ')})`);
  else return num;
  return 1;
}

// Reads a line below "Tasks:", for example: Show the list | files: web/list.js | acceptance: it lists books
function readTask({ text, line }, n, file) {
  const [title, ...parts] = splitPipes(text);
  const values = {};
  for (const part of parts) {
    const [, name, value] = /^([A-Za-z ]+):\s*(.*)$/.exec(part) || [];
    const key = usualName(TASK_FIELDS, name);
    if (!key) file.error(line, `unknown task field "${part}" (known: area, files, paths, depends, integrations, acceptance)`);
    else if (key in values) file.error(line, `task field "${name}" appears twice`);
    else values[key] = value;
  }
  if (TASK_FIELD_RE.test(title.replace(/`[^`]*`/g, ''))) file.error(line, 'task field name in title; separate fields with " | "');
  const files = pathList(values.files);
  checkPaths(files, line, file);
  return {
    n, title, area: slug(values.area), files, depends: splitList(values.depends).map(upperRef),
    integrations: splitList(values.integrations).map(slug), acceptance: values.acceptance || '', _line: line,
  };
}

function readProject(file) {
  const team = readTeam(file);
  const areas = readAreas(file, team);
  const hot = readHotFiles(file);
  const phases = readPhases(file);
  const { lines, subsections } = joinSections(file, REQUIREMENTS);
  reportUnused({ lines }, REQUIREMENTS.sections[0], file);
  const requirements = subsections.map((part) => readRequirement(part, phases, file)).filter(Boolean);
  return {
    name: file.title.replace(/^project\s*:\s*/i, '').trim() || 'Untitled project',
    brief: readText(file, BRIEF), architecture: readText(file, ARCHITECTURE),
    team, areas, hot, phases, requirements,
  };
}

function readTracks(file) {
  return readTable(file, TRACKS, ({ track: name, sponsor, criteria, integrations }, line) => {
    if (!name) return file.error(line, 'track row has no name');
    const list = criteria.split(';').map((s) => s.trim()).filter(Boolean);
    return { name, sponsor, criteria: list, integrations: splitList(integrations).map(slug), _line: line };
  });
}

// "KEY -> place, place" or "KEY, OTHER_KEY": the names of the secrets, each with the places where it is stored.
// Anything else can be the value of a key, so the error does not repeat it.
function readSecrets(field, file) {
  const inline = field ? field.value.split(';').map((text) => ({ text: text.trim(), line: field.line })) : [];
  const entries = [...inline, ...(field?.items || [])].filter(({ text }) => text && !isNone(text));
  return entries.flatMap(({ text, line }) => {
    const sides = text.split(/(?:->|\u2192|=>|:)(.*)/); // what stands before and behind the first arrow
    const [names, places = []] = sides.map((side) => side.split(',').map(stripTicks).filter(Boolean));
    const areNames = names.length && names.every((name) => SECRET_RE.test(name));
    const arePlaces = places.every((place) => PLACE_RE.test(place));
    const dest = places.length ? places : DEFAULT_PLACES;
    const taken = areNames && names.find((name) => isTaken(name, dest));
    if (taken) return file.error(line, `a secret ${cannotBe(taken)}`);
    if (areNames && arePlaces) return names.map((name) => ({ name, dest }));
    return file.error(line, 'write a secret as NAME -> GitHub Actions secret, web/.env.local (a name in capital letters, then GitHub '
      + 'or settings files). Never write its value here; type it later with tools/task secret NAME');
  }).filter(Boolean);
}

// The files in .hack have one line for each setting and each integration.
function checkOneLine(field, file) {
  const hasMore = stripTicks(fieldText(field)).includes('\n');
  if (hasMore) file.error(field.line, `${field.name} must be one line; write a longer command into a script and call that`);
}

function readIntegrations(file) {
  const { lines, subsections } = joinSections(file, INTEGRATIONS);
  reportUnused({ lines }, INTEGRATIONS.sections[0], file);
  const integrations = subsections.map((part) => {
    const fields = readFields(part, INTEGRATIONS, `integration ${part.name}`, file);
    checkOneLine(fields.verify, file);
    return {
      key: slug(part.name.replace(/\(.*\)/, '')), name: fieldText(fields.name) || part.name,
      sponsor: fieldText(fields.sponsor), owner: loginOf(fieldText(fields.owner)), track: fieldText(fields.track),
      access: fieldLines(fields.access), secrets: readSecrets(fields.secrets, file), setup: fieldLines(fields.setup),
      verify: stripTicks(fieldText(fields.verify)), mock: fieldText(fields.mock), docs: fieldText(fields.docs),
      _line: part.line, _ownerLine: fields.owner?.line || null,
    };
  });
  for (const { key, owner, verify, _line, _ownerLine } of integrations) {
    const name = `Integration "${key}"`;
    if (!owner) file.error(_line, `${name}: no Owner`);
    else if (!LOGIN_RE.test(owner)) file.error(_ownerLine, `${name}: invalid owner login "${owner}"`);
    if (!verify) file.warn(_line, `${name}: no Verify command; it can only be verified by hand`);
  }
  return integrations;
}

function readDeadlines(file) {
  return readTable(file, DEADLINES, ({ milestone, when }, line, deadlines) => {
    if (!deadlines.some((earlier) => earlier.milestone === milestone)) return { milestone, when, _line: line };
    return file.error(line, `milestone "${milestone}" is defined twice`);
  });
}

// The settings of the bots. In the last seven days they look more often. Old claims and the summary change in the last three.
function readConfig(file, deadlines, now) {
  const settingsIn = (kind) => readFields(joinSections(file, kind), kind, kind.sections[0], file);
  const fields = { ...settingsIn(AUTOMATION), ...settingsIn(RESPONDER) };
  for (const field of Object.values(fields)) checkOneLine(field, file);
  const text = (name, missing = '') => fieldText(fields[norm(name)]) || missing;
  const bare = (name, missing = '') => stripTicks(text(name)) || missing;
  const number = (name, missing) => parseInt(text(name, missing), 10);
  const ends = deadlines.map((deadline) => Date.parse(deadline.when)).filter(Number.isFinite);
  const daysLeft = ends.length ? (Math.max(...ends) - now.getTime()) / 86400000 : Infinity;
  const isLong = daysLeft > 3;
  const reviewer = text('Reviewer', 'claude').toLowerCase();
  const poll = number('Poll minutes', '4');
  const config = {
    reviewer,
    reviewerLogin: text('Reviewer login', { greptile: 'greptile-apps[bot]', claude: 'github-actions[bot]' }[reviewer]),
    fixer: text('Fixer', 'claude').toLowerCase(), fixCommand: bare('Fix command'),
    fixSecret: SECRET_RE.exec(bare('Fix secret'))?.[0] || '', // any other text can be the value itself
    claudeModel: bare('Claude model', 'sonnet'), mergeMethod: text('Merge method', 'squash').toLowerCase(),
    maxFixAttempts: number('Max fix attempts', '3'), staleClaimHours: number('Stale claim hours', isLong ? '48' : '3'),
    sweepCron: bare('Sweep cron', daysLeft < 7 ? '*/15 * * * *' : '0 * * * *'),
    summaryCron: bare('Summary cron', isLong ? '0 13 * * *' : '0 */3 * * *'),
    requiredCheck: bare('Required check', 'ci'),
    agentCommand: bare('Agent command', 'claude -p').replace(/^claude -p$/, DEFAULT_AGENT_COMMAND),
    contextCommand: bare('Context command'), pollMinutes: Number.isNaN(poll) ? 4 : Math.min(5, Math.max(3, poll)),
  };
  const field = fields.pollminutes;
  if (config.pollMinutes !== poll) file.warn(field.line, `Responder: ${field.name} must be 3-5; using ${config.pollMinutes}`);
  checkConfig(config, fields, file);
  return config;
}

// GitHub refuses a workflow with a schedule that it cannot read, and then nothing sweeps.
function isCron(text) {
  const highest = [59, 23, 31, 12, 6];
  const fields = text.split(/\s+/);
  return fields.length === 5 && fields.every((field, i) => {
    const form = i < 3 ? /^[\d*/,-]+$/ : /^(\b[A-Z]{3}\b|[\d*/,-])+$/i; // JAN or MON-FRI
    return form.test(field) && (field.match(/\d+/g) || []).every((number) => Number(number) <= highest[i]);
  });
}

// Reports the settings that cannot work. Only a field can be wrong, because the values for missing fields are right.
function checkConfig(config, fields, file) {
  const { reviewer, fixer, fixCommand, fixSecret, mergeMethod, maxFixAttempts, staleClaimHours, sweepCron, summaryCron } = config;
  const demand = (isRight, field, text) => {
    if (!isRight) file.error(field.line, `Automation: ${field.name} ${text}`);
  };
  demand(!fieldText(fields.projectboard), fields.projectboard, 'is no longer supported; remove the field');
  demand(['greptile', 'claude', 'none'].includes(reviewer), fields.reviewer, `must be greptile, claude, or none (got "${reviewer}")`);
  demand(['claude', 'command', 'none'].includes(fixer), fields.fixer, `must be claude, command, or none (got "${fixer}")`);
  demand(fixer !== 'command' || fixCommand, fields.fixer, '"command" needs a "Fix command"');
  demand(fixSecret || !fieldText(fields.fixsecret), fields.fixsecret,
    'must be only the name of a secret, such as OPENAI_API_KEY; type its value later with gh secret set NAME');
  demand(!isTaken(fixSecret, ['GitHub']), fields.fixsecret, cannotBe(fixSecret));
  demand(['squash', 'merge', 'rebase'].includes(mergeMethod), fields.mergemethod, 'must be squash, merge, or rebase');
  demand(maxFixAttempts >= 1 && maxFixAttempts <= 20, fields.maxfixattempts, 'must be 1-20');
  demand(staleClaimHours >= 1, fields.staleclaimhours, 'must be at least 1');
  demand(isCron(sweepCron), fields.sweepcron, `must be five fields like */15 * * * *, without quotation marks (got ${sweepCron})`);
  demand(isCron(summaryCron), fields.summarycron, `must be five fields like 0 9 * * *, without quotation marks (got ${summaryCron})`);
}

function readHackathon(file, now) {
  const tracks = readTracks(file);
  const integrations = readIntegrations(file);
  for (const track of tracks.filter((t) => !t.integrations.length)) {
    const isServed = (it) => norm(it.track).includes(norm(track.name)) || (track.sponsor && norm(it.sponsor) === norm(track.sponsor));
    track.integrations = integrations.filter(isServed).map((it) => it.key);
  }
  const deadlines = readDeadlines(file);
  const name = file.title.replace(/^hackathon\s*:\s*/i, '').trim() || 'Hackathon';
  return { name, tracks, integrations, deadlines, config: readConfig(file, deadlines, now) };
}

// Names the sections that nobody reads or that stand in the wrong file, and the lines that still hold starter text.
function checkFiles(files) {
  const [projectFile, hackathonFile] = files;
  const ignored = hackathonFile ? findSections(projectFile, HACKATHON_SECTIONS) : [];
  const misplaced = hackathonFile ? findSections(hackathonFile, PROJECT_SECTIONS) : [];
  for (const { name, line } of ignored) projectFile.warn(line, `section "${name}" is ignored because ${hackathonFile.name} is present`);
  for (const { name, line } of misplaced) hackathonFile.warn(line, `section "${name}" is read only from ${projectFile.name}`);
  for (const file of files) {
    const unread = file.sections.filter((section) => !isSection(section, KNOWN_SECTIONS));
    const where = file.starterLines.size > 1 ? 'lines' : 'line';
    const lines = [...file.starterLines].join(', ').replace(/, (\d+)$/, ' and $1');
    for (const { name, line } of unread) file.warn(line, `section "${name}" is not read; nobody will see it in an issue`);
    const orDelete = file === projectFile ? '' : ', or delete the file when there is no event';
    if (lines) file.errorAnyway(null, `starter text is still in ${where} ${lines}: replace everything in <...>${orDelete}`);
  }
}

function checkReferences(project, hackathon, projectFile, hackathonFile) {
  const { team, hot, requirements } = project;
  const isStranger = ({ owner }) => owner && team.length && !team.some(({ login }) => sameLogin(login, owner));
  const isUnknown = (key) => !hackathon.integrations.some((it) => it.key === key);
  if (!team.length) projectFile.error(null, 'the Team table is empty');
  for (const { key, owner, _ownerLine } of hackathon.integrations.filter(isStranger)) {
    const isLogin = LOGIN_RE.test(owner); // anything else has been reported as an invalid login
    if (isLogin) hackathonFile.error(_ownerLine, `Integration "${key}": owner @${owner} is not in the team table`);
  }
  for (const { path, owner, _line } of hot.filter(isStranger)) {
    projectFile.warn(_line, `Hot file ${path}: owner @${owner} is not in the team table`);
  }
  for (const { name, integrations, _line } of hackathon.tracks) {
    for (const key of integrations.filter(isUnknown)) hackathonFile.error(_line, `track "${name}": unknown integration "${key}"`);
  }
  if (!requirements.length) projectFile.error(null, 'no requirements found (use "### REQ-1: Title" under "## Requirements")');
  const repeated = requirements.filter((r, i) => requirements.slice(0, i).some((earlier) => earlier.id === r.id));
  for (const { id, _line } of repeated) projectFile.error(_line, `Requirement ${id} is defined twice`);
}

// Phase 0 is for the prerequisites and the last phase for the final documents. Those between come from PROJECT.md.
function planPhases(project) {
  const used = [...project.phases.map((phase) => phase.num), ...project.requirements.map((r) => r.phase)];
  const nums = [...new Set(used)].filter((num) => num > 0).sort((a, b) => a - b);
  const last = (nums.at(-1) || 1) + 1;
  const phases = [
    { num: 0, name: 'Prerequisites', goal: 'Every sponsor integration and credential is set up and verified.' },
    ...nums.map((num) => project.phases.find((phase) => phase.num === num) || { num, name: '', goal: '' }),
    { num: last, name: 'Final docs and submission', goal: 'Architecture diagram, sponsor integration write-up, and submission.' },
  ];
  return phases.map((phase) => ({ ...phase, title: `Phase ${phase.num}: ${phase.name || 'Build'}` }));
}

// The phase that a deadline names by its number or its name. "Submission" and "Final" are names of the last phase.
function phaseOfDeadline({ milestone }, phases) {
  const number = /phase[^a-z0-9]*(\d+)\b/i.exec(milestone)?.[1];
  if (number) return phases.find((phase) => phase.num === Number(number));
  const named = phases.find((phase) => phase.name && norm(phase.name) === norm(milestone));
  return named || (/submi|final/i.test(milestone) ? phases.at(-1) : undefined);
}

function checkDeadlines(deadlines, phases, now, file) {
  let previous = -Infinity;
  for (const { milestone, when, _line: line } of deadlines) {
    const name = `Deadline "${milestone}"`;
    const time = Date.parse(when);
    const isReadable = /^\d{4}-\d{2}-\d{2}.*([+-]\d{2}:?\d{2}|Z)$/i.test(when) && !Number.isNaN(time);
    if (!phaseOfDeadline({ milestone }, phases)) file.warn(line, `${name}: no matching milestone`);
    else if (!isReadable) file.error(line, `${name}: "${when}" is not a date with a time zone, like 2027-04-18T09:00:00-07:00`);
    else {
      if (time < now.getTime()) file.warn(line, `${name} is in the past`);
      if (time < previous) file.warn(line, `${name} is out of order`);
      previous = time;
    }
  }
}

// One task for every line below "Tasks:". A requirement without such lines is a task itself.
function planTasks({ requirements, areas, hot }) {
  const contracts = hot.filter((file) => file.kind === 'contract').map((file) => file.path);
  const tasks = [];
  for (const r of requirements) {
    const whole = { title: r.title, files: [], depends: [], integrations: [], _line: r._line };
    for (const t of r.tasks.length ? r.tasks : [whole]) {
      const area = t.area || r.area;
      const files = t.files.length ? t.files : r.files;
      tasks.push({
        key: t.n ? `task:${r.id}:${t.n}` : `task:${r.id}`, kind: 'task', reqId: r.id, reqTitle: r.title, title: `${r.id}: ${t.title}`,
        goal: r.goal || (t.n ? `${r.title} (part: ${t.title})` : r.title), area, phase: r.phase, files,
        acceptance: t.acceptance || r.acceptance, integrations: [...new Set([...r.integrations, ...t.integrations])],
        explicitDeps: t.depends, reqDeps: r.dependsOn, deps: [], depReasons: {}, order: tasks.length,
        _taskLine: t._line, _reqDepLine: r._dependsOnLine, touchesContract: sharedPaths(files, contracts).length > 0,
        assigneeHint: areas.find((a) => a.name === area)?.owner || '',
      });
    }
  }
  return tasks;
}

// What a task has from its requirement is reported at the line there. The same message for all tasks is shown once.
function checkTasks(tasks, { requirements, areas, hot }, integrations, file) {
  const places = [...areas.flatMap((area) => area.paths), ...hot.map((hotFile) => hotFile.path)];
  for (const task of tasks) {
    const { area, files, _taskLine: line } = task;
    const name = nameOf(task);
    const r = requirements.find(({ id }) => id === task.reqId);
    const areaLine = area === r.area ? r._areaLine : line;
    const filesLine = files === r.files ? r._filesLine : line;
    const lineOf = (key) => (r.integrations.includes(key) ? r._integrationsLine : line);
    const isKnownArea = !areas.length || areas.some((a) => a.name === area);
    const isPlaced = sharedPaths(files, places).length || files.some((path) => path.startsWith('docs/'));
    const unknown = task.integrations.filter((key) => !integrations.some((it) => it.key === key));
    if (!area) file.error(line, `${name}: no Area`);
    else if (!isKnownArea) file.error(areaLine, `area "${area}" is not in the Test commands table`);
    if (!files.length) file.warn(line, `${name}: no Files declared; overlap checks cannot protect it`);
    else if (!isPlaced) file.warn(filesLine, 'files do not match an area, hot file, or docs/');
    if (!task.acceptance) file.error(line, `${name}: no Acceptance check`);
    for (const key of unknown) file.error(lineOf(key), `unknown integration "${key}"`);
  }
}

function addDep(task, key, reason) {
  if (key === task.key || task.deps.includes(key)) return;
  task.deps.push(key);
  task.depReasons[key] = reason;
}

// Links the tasks as PROJECT.md says: "Depends on" counts for all tasks of a requirement, "depends:" for one task.
function linkDeclared(tasks, file) {
  const keysOf = (ref) => tasks.filter(({ key, reqId }) => key === `task:${ref}` || reqId === ref).map((task) => task.key);
  for (const task of tasks) {
    const name = nameOf(task);
    for (const ref of task.reqDeps) {
      const isTask = TASK_REF_RE.test(ref);
      const targets = keysOf(ref);
      if (!targets.length) file.error(task._reqDepLine, `depends on unknown ${isTask ? 'task' : 'requirement'} ${ref}`);
      if (targets[0] === task.key) file.error(task._reqDepLine, `${task.reqId}: depends on itself`);
      if (ref === task.reqId) continue; // or its tasks would wait for each other
      for (const key of targets) addDep(task, key, isTask ? 'declared' : `requirement ${ref}`);
    }
    for (const ref of task.explicitDeps) {
      const targets = tasks.some(({ key }) => key === ref) ? [ref] : keysOf(ref); // also with "task:" in front
      if (!targets.length) file.error(task._taskLine, `${name}: depends on unknown task ${ref}`);
      if (targets.includes(task.key)) file.error(task._taskLine, `${name}: depends on itself`);
      for (const key of targets) addDep(task, key, 'declared');
    }
  }
}

// Tasks that share files run one after the other: by phase, contract files first, then in the order of PROJECT.md.
function linkSharedFiles(tasks, byKey) {
  // The task and everything that has to be done before it. The loop also visits the keys that it adds.
  const chainOf = (task) => {
    const chain = new Set([task.key]);
    for (const key of chain) byKey.get(key).deps.forEach((dep) => chain.add(dep));
    return chain;
  };
  const sorted = [...tasks].sort((a, b) => a.phase - b.phase || b.touchesContract - a.touchesContract || a.order - b.order);
  for (const [i, later] of sorted.entries()) {
    for (const earlier of sorted.slice(0, i)) {
      const shared = sharedPaths(later.files, earlier.files);
      if (!shared.length || chainOf(later).has(earlier.key) || chainOf(earlier).has(later.key)) continue;
      addDep(later, earlier.key, `shares files with it (${shared.slice(0, 3).join(', ')})`);
    }
  }
}

function checkCycles(byKey, errors) {
  const visited = new Set();
  const visit = (key, path) => {
    if (path.includes(key)) errors.push({ text: `Dependency cycle: ${[...path, key].join(' -> ')}` });
    if (visited.has(key)) return;
    visited.add(key);
    for (const dep of byKey.get(key).deps) visit(dep, [...path, key]);
  };
  for (const key of byKey.keys()) visit(key, []);
}

function checkContracts(hot, tasks, exists, file) {
  const isInTask = (path) => tasks.some((task) => sharedPaths(task.files, [path]).length);
  const missing = hot.filter(({ kind, path }) => kind === 'contract' && !exists(path) && !isInTask(path));
  for (const { path, _line } of missing) file.warn(_line, `Hot contract ${path}: missing on disk and not listed in a task`);
}

// Shares out the tasks that can start now. Each goes to the owner of its area, or to anybody, who has the fewest so far.
function planFirstHour({ team, areas }, integrations, tasks, warnings) {
  const ready = new Map(team.map((member) => [member.login, []]));
  const free = tasks.filter((task) => !task.deps.length && !task.integrations.length);
  for (const task of free.sort((a, b) => a.phase - b.phase || a.order - b.order)) {
    const owners = areas.find((area) => area.name === task.area)?.owners || [];
    const people = owners.length ? [...owners] : [...ready.keys()];
    const [next] = people.sort((a, b) => ready.get(a).length - ready.get(b).length);
    ready.get(next)?.push(task.key);
  }
  return team.map(({ login, name }) => {
    const mine = ready.get(login);
    const prereqs = integrations.filter((it) => sameLogin(it.owner, login)).map((it) => it.key);
    if (mine.length + prereqs.length < 2) {
      const waiting = tasks.filter((task) => task.assigneeHint === login && !mine.includes(task.key));
      const reasons = waiting.flatMap((task) => Object.values(task.depReasons));
      const shared = new Set(reasons.flatMap((reason) => /^shares files with it \((.+)\)$/.exec(reason)?.[1].split(', ') || []));
      warnings.push(`${name}: fewer than two things to start on${shared.size ? `; tasks share ${[...shared].slice(0, 3).join(', ')}` : ''}`);
    }
    return { login, name, ready: mine, prereqs };
  });
}

function planPrereqs(integrations, tasks) {
  return integrations.map((it) => ({
    key: `prereq:${it.key}`, kind: 'prereq', integration: it,
    title: `Prereq: ${it.name} access and secrets${it.track ? ` (${it.track})` : ''}`,
    area: '', phase: 0, files: [], deps: [], integrations: [], assignees: it.owner ? [it.owner] : [],
    unblocks: tasks.filter((task) => task.integrations.includes(it.key)).map((task) => task.key),
  }));
}

function planFinals(tracks, tasks, phase) {
  const deps = tasks.map((task) => task.key);
  const architecture = {
    key: 'final:architecture', kind: 'final', title: 'Final: README architecture diagram',
    goal: 'Add a Mermaid architecture diagram to README.md that shows components, data flow, and external services, '
      + 'built from the code as merged.',
    area: 'docs', phase, files: ['README.md'], deps, integrations: [],
    acceptance: 'README.md has a "## Architecture" section with a Mermaid diagram that renders on GitHub. '
      + 'Every box maps to a real directory or service in the merged code.',
  };
  const sponsors = {
    key: 'final:sponsors', kind: 'final', title: 'Final: Sponsor integration section',
    goal: 'Add a "## Sponsor integrations" section to README.md: for each track, how the sponsor product is integrated, '
      + 'why it was chosen, why it matters for that track\'s judging criteria, and evidence (live or mocked).',
    area: 'docs', phase, files: ['README.md', 'docs/'], deps: [...deps, architecture.key], integrations: [],
    acceptance: 'One subsection per track with files, flow, a small diagram, rationale tied to the judging criteria, and evidence. '
      + 'Every claim matches what runs in the merged code; mocked paths are labeled as mocked.',
  };
  return tracks.length ? [architecture, sponsors] : [architecture];
}

function planLabels(areas, phases) {
  const label = (name, color, description) => ({ name, color, description: description.slice(0, 100) });
  return [
    label('task', '1d76db', 'Unit of work, one PR'),
    label('prereq', 'b60205', 'Phase 0 integration or credential setup'),
    label('blocked', 'e99695', 'Waiting on a dependency or an unverified integration'),
    label('in-progress', 'fbca04', 'Claimed by someone'),
    label('pause', '000000', 'Emergency stop for bots (on a PR, or on the board for everything)'),
    label('verified', '0e8a16', 'Integration passed its verification check'),
    label('needs-human', 'd93f0b', 'Automation gave up; a person must look'),
    label('board', '5319e7', 'The team message board'),
    label('final', '006b75', 'Final-phase documentation task'),
    ...areas.map(({ name, paths }) => label(`area:${name}`, 'c5def5', `Area ${name}${paths.length ? `: ${paths.join(', ')}` : ''}`)),
    ...phases.map(({ num, title }) => label(`phase:${num}`, 'ededed', title)),
  ];
}

function planMilestones(phases, deadlines) {
  return phases.map((phase) => {
    const when = deadlines.find((deadline) => phaseOfDeadline(deadline, phases) === phase)?.when || '';
    const description = [phase.goal, when && `Due ${when}.`].filter(Boolean).join(' ');
    return { title: phase.title, phase: phase.num, description, when, day: when.slice(0, 10) };
  });
}

// Without HACKATHON.md (null) its sections may stand in PROJECT.md, and `hackathonFile` is then the file of the project.
export function buildPlan(projectText, hackathonText, { now = new Date(), exists = () => false, names = {} } = {}) {
  const errors = [];
  const warnings = [];
  const projectFile = openFile(names.project || 'PROJECT.md', projectText, errors, warnings);
  const project = readProject(projectFile);
  const files = [projectFile];
  if (hackathonText != null) files.push(openFile(names.hackathon || 'HACKATHON.md', hackathonText, errors, warnings));
  const hackathonFile = files.at(-1);
  const hackathon = readHackathon(hackathonFile, now);
  if (!hackathonText) hackathon.name = '';
  const { team, areas, hot } = project;
  const { integrations, tracks, deadlines, config } = hackathon;

  checkFiles(files);
  checkReferences(project, hackathon, projectFile, hackathonFile);
  const phases = planPhases(project);
  const finalPhase = phases.at(-1).num;
  checkDeadlines(deadlines, phases, now, hackathonFile);

  const tasks = planTasks(project);
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  checkTasks(tasks, project, integrations, projectFile);
  linkDeclared(tasks, projectFile);
  linkSharedFiles(tasks, byKey);
  checkCycles(byKey, errors);
  checkContracts(hot, tasks, exists, projectFile);
  const start = planFirstHour(project, integrations, tasks, warnings);
  // A line with starter text or the value of a key causes more errors. They are left out, except for those of errorAnyway().
  const isFollowUp = ({ text, line, file }) => file
    && (file.starterLines.has(line) || file.keyLines.includes(line) || holdsStarterText(text));
  if (!areas.some((area) => area.name === 'docs')) areas.push({ name: 'docs', paths: ['README.md', 'docs/'], command: '', owner: '' });
  return {
    project, hackathon, config, team, areas, hot, integrations, tracks, finalPhase,
    labels: planLabels(areas, phases), milestones: planMilestones(phases, deadlines),
    prereqs: planPrereqs(integrations, tasks), tasks, finals: planFinals(tracks, tasks, finalPhase),
    errors: [...new Set(errors.filter((error) => !isFollowUp(error)).map((error) => error.text))],
    warnings: [...new Set(warnings)], start, guesses: files.flatMap((file) => file.guesses),
  };
}
