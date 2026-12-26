// What the tests start from: a repository generated from examples/, a real bare git repository as its remote, and the
// pretend GitHub of test/stub/gh first on the PATH.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPlan } from '../lib/model.js';
import { generateFiles, writeFiles } from '../lib/generate.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUB_DIR = path.join(root, 'test/stub');
const PATH = [STUB_DIR, path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/local/bin', '/usr/sbin'].join(path.delimiter);
const NAME = 'acme/pantry';
const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

export function run(cmd, args = [], { cwd, env = process.env, input } = {}) {
  const { status, stdout, stderr, error } = spawnSync(cmd, args, { cwd, env, input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { code: status ?? 1, out: stdout || '', err: stderr || error?.message || '' };
}

export function runAsync(cmd, args = [], { cwd, env = process.env, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env });
    let out = '';
    let err = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { err += data; });
    child.on('error', (error) => resolve({ code: 1, out, err: error.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, out, err }));
    child.stdin.end(input);
  });
}

function writeAll(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

// How one person works: in a clone, with a login on GitHub.
function person(clone, env) {
  const options = ({ cwd = clone, env: more, input } = {}) => ({ cwd, env: { ...env, ...more }, input });
  return {
    clone,
    env,
    sh: (script, args, extra) => run(script, args, options(extra)),
    shAsync: (script, args, extra) => runAsync(script, args, options(extra)),
    git: (...args) => run('git', args, options()),
  };
}

export async function makeRepo({ project, hackathon, files = {}, state = {}, login = 'lantern-ada', space = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hack-setup-'));
  const clone = path.join(dir, space ? 'clone with space' : 'clone');
  const bare = path.join(dir, space ? 'origin .git' : 'origin.git');
  const stateFile = path.join(dir, 'state.json');
  const example = (name) => fs.readFileSync(path.join(root, 'examples', name), 'utf8');
  const plan = buildPlan(project || example('PROJECT.md'), hackathon || example('HACKATHON.md'));
  const main = 'main';

  // Git reads this file and nothing else, so no key, hook or template of the person who runs the tests gets in.
  // sshCommand leads git@github.com to the bare repository.
  const config = path.join(dir, 'home', '.gitconfig');
  writeAll(dir, { 'home/.gitconfig': [
    '[user]', 'name = test', 'email = test@example.invalid',
    '[init]', 'defaultBranch = main',
    '[core]', `sshCommand = '${path.join(STUB_DIR, 'ssh')}' '${bare}'`,
    '[ssh]', 'variant = simple', '',
  ].join('\n') });
  // C.UTF-8 as in a terminal. There sed, awk, sort and tr of macOS stop at a broken character; without a language they go on.
  const env = { PATH, HOME: path.dirname(config), LC_ALL: 'C.UTF-8', GH_TOKEN: 'stub-token', STUB_GH_STATE: stateFile,
    STUB_GH_LOGIN: login, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };

  function git(where, ...args) {
    const { code, out, err } = run('git', ['-C', where, ...args], { env });
    if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`);
    return out.trim();
  }

  function setLogin(where, name) {
    git(where, 'config', 'user.name', name);
    git(where, 'config', 'user.email', `${name}@example.invalid`);
  }

  git(dir, 'init', '--bare', bare);
  git(dir, 'init', '-b', main, clone);
  setLogin(clone, login);
  writeFiles(clone, generateFiles(plan));
  writeAll(clone, files);
  git(clone, 'add', '.');
  git(clone, 'commit', '-m', 'fixture');
  git(clone, 'remote', 'add', 'origin', `git@github.com:${NAME}.git`);
  git(clone, 'push', '-u', 'origin', main);

  const read = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const write = (memory) => fs.writeFileSync(stateFile, JSON.stringify(memory, null, 2));
  write({
    repo: { full_name: NAME, default_branch: main },
    user: { login },
    collaborators: [{ login, permissions: { admin: true, push: true, pull: true } }],
    nextIssue: 1,
    nextComment: 1,
    gitDir: bare,
    ...state,
  });

  // Changes the memory of the pretend GitHub and gives back what fn returns.
  function change(fn) {
    const memory = read();
    const result = fn(memory);
    write(memory);
    return result;
  }

  return {
    ...person(clone, env),
    dir,
    bare,
    plan,
    read,
    change,

    addIssue: (fields) => change((memory) => {
      const issue = { number: memory.nextIssue++, state: 'open', user: { login }, labels: [], assignees: [],
        created_at: now(), updated_at: now(), ...fields };
      (memory.issues ??= []).push(issue);
      return issue;
    }),

    // Commits the files on a new branch, pushes it and opens a pull request.
    addPull: (fields = {}) => change((memory) => {
      const { branch, files: changes, title = 'Fixture PR', body = '', author = login, draft = false, ...rest } = fields;
      const number = memory.nextIssue++;
      const ref = branch || `pr-${number}`;
      git(clone, 'checkout', '-b', ref);
      if (changes) {
        writeAll(clone, changes);
        git(clone, 'add', '.');
      }
      git(clone, 'commit', '--allow-empty', '-m', title);
      git(clone, 'push', 'origin', ref);
      const head = { ref, sha: git(clone, 'rev-parse', 'HEAD'), repo: { full_name: NAME } };
      git(clone, 'checkout', main);
      const pull = { number, title, body, state: 'open', draft, author: { login: author }, user: { login: author }, head,
        base: { ref: main, sha: git(bare, 'rev-parse', main) }, merged: false, merge_commit_sha: null, merged_at: null, mergeable: null,
        labels: [], reviews: [], reviewComments: [], threads: [], created_at: now(), updated_at: now(), ...rest };
      (memory.pulls ??= []).push(pull);
      return pull;
    }),

    // A teammate with a clone and a login of their own.
    second(other) {
      const theirs = path.join(dir, `clone-${other}`);
      git(dir, 'clone', `git@github.com:${NAME}.git`, theirs);
      setLogin(theirs, other);
      return person(theirs, { ...env, STUB_GH_LOGIN: other });
    },

    clean: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
