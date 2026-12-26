// `apply`: reads the plan and the repository, shows what it will do, asks once, and only then creates or updates
// labels, milestones, issues, files and settings. It is safe to run again at any time and after every failure.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { createHash } from 'node:crypto';
import { api, list, graphql, GhError } from './gh.js';
import { taskBody, finalBody, prereqBody, boardBody } from './render.js';
import { generateFiles, writeFiles } from './generate.js';
import {
  git, checkClone, readClone, checkPlanIsCurrent, checkSetupBranch, checkSpelling, wayBack, isOnServer, stagedFiles, pushFiles,
  checkCanAdd, openPullRequest,
} from './push.js';
import { buildProtectionBody, protectionIsWanted } from './protection.js';

const OUR_LABELS = ['board', 'prereq', 'task'];

// Returns everything it found out and did: the command line prints the result from it, nextSteps() what is left to do.
export async function apply(plan, { repo, dir, inputs, yes, only, protect, push, force }) {
  const full = only !== 'tasks';
  checkTarget(plan, repo, dir, full, push);
  const summary = { created: 0, reused: 0, updated: 0, warnings: [] };
  const facts = { plan, repo, dir, full, push, force, protect: full && protect, files: [], summary };
  Object.assign(facts, readGitHub(facts));
  if (full && !facts.setupIsMerged) Object.assign(facts, readOpenWork(facts));
  facts.outsiders = findOutsiders(plan, repo);
  lookAtClone(facts, inputs);
  facts.wanted = wantedIssues(plan, full, (key) => facts.byKey.get(key)?.number);
  facts.byKey = matchIssues(facts);
  facts.missing = facts.wanted.map((item) => item.key).filter((key) => !facts.byKey.has(key));
  facts.changes = facts.wanted.filter((item) => ['create', 'update'].includes(issueAction(facts, item))).length;
  if (full) previewSetup(facts);
  await confirm(facts, yes);
  warnAboutPeople(facts);

  facts.send = (method, route, body) => {
    const answer = api(`repos/${repo}${route}`, { method, body });
    if (method === 'POST') summary.created++;
    else summary.updated++;
    return answer;
  };
  try {
    writeLabels(facts);
    writeMilestones(facts);
    createIssues(facts);
    updateIssues(facts);
    if (full) writeSetup(facts);
    if (facts.protect) writeSettings(facts);
  } catch (e) {
    if (!summary.created && !summary.updated) throw e;
    throw new Error(`${e.message}\nPart of it is already on GitHub. Run the same command again; it goes on where it stopped.`);
  }
  return facts;
}

function checkTarget(plan, repo, dir, full, push) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) throw new Error('apply needs an explicit target: --repo owner/name');
  if (plan.errors.length) throw new Error(`the plan has errors; run npx team-repo-setup plan and fix them first:\n- ${plan.errors.join('\n- ')}`);
  if (!full && push) throw new Error('--only tasks writes no files, so there is nothing to push; leave out --push');
  if (!full) return;
  const origin = originRepo(dir);
  if (!origin) throw new Error(`${dir} is not a git clone with an origin remote; pass --dir <path to your clone of ${repo}>`);
  if (origin.toLowerCase() !== repo.toLowerCase()) throw new Error(`${dir} is a clone of ${origin}, not ${repo}; nothing changed`);
}

// owner/name out of https://host/o/r, ssh://git@host/o/r or git@host:o/r, with or without .git; the host may be an ssh alias.
export function originRepo(dir) {
  const url = (git(dir, ['remote', 'get-url', 'origin']).stdout || '').trim();
  return /^(?:\w+:\/\/[^/]+\/|[^/]+:\/?)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1] || '';
}

// null when GitHub answers with one of these numbers (404: not there, 403: not for you).
function tryRead(route, ...statuses) {
  try {
    return api(route);
  } catch (e) {
    if (e instanceof GhError && statuses.includes(e.status)) return null;
    throw e;
  }
}

