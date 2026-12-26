// The git side of `apply`: the checks before the question, then branch, commit, push and pull request.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { api, list } from './gh.js';

// For questions: the exit code is the answer.
export function git(dir, args) {
  return spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
}

// For everything that has to work: returns the output or throws what git said.
function run(dir, args) {
  const r = git(dir, args);
  if (r.status !== 0) throw new Error(r.stderr.trim());
  return r.stdout.trim();
}

const isBehind = (dir, commit) => git(dir, ['merge-base', '--is-ancestor', commit, 'HEAD']).status !== 0;

function stop(reason, command) {
  throw new Error(`${reason}; nothing changed. Run: ${command}, then the same command again`);
}

// Without the options git refuses when PROJECT.md is edited here, or when the branch has commits of its own or no upstream.
const pull = (branch) => `git pull --no-rebase --autostash origin ${branch}`;

function findPullRequest(repo) {
  const owner = repo.split('/')[0];
  return list(`repos/${repo}/pulls?state=open&head=${owner}:hack-setup`, '.[] | .number')[0];
}

// The branch we are on, and the newest commit of the default branch on the server. That one is '' when there is none or when
// the server cannot be reached. Once the setup is merged, both are a reason to stop: an old plan would take the issues back.
export function readClone({ dir, repo, branch, setupIsMerged }) {
  const current = git(dir, ['branch', '--show-current']).stdout.trim();
  const { status, stderr } = git(dir, ['fetch', '-q', 'origin', branch]);
  const serverTip = status === 0 ? run(dir, ['rev-parse', 'FETCH_HEAD']) : '';
  if (!setupIsMerged) return { current, serverTip };
  if (!serverTip) {
    const [reason] = stderr.trim().split('\n');
    stop(`git cannot reach origin, so it is not clear whether this plan is the newest: ${reason}`, `git fetch origin ${branch}`);
  }
  checkOpenSetup(dir, repo, current, run(dir, ['ls-remote', 'origin', 'refs/heads/hack-setup']).split('\t')[0]);
  return { current, serverTip };
}

// The same for --push, where '' means that the server is empty. Stops when this clone cannot take the setup commit.
export function checkClone(dir, repo, branch) {
  // The commands that we name can leave conflicts behind, and git starts no branch before each one is added.
  const unmerged = run(dir, ['diff', '--name-only', '--diff-filter=U']).replaceAll('\n', ' ');
  if (unmerged) stop(`a merge is not finished in ${unmerged}: keep what is right there`, `git add ${unmerged}`);
  const current = run(dir, ['branch', '--show-current']);
  const hasCommits = git(dir, ['rev-parse', '--verify', 'HEAD']).status === 0;
  const pushUrl = run(dir, ['remote', 'get-url', '--push', 'origin']);
  const heads = run(dir, ['ls-remote', '--heads', pushUrl]);
  // A first branch without commits may have any name (master, main): pushFiles gives it the right one.
  if (current !== branch && current !== 'hack-setup' && (heads || hasCommits)) {
    stop(`--push requires branch ${branch} or hack-setup; current branch is ${current || 'none (detached HEAD)'}`, `git switch --merge ${branch}`);
  }
  if (!heads) {
    if (hasCommits) stop('remote is empty but local commits already exist', `git push -u origin ${branch}`);
    return { current, serverTip: '' };
  }
  if (git(dir, ['rev-parse', '--verify', `${branch}^{commit}`]).status !== 0) {
    stop(`local ${branch} has no commits`, current === branch ? `git pull origin ${branch}` : `git fetch origin ${branch}:${branch}`);
  }
  run(dir, ['fetch', '-q', 'origin', branch]);
  const serverTip = run(dir, ['rev-parse', 'FETCH_HEAD']);
  const setupTip = /^(\S+)\trefs\/heads\/hack-setup$/m.exec(heads)?.[1];
  if (current === branch) {
    const [ahead, behind] = run(dir, ['rev-list', '--left-right', '--count', `${branch}...${serverTip}`]).split('\t').map(Number);
    if (ahead) stop(`local ${branch} has commits origin lacks`, `git push origin ${branch}`);
    if (behind) stop(`origin/${branch} has commits you do not have`, pull(branch));
  }
  checkOpenSetup(dir, repo, current, setupTip);
  if (current === branch && setupTip) stop('origin/hack-setup exists without an open pull request', 'git push origin --delete hack-setup');
  return { current, serverTip };
}