function readGitHub({ plan, repo, full, protect }) {
  const settings = api(`repos/${repo}`);
  const branch = settings.default_branch;
  const hasOurLabel = `any(.labels[]; .name | ascii_downcase | IN(${OUR_LABELS.map((name) => `"${name}"`)}))`;
  const fields = '{number,title,body,state,labels,milestone,assignees,author_association,login:.user.login}';
  const labeled = list(`repos/${repo}/issues?state=all`, `.[] | select(.pull_request | not) | select(${hasOurLabel}) | ${fields}`);
  // Anybody can write our hidden key into an issue, and the issue templates of version 0.1.0 set our labels for everybody.
  const issues = labeled.filter((issue) => isFromTeam(plan, issue));
  const workflow = `repos/${repo}/contents/.github/workflows/hack-ci.yml?ref=${encodeURIComponent(branch)}`;
  return {
    settings, branch, labeled, issues,
    labels: list(`repos/${repo}/labels`, '.[] | .name'),
    milestones: list(`repos/${repo}/milestones?state=all`, '.[] | {title,number,due_on,description}'),
    protection: protect ? tryRead(`repos/${repo}${protectionRoute(branch)}`, 403, 404) : null,
    setupIsMerged: full && !!tryRead(workflow, 404),
    secrets: full ? tryRead(`repos/${repo}/actions/secrets?per_page=100`, 403, 404) : null,
  };
}

const protectionRoute = (branch) => `/branches/${encodeURIComponent(branch)}/protection`; // release/2.x

function isFromTeam({ team }, { author_association: role, login }) {
  return ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(role) || team.some((member) => member.login.toLowerCase() === login?.toLowerCase());
}

// What the bots and the agents take over with the merge of a first setup: every open pull request that is ready, and every
// open issue that has our label without being from a plan.
function readOpenWork({ repo, branch, settings, labeled }) {
  const fields = '{number,draft,base:.base.ref,head:.head.ref,from:.head.repo.full_name}';
  const pulls = list(`repos/${repo}/pulls?state=open`, `.[] | ${fields}`)
    .filter((pull) => !pull.draft && pull.base === branch && pull.from === settings.full_name && pull.head !== 'hack-setup');
  const tasks = labeled.filter((issue) => issue.state === 'open' && !issueKey(issue) && !labelNames(issue).includes('board'));
  const numbers = (records) => firstTen(records.map(({ number }) => number).sort((a, b) => a - b).map((number) => `#${number}`));
  return {
    openPulls: pulls.length ? `Open pull requests: ${numbers(pulls)}. After the merge of the setup the bots test, review, fix and `
      + 'merge them. Put the label pause on those that have to wait.' : '',
    openTasks: tasks.length ? `Open issues with the label task or prereq: ${numbers(tasks)}. Agents will take them as work. `
      + 'Take the label off where that is wrong.' : '',
  };
}

function firstTen(names) {
  const more = names.length > 10 ? ` and ${names.length - 10} more` : '';
  return `${names.slice(0, 10).join(', ')}${more}`;
}

// Where the input files are, the branch, and the newest commit of the default branch on the server. --only tasks also works
// without a clone.
function lookAtClone(facts, inputs) {
  const { repo, dir, branch, push } = facts;
  const files = inputs.length > 1 ? inputs : [...inputs, path.join(dir, 'HACKATHON.md')]; // perhaps only the server has one
  facts.inputs = files.map((file) => path.relative(dir, file)).filter((file) => !file.startsWith('../'));
  if (push && facts.inputs.length < files.length) throw new Error('input files must be inside the clone when using --push');
  if (originRepo(dir).toLowerCase() !== repo.toLowerCase()) return;
  Object.assign(facts, push ? checkClone(dir, repo, branch) : readClone(facts));
  if (facts.serverTip) checkPlanIsCurrent({ ...facts, inputs: withLinked(dir, facts.inputs) });
}

// The people of the plan who are no collaborators yet. A login that does not exist stops everything.
function findOutsiders(plan, repo) {
  const logins = [...new Set([...plan.team.map((m) => m.login), ...plan.integrations.map((i) => i.owner)].filter(Boolean))];
  const unknown = logins.filter((login) => !tryRead(`users/${login}`, 404));
  if (unknown.length) throw new Error(`unknown GitHub login(s): ${unknown.map((login) => `@${login}`).join(', ')}; nothing changed`);
  const collaborators = list(`repos/${repo}/collaborators`, '.[] | .login').map((login) => login.toLowerCase());
  return logins.filter((login) => !collaborators.includes(login.toLowerCase()));
}

// Every issue of the plan in the order of creation. body() is called late, because a text names other issues by their number.
function wantedIssues(plan, full, number) {
  const milestone = (phase) => plan.milestones.find((m) => m.phase === phase)?.title;
  const item = (x, body, ...labels) => ({
    key: x.key, title: x.title, assignees: x.assignees || [], milestone: milestone(x.phase), body, labels,
    waitsFor: [...(x.deps || []), ...(x.integrations || []).map((key) => `prereq:${key}`)],
  });
  const place = (t) => [`area:${t.area}`, `phase:${t.phase}`];
  const blocked = (t) => (t.deps.length || t.integrations.length ? ['blocked'] : []);
  return [
    ...(full ? [item({ key: 'board', title: 'Message Board' }, () => boardBody(plan), 'board')] : []),
    ...plan.prereqs.map((p) => item(p, () => prereqBody(plan, p, number), 'prereq', 'phase:0')),
    ...dependenciesFirst(plan.tasks).map((t) => item(t, () => taskBody(plan, t, number), 'task', ...place(t), ...blocked(t))),
    ...plan.finals.map((f) => item(f, () => finalBody(plan, f, number), 'task', 'final', ...place(f), 'blocked')),
  ];
}

function dependenciesFirst(tasks) {
  const ordered = new Set();
  const add = (task) => {
    if (ordered.has(task)) return;
    for (const key of task.deps) add(tasks.find((t) => t.key === key));
    ordered.add(task);
  };
  tasks.forEach(add);
  return [...ordered];
}

// Finds the issue of each planned one. The key of a task is its place in the list, so it changes when a line above comes or goes:
// the title counts more, and the key alone only for a title that has changed. The newest of several comes first.
function matchIssues({ wanted, issues }) {
  const byKey = new Map();
  const free = new Set(issues.filter(issueKey));
  const ways = [
    (item, issue) => item.title === issue.title && item.key === issueKey(issue),
    (item, issue) => item.title === issue.title,
    // In a list, the place of a finished task is free for new work.
    (item, issue) => item.key === issueKey(issue) && (issue.state === 'open' || !/:\d+$/.test(item.key)),
  ];
  for (const fits of ways) {
    for (const item of wanted.filter(({ key }) => !byKey.has(key))) {
      const issue = [...free].find((one) => fits(item, one));
      if (!issue) continue;
      byKey.set(item.key, issue);
      free.delete(issue);
    }
  }
  return byKey;
}

const issueKey = (issue) => /<!-- hack-setup:key=(\S+) -->/.exec(issue.body || '')?.[1];
const storedHash = (issue) => /<!-- hack-setup:hash=([a-f0-9]{12}) -->/.exec(issue.body || '')?.[1];
// In small letters: GitHub takes Task and task for the same label and keeps the spelling that the repository had first.
const labelNames = (issue) => issue.labels.map((label) => label.name.toLowerCase());

// The text without our hash and without what nobody sees: spaces and carriage returns at the end of a line.
function clean(text) {
  return text.replace(/\s*<!-- hack-setup:hash=[a-f0-9]{12} -->\s*$/, '').replace(/[^\S\n]+$/gm, '').trimEnd();
}