// While the pull request of a setup is open, the newest plan is on its branch.
function checkOpenSetup(dir, repo, current, setupTip) {
  if (!setupTip) return;
  if (current === 'hack-setup') {
    if (isBehind(dir, setupTip)) stop('origin/hack-setup has commits you do not have', pull('hack-setup'));
    return;
  }
  const number = findPullRequest(repo);
  if (!number) return;
  const hasBranch = git(dir, ['rev-parse', '--verify', 'hack-setup']).status === 0;
  const fetchIt = hasBranch ? '' : 'git fetch origin hack-setup:hack-setup && ';
  stop(`the setup pull request #${number} is still open`, `${fetchIt}git switch --merge hack-setup`);
}

// From hack-setup to the newest default branch. It takes edits that are not committed along.
export const wayBack = (branch) => `git fetch origin ${branch}:${branch} && git switch --merge ${branch}`;

// Stops when an input file changed on the server after this branch left the default branch: with the plan that is here the
// issues would go back to what they said before.
export function checkPlanIsCurrent({ repo, dir, branch, current, serverTip, inputs }) {
  const newer = inputs.filter((file) => {
    const isSameThere = git(dir, ['diff', '--quiet', `HEAD...${serverTip}`, '--', file]).status === 0;
    const there = git(dir, ['rev-parse', '-q', '--verify', `${serverTip}:./${file}`]).stdout;
    return !isSameThere && there !== git(dir, ['hash-object', '--', file]).stdout;
  });
  if (!newer.length) return;
  const isOver = current === 'hack-setup' && !findPullRequest(repo); // its pull request is merged
  stop(`this branch is older than ${newer.join(' and ')} on origin/${branch}`, isOver ? wayBack(branch) : pull(branch));
}

// A squash merge puts the files of hack-setup on the default branch in another commit: a second pull request from
// hack-setup would conflict in every one of them.
export function checkSetupBranch({ repo, dir, branch, current, serverTip }) {
  if (current === 'hack-setup' && isBehind(dir, serverTip) && !findPullRequest(repo)) {
    stop(`the setup pull request is merged, and hack-setup lacks the newest commits of ${branch}`, wayBack(branch));
  }
}

// On a Mac tools/ and Tools/ are the same folder. Git goes on with the name that it finds there, and leaves our files out.
export function checkSpelling(dir, paths) {
  if (git(dir, ['config', '--type=bool', 'core.ignorecase']).stdout.trim() !== 'true') return;
  const withFolders = (file) => file.split('/').map((_, i, names) => names.slice(0, i + 1).join('/'));
  const tops = new Set(paths.map((file) => `:(icase)${withFolders(file)[0]}`));
  const there = run(dir, ['ls-files', '-z', '--others', '--cached', '--', ...tops]).split('\0').flatMap(withFolders);
  const spelling = new Map(there.map((name) => [name.toLowerCase(), name]));
  for (const ours of paths.flatMap(withFolders)) {
    const theirs = spelling.get(ours.toLowerCase()) ?? ours;
    if (theirs === ours) continue;
    const mv = run(dir, ['ls-files', '--', theirs]) ? 'git mv' : 'mv'; // git mv refuses a file that git does not know yet
    stop(`${theirs} and ${ours} are the same on this disk, and git would leave out our files`,
      `${mv} ${theirs} ${theirs}.tmp && ${mv} ${theirs}.tmp ${ours}`);
  }
}