// Without the key: it may change while the text stays.
export function issueHash(title, body) {
  const text = clean(`${title}\n${body}`).replace(/<!-- hack-setup:key=\S+ -->/, '');
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

// The hash in the last line tells later whether somebody edited the issue by hand.
export function withHash(title, body) {
  return `${clean(body)}\n<!-- hack-setup:hash=${issueHash(title, body)} -->`;
}

// The issue as the plan wants it. When it exists already, only the labels area: and phase: follow the plan: the others
// belong to the people and the pipeline. The board has no milestone in the plan and keeps the one it has.
function issueRequest({ milestones }, item, old) {
  const isPlanned = (label) => /^(area|phase):/i.test(label);
  const labels = old ? [...old.labels.map((l) => l.name).filter((l) => !isPlanned(l)), ...item.labels.filter(isPlanned)] : item.labels;
  const milestone = item.milestone ? milestones.find((m) => m.title === item.milestone)?.number : old?.milestone?.number;
  return { title: item.title, body: withHash(item.title, item.body()), labels, milestone: milestone ?? null };
}

// 'create', 'update', 'same', or why the issue stays as it is although the plan wants another text.
// 'old': version 0.1.0 stored no hash, so nobody can tell whether the text was edited.
function issueAction(facts, item) {
  const { full, byKey, missing } = facts;
  const old = byKey.get(item.key);
  if (!old) return 'create';
  // --only tasks only creates: the issue may be newer than the plan here. But the text of an issue names what it waits for,
  // and these numbers have to grow with the new issues.
  if (!full && !item.waitsFor.some((key) => missing.includes(key))) return 'same';
  if (!storedHash(old)) return old.state === 'open' ? 'old' : 'same';
  const want = issueRequest(facts, item, old);
  const sameText = storedHash(old) === storedHash(want);
  if (old.state !== 'open') return sameText ? 'same' : 'closed';
  if (storedHash(old) !== issueHash(old.title, old.body)) return sameText ? 'same' : 'edited by hand';
  // A prerequisite has an assignee from the start; a task gets one when somebody claims it.
  const hasOwner = /^(task|final):/.test(item.key) && old.assignees.length > 0;
  if (hasOwner || labelNames(old).includes('in-progress')) return sameText ? 'same' : 'claimed';
  const sameLabels = want.labels.length === old.labels.length
    && want.labels.every((label) => labelNames(old).includes(label.toLowerCase()));
  const sameMilestone = want.milestone === (old.milestone?.number ?? null);
  return sameText && issueKey(old) === item.key && sameLabels && sameMilestone ? 'same' : 'update';
}

async function confirm(facts, yes) {
  console.log(`Repository: ${facts.repo}`);
  console.log(`Issues: ${facts.changes} new or changed`);
  if (facts.full) {
    console.log(`Settings: ${protectionLine(facts)}`);
    console.log(`Push: ${pushLine(facts)}`);
  }
  for (const line of [facts.openPulls, facts.openTasks]) if (line) console.log(line);
  if (yes) return;
  if (!process.stdin.isTTY) throw new Error('apply needs confirmation: show the plan to the user; after their yes run the same command with --yes');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Type ${facts.repo} to continue: `);
  rl.close();
  if (answer.trim().toLowerCase() !== facts.repo.toLowerCase()) throw new Error('confirmation did not match; nothing changed');
}

function protectionLine({ plan, protect, protection, settings, setupIsMerged, branch }) {
  if (!protect) return 'branch protection is not touched (--no-protect)';
  const check = plan.config.requiredCheck;
  const deletion = settings.delete_branch_on_merge ? '' : '; delete branches after a merge';
  if (protectionIsWanted(protection, check)) return `${branch} is protected already${deletion}`;
  const later = setupIsMerged ? '' : ', after the setup pull request is merged';
  return `protect ${branch} (required check ${check}, open conversations block a merge, no force push)${later}${deletion}`;
}

function pushLine({ push, serverTip, upToDate, branch, staged }) {
  if (!push) return 'nothing (no --push)';
  if (upToDate) return 'nothing, the files on the server are up to date';
  const target = serverTip ? 'a pull request from branch hack-setup' : `first commit on ${branch}`;
  return staged.length ? `${target}, with what you have staged: ${firstTen(staged)}` : target;
}

function warnAboutPeople({ repo, outsiders, labeled, issues, summary }) {
  for (const login of outsiders) {
    summary.warnings.push(`@${login} is not a collaborator; invite with: gh api -X PUT repos/${repo}/collaborators/${login}`);
  }
  for (const issue of labeled.filter((one) => one.state === 'open' && !issues.includes(one))) {
    const label = OUR_LABELS.find((name) => labelNames(issue).includes(name));
    const advice = label === 'board' ? 'Take' : 'Agents will take it as work: take';
    summary.warnings.push(`#${issue.number} has the label ${label} but was opened by @${issue.login}, who is not in the team. `
      + `${advice} the label off if nobody of you set it.`);
  }
}