// What the next commit takes, also on a branch without any commit. A moved file counts with its old and its new name,
// and -z keeps names with a space or an umlaut as they are.
export function stagedFiles(dir) {
  return run(dir, ['diff', '--cached', '--name-only', '--no-renames', '-z']).split('\0').filter(Boolean);
}

// True when the default branch on the server has all these files as they are here, or had them after this branch left it: then
// the setup is merged, and somebody else has changed one of them since. The mark of a program is read from the commit, because
// git does not compare it on a disk that has none.
export function isOnServer(dir, serverTip, paths, programs) {
  const later = git(dir, ['rev-list', '--first-parent', `HEAD..${serverTip}`]).stdout.split('\n').filter(Boolean);
  return [serverTip, ...later].some((commit) => {
    const there = run(dir, ['ls-tree', '-z', commit, '--', ...paths]).split('\0');
    const modes = new Map(there.map((line) => [line.split('\t')[1], line.slice(0, 6)]));
    const isNew = paths.some((p) => !modes.has(p) && fs.existsSync(path.join(dir, p)));
    const canRun = programs.every((p) => modes.get(p) === '100755');
    return !isNew && canRun && git(dir, ['diff', '--quiet', commit, '--', ...paths]).status === 0;
  });
}

// Git takes no file out of a submodule, for example. That has to be said before the first issue is created, not after it.
export function checkCanAdd(dir, paths) {
  run(dir, ['add', '--dry-run', '--ignore-missing', '-f', '--', ...paths]);
}

// Commits these files and what the user has staged, and pushes the branch hack-setup. An empty repository gets the commit
// on its default branch. Returns the branch, which is then the one we are on.
export function pushFiles(dir, branch, paths, programs, { current, serverTip }) {
  if (!serverTip) run(dir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  else if (current === branch) startSetupBranch(dir);
  // A deleted file that was never committed is unknown to git, and naming it is an error.
  const tracked = run(dir, ['ls-files', '-z', '--', ...paths]).split('\0');
  const known = paths.filter((p) => tracked.includes(p) || fs.existsSync(path.join(dir, p)));
  run(dir, ['add', '-A', '-f', '--', ...known]); // -f: GitHub's own .gitignore for Python ignores lib/ and MANIFEST
  run(dir, ['update-index', '--chmod=+x', '--', ...programs]); // not every disk can mark a file as a program
  if (stagedFiles(dir).length) run(dir, ['commit', '-m', 'chore: set up hack-setup']);
  const target = serverTip ? 'hack-setup' : branch;
  const { status, stderr } = git(dir, ['push', '-u', 'origin', `${target}:${target}`]);
  const help = stderr.includes('`workflow` scope') ? '\nRun: gh auth refresh -h github.com -s workflow, then the same command again' : '';
  if (status !== 0) throw new Error(`${stderr.trim()}${help}`);
  return target;
}

// Returns the number of the setup pull request: of the open one, or of a new one.
export function openPullRequest(repo, branch) {
  const request = { title: 'Set up hack-setup', head: 'hack-setup', base: branch, body: 'Set up the team repository with hack-setup.' };
  return findPullRequest(repo) || api(`repos/${repo}/pulls`, { method: 'POST', body: request }).number;
}

// Starts hack-setup from here. An older branch of that name with commits of its own keeps them under another name.
function startSetupBranch(dir) {
  if (git(dir, ['merge-base', '--is-ancestor', 'hack-setup', 'HEAD']).status === 1) {
    const renamed = `hack-setup-${run(dir, ['rev-parse', '--short=7', 'hack-setup'])}`;
    run(dir, ['branch', '-m', 'hack-setup', renamed]);
    console.log(`renamed existing hack-setup to ${renamed}; nothing was lost`);
  }
  run(dir, ['checkout', '-B', 'hack-setup']);
}