function writeLabels({ plan, labels, send }) {
  const existing = labels.map((name) => name.toLowerCase());
  for (const label of plan.labels) {
    if (!existing.includes(label.name.toLowerCase())) send('POST', '/labels', label);
  }
}

// A milestone that exists is changed only for a deadline of the plan, or to take back the one of an earlier plan: any other text
// or date is from a person, also "Due Friday.". GitHub keeps only the day of a due date, so only the day is compared.
function writeMilestones({ plan, full, milestones, send }) {
  for (const { title, description, day } of plan.milestones) {
    const old = milestones.find((m) => m.title === title);
    const due = day && `${day}T12:00:00Z`;
    if (!old) {
      milestones.push(send('POST', '/milestones', { title, description, due_on: due || undefined }));
      continue;
    }
    const isOurs = full && (day || /(^| )Due \d{4}-\d\d-\d\d\S*\.$/.test(old.description || ''));
    if (isOurs && ((old.description || '') !== description || (old.due_on || '').slice(0, 10) !== day)) {
      send('PATCH', `/milestones/${old.number}`, { description, due_on: due || null });
    }
  }
}

function createIssues(facts) {
  const { wanted, byKey, outsiders, send, summary } = facts;
  for (const item of wanted) {
    if (byKey.has(item.key)) {
      summary.reused++;
      continue;
    }
    const assignees = item.assignees.filter((login) => !outsiders.includes(login));
    const made = send('POST', '/issues', { ...issueRequest(facts, item), assignees });
    byKey.set(item.key, made);
    if (item.key === 'board') pin(made, summary);
  }
}

function pin(issue, summary) {
  try {
    graphql('mutation($id:ID!){pinIssue(input:{issueId:$id}){issue{number}}}', { id: issue.node_id });
  } catch (e) {
    summary.warnings.push(`could not pin the board issue: ${e.message}`);
  }
}

// A second pass, because only now every issue has a number: a prerequisite names the tasks that wait for it.
function updateIssues(facts) {
  const { full, wanted, byKey, issues, send, summary } = facts;
  const withoutHash = [];
  for (const item of wanted) {
    const old = byKey.get(item.key);
    const action = issueAction(facts, item);
    if (action === 'update') {
      send('PATCH', `/issues/${old.number}`, issueRequest(facts, item, old));
    } else if (action === 'old') {
      withoutHash.push(`#${old.number}`);
    } else if (action !== 'same') {
      summary.warnings.push(`changed in PROJECT.md but ${action}: #${old.number} ${old.title}`);
    }
  }
  if (withoutHash.length) {
    const [noun, verb] = withoutHash.length === 1 ? ['issue', 'keeps its'] : ['issues', 'keep their'];
    summary.warnings.push(`${withoutHash.length} ${noun} from hack-setup 0.1.0 ${verb} text: ${withoutHash.join(', ')}`);
  }
  if (!full) return;
  const planned = [...byKey.values()];
  const dropped = issues.filter((issue) => issue.state === 'open' && issueKey(issue) && !planned.includes(issue));
  for (const old of dropped) summary.warnings.push(`no longer in PROJECT.md: #${old.number} ${old.title}`);
}

function generate({ plan, dir, branch, byKey, force }, dryRun) {
  const files = generateFiles(plan, { boardIssue: byKey.get('board')?.number, defaultBranch: branch });
  return writeFiles(dir, files, { dryRun, force }).map((result) => ({ ...result, mode: files.get(result.path)?.mode }));
}

// Git stores only a link itself. So with each name comes the file that it leads to, when that is in the repository too.
function withLinked(dir, names) {
  const root = fs.realpathSync(dir);
  const there = names.map((name) => path.join(dir, name)).filter((file) => fs.existsSync(file));
  const places = there.map((file) => path.relative(root, fs.realpathSync(file))).filter((place) => !place.startsWith('../'));
  // What git ignores can be private, so it stays out. From another clone in here git takes nothing, without a word: that stays
  // out too. In a submodule git names this repository as well: then the file stays in the list, and checkCanAdd stops.
  const isIgnored = (place) => git(root, ['check-ignore', '-q', '--', place]).status === 0;
  const topsOf = (folder) => git(folder, ['rev-parse', '--show-toplevel', '--show-superproject-working-tree']).stdout.split('\n');
  const [here] = topsOf(root); // as git spells it: on a Mac --dir can have other letters
  const isOurs = (place) => !isIgnored(place) && topsOf(path.dirname(path.join(root, place))).includes(here);
  return [...new Set([...names, ...places.filter((place) => names.includes(place) || isOurs(place))])];
}

// The files of the setup commit, and which of them are programs. What is not ours stays out: a conflict, or an unsafe path in
// the manifest.
function setupPaths(dir, files, inputs) {
  const ours = files.filter((f) => !['conflict', 'skip'].includes(f.action));
  return {
    paths: withLinked(dir, [...ours.map((f) => f.path), '.hack/manifest', ...inputs]),
    programs: ours.filter((f) => f.mode === 0o755).map((f) => f.path),
  };
}

// What a full run will do with the files.
function previewSetup(facts) {
  const { dir, push, setupIsMerged, serverTip, byKey, inputs } = facts;
  const files = generate(facts, true);
  checkConflicts(files.filter((f) => f.action === 'conflict'));
  const { paths, programs } = setupPaths(dir, files, inputs);
  // Without a board there is always something to push: .hack/config gets its number.
  const needsPush = !serverTip || !byKey.has('board') || files.some((f) => ['create', 'update', 'delete'].includes(f.action));
  facts.upToDate = !needsPush && isOnServer(dir, serverTip, paths, programs);
  // From here on: can protection work now? A setup that was committed by hand can lack a file, and then no ci turns green. The
  // plan files do not count: ci works without them. With --push an upgrade needs the new protection for its merge, and a first
  // commit goes straight to the default branch.
  facts.setupIsMerged = push ? setupIsMerged || !serverTip
    : setupIsMerged && !needsPush && isOnServer(dir, serverTip, setupPaths(dir, files, []).paths, programs);
  if (!push) return;
  checkCanAdd(dir, paths);
  checkSpelling(dir, paths);
  if (setupIsMerged && !facts.upToDate) checkSetupBranch(facts);
  // What the user has staged goes along with a push, but alone it causes none.
  facts.staged = stagedFiles(dir).filter((file) => !paths.includes(file));
}

// Stops where the setup could not work: with a tools/test of somebody else, ci is green without one test.
function checkConflicts(conflicts) {
  const taken = conflicts.map((f) => f.path).filter((name) => /^(tools|\.hack|\.github\/(hack|workflows))\//.test(name));
  if (taken.length) {
    throw new Error(`the setup needs these names, but your files are there: ${taken.join(', ')}; nothing changed. `
      + 'Move yours away, or run again with --force to replace them');
  }
}

function writeSetup(facts) {
  const { repo, dir, branch, push, serverTip, upToDate, inputs, summary } = facts;
  facts.files = generate(facts, false);
  for (const f of facts.files.filter((x) => x.action === 'conflict')) {
    summary.warnings.push(`${f.path} exists and was not written by hack-setup; left unchanged (use --force to overwrite)`);
  }
  const unsure = facts.files.filter((f) => f.reason === 'no checksum').map((f) => f.path);
  if (unsure.length) {
    summary.warnings.push('version 0.1.0 noted no checksums, so these files were replaced or deleted even if your team had changed them: '
      + `${unsure.join(', ')}. Read the pull request before you merge it`);
  }
  if (!push || upToDate) return;
  const { paths, programs } = setupPaths(dir, facts.files, inputs);
  facts.upToDate = serverTip !== '' && isOnServer(dir, serverTip, paths, programs);
  if (facts.upToDate) return;
  facts.current = pushFiles(dir, branch, paths, programs, facts);
  summary.updated++;
  if (serverTip) facts.prNumber = openPullRequest(repo, branch);
}

// A first setup gets its protection in a second run, after the merge. Later changes and upgrades with --push need only one.
function needsSecondRun({ plan, protect, protection, setupIsMerged }) {
  return protect && !setupIsMerged && !protectionIsWanted(protection, plan.config.requiredCheck);
}

// A missing right or a free plan is no reason to stop: the rest of the setup works without protection.
function writeSettings(facts) {
  const { plan, dir, branch, serverTip, settings, protection, prNumber, send, summary } = facts;
  const { warnings } = summary;
  const check = plan.config.requiredCheck;
  if (!settings.delete_branch_on_merge) {
    try {
      send('PATCH', '', { delete_branch_on_merge: true });
    } catch (e) {
      warnings.push(`could not update repository settings: ${e.message}`);
    }
  }
  const before = /^REQUIRED_CHECK=(.+)$/m.exec(git(dir, ['show', `${serverTip}:.hack/config`]).stdout)?.[1];
  if (before !== check && protection?.required_status_checks?.checks?.some((c) => c.context === before)) {
    warnings.push(`${branch} still requires the check ${before}, and after this change hack-setup no longer reports it: `
      + 'take it off in the branch protection');
  }
  if (needsSecondRun(facts)) {
    warnings.push('protection is switched on when the setup pull request is merged: run the same command again after that');
    return;
  }
  if (protection?.required_pull_request_reviews?.required_approving_review_count > 0) warnings.push('the bot can merge only after a person approved');
  if (protection?.restrictions) warnings.push('branch pushes are restricted by existing protection');
  if (protection?.required_status_checks?.strict) {
    warnings.push('strict branch protection was changed because the merge queue tests each pull request against the current default branch'
      + (prNumber ? '; until the setup pull request is merged, put the label pause on the board issue' : ''));
  }
  if (protectionIsWanted(protection, check)) return;
  try {
    send('PUT', protectionRoute(branch), buildProtectionBody(protection, check));
  } catch (e) {
    if (!(e instanceof GhError && [403, 404].includes(e.status))) throw e;
    warnings.push('branch protection could not be set (needs admin rights; private repositories need a paid plan): '
      + `nobody is blocked from pushing directly to ${branch}. Make the repository public, upgrade the plan, or accept the limitation.`);
  }
}

// Names only what is still to do. Without the right to list the secrets it names every one.
export function nextSteps(facts) {
  const { plan, repo, branch, byKey, push, prNumber, upToDate, current, secrets, openPulls } = facts;
  const { fixer, reviewer, fixSecret } = plan.config;
  const stored = (secrets?.secrets || []).map((secret) => secret.name);
  const again = `npx team-repo-setup apply --repo ${repo}`;
  const steps = ['Next steps:'];
  if (openPulls) steps.push(openPulls);
  if (prNumber) steps.push(`Merge the setup pull request https://github.com/${repo}/pull/${prNumber}.`);
  else if (!push && !upToDate) {
    steps.push(`${branch} does not have the setup as it is here: run \`${again} --push\`, or commit it and open a pull request yourself.`);
  }
  if (current === 'hack-setup') {
    const goBack = upToDate ? 'Go back' : 'After the merge go back';
    const secondRun = needsSecondRun(facts) ? `, then run \`${again} --yes\` again` : '';
    steps.push(`${goBack} to ${branch}: \`${wayBack(branch)}\`${secondRun}.`);
  }
  const hasClaude = stored.includes('CLAUDE_CODE_OAUTH_TOKEN') || stored.includes('ANTHROPIC_API_KEY');
  if ([fixer, reviewer].includes('claude') && !hasClaude) {
    steps.push('Set CLAUDE_CODE_OAUTH_TOKEN: `gh secret set CLAUDE_CODE_OAUTH_TOKEN` (value from `claude setup-token`) or set ANTHROPIC_API_KEY.');
  }
  if (fixer === 'command' && fixSecret && !stored.includes(fixSecret)) steps.push(`Set ${fixSecret}: \`gh secret set ${fixSecret}\`.`);
  for (const name of new Set(plan.integrations.flatMap((it) => it.secrets.map((secret) => secret.name)))) {
    if (!stored.includes(name)) steps.push(`Secret ${name}: run \`tools/task secret ${name}\` (stores it in every listed destination).`);
  }
  steps.push('Everyone: `npx team-repo-setup doctor` then `npx team-repo-setup work -- <agent command>`.');
  if (byKey.has('board')) steps.push(`Message board: issue #${byKey.get('board').number}.`);
  return steps.join('\n');
}
