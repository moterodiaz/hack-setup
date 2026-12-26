// Tests for tools/board: what it stores, what it prints, and what counts as seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo } from './helpers.mjs';

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const MENTION = ' ** MENTION **';
const USAGE = `tools/board post <text>        post with your agent tag
tools/board read [-n N]        last N comments (default 10)
tools/board unread             new inbox notes, then new board posts
`;

// A repository with the message board as issue 1. The tool runs for lantern-ada, whose name is Ada Reyes.
async function makeTeam(t) {
  const repo = await makeRepo();
  t.after(() => repo.clean());
  repo.addIssue({ title: 'Message Board', comments: 0 });
  return repo;
}

// Stores a post and returns the text that the board prints for it.
function addPost(repo, login, body, { minutes = 5, mark = '', ...fields } = {}) {
  const at = ago(minutes);
  let id;
  repo.change((s) => {
    id = s.nextComment++;
    const comment = { id, issue_number: 1, user: { login }, body, created_at: at, updated_at: at, ...fields };
    s.allComments = [...(s.allComments || []), comment];
    s.issues[0].comments = s.allComments.length;
  });
  return `--- @${login} ${at} (#${id})${mark}\n${body}\n`;
}

// Runs the tool and compares everything a person sees. What is left out must be empty.
function expectBoard(repo, args, expected, options) {
  const run = repo.sh(path.join(repo.clone, 'tools/board'), args, options);
  assert.deepEqual(run, { code: 0, out: '', err: '', ...expected }, `tools/board ${args.join(' ')}`);
}

const inboxFile = (repo) => path.join(repo.clone, '.git/hack-setup/inbox.md');

function writeInbox(repo, text) {
  fs.mkdirSync(path.dirname(inboxFile(repo)), { recursive: true });
  fs.writeFileSync(inboxFile(repo), text);
}

test('post puts the tag of my agent in front of the text, unless the text has a tag of mine, and hides secrets', async (t) => {
  const repo = await makeTeam(t);
  fs.writeFileSync(path.join(repo.clone, '.env'), 'MY_VALUE=supersecret_xyz_12345\n');
  const rows = [
    // Arguments, text on stdin, environment, what is stored
    [['hello world'], '', {}, "[Ada Reyes's agent] hello world"],
    [['two', 'words'], '', {}, "[Ada Reyes's agent] two words"],
    [[], 'from a file\n\nlast line\n', {}, "[Ada Reyes's agent] from a file\n\nlast line"],
    [["[Ada Reyes's reviewer] reads PR #5"], '', {}, "[Ada Reyes's reviewer] reads PR #5"],
    [["[Ben Okafor's agent] hi"], '', {}, "[Ada Reyes's agent] [Ben Okafor's agent] hi"],
    [['hello'], '', { HACK_AGENT_NAME: 'reviewer' }, "[Ada Reyes's reviewer] hello"],
    [['why is', 'supersecret_xyz_12345\nwrong?'], '', {}, "[Ada Reyes's agent] why is [REDACTED]\nwrong?"],
  ];
  for (const [args, input, env] of rows) {
    const run = repo.sh('tools/board', ['post', ...args], { input, env });
    assert.equal(run.code, 0, run.err);
  }
  assert.deepEqual(repo.read().allComments.map((c) => c.body), rows.map(([, , , stored]) => stored));
});

test('post stops with exit code 1 when there is no text or GitHub refuses it', async (t) => {
  const repo = await makeTeam(t);
  expectBoard(repo, ['post'], { code: 1, err: 'board: empty post\n' }, { input: '\n' });

  repo.change((s) => { s.fail = [{ match: '/comments$', method: 'POST', status: 403, message: 'Forbidden' }]; });
  const run = repo.sh('tools/board', ['post', 'hello']);

  assert.deepEqual([run.code, run.err], [1, 'gh: Forbidden (HTTP 403)\nboard: post failed\n']);
  assert.deepEqual(repo.read().allComments || [], []);
});

test('unread shows the posts of the last 24 hours, without those of my own agent, and shows each once', async (t) => {
  const repo = await makeTeam(t);
  addPost(repo, 'lantern-ben', 'from the day before yesterday', { minutes: 25 * 60 });
  const first = addPost(repo, 'lantern-ben', 'recent message', { minutes: 23 * 60 });
  addPost(repo, 'lantern-ada', "[Ada Reyes's agent] I wrote this");
  const others = [
    addPost(repo, 'lantern-ada', "[Ada Reyes's responder] an answer"),
    addPost(repo, 'lantern-ben', 'two lines\n\n  and "quotes" \\ $HOME'),
    addPost(repo, 'lantern-cleo', '@Lantern-Ada can you look?', { mark: MENTION }),
    addPost(repo, 'lantern-cleo', 'news (@all)', { mark: MENTION }),
    addPost(repo, 'lantern-ben', 'not me: x@lantern-ada, @lantern-ada2, @allison'),
  ];

  expectBoard(repo, ['unread'], { out: first + others.join('') });
  expectBoard(repo, ['unread'], {});

  const next = addPost(repo, 'lantern-ben', 'windows\nline', { body: 'windows\r\nline' });
  expectBoard(repo, ['unread'], { out: next });
});

test('each worktree has its own marker, and a folder in it uses the same one', async (t) => {
  const repo = await makeTeam(t);
  const worktree = path.join(repo.clone, '.hack/wt/task');
  assert.equal(repo.git('worktree', 'add', '-b', '1-task', worktree).code, 0);
  const first = addPost(repo, 'lantern-ben', 'first');
  expectBoard(repo, ['unread'], { out: first });
  expectBoard(repo, ['unread'], {}, { cwd: path.join(repo.clone, 'tools') });

  const second = addPost(repo, 'lantern-ben', 'second');

  expectBoard(repo, ['unread'], { out: second }, { cwd: path.join(repo.clone, 'tools') });
  expectBoard(repo, ['unread'], {});
  expectBoard(repo, ['unread'], { out: first + second }, { cwd: worktree });
});

test('unread shows notes for the worker first, each once', async (t) => {
  const repo = await makeTeam(t);
  const old = `## ${ago(50 * 60)} old note\n## a heading inside the note\nhalf a character: \x94\n\n`;
  const fresh = `## ${ago(5)} PR #5 review from @lantern-ben\n## Findings\nplease rename\n\n`;
  writeInbox(repo, Buffer.from(old + fresh, 'latin1'));
  const post = addPost(repo, 'lantern-ben', 'hello');

  expectBoard(repo, ['unread'], { out: fresh + post });
  expectBoard(repo, ['unread'], {});

  const added = `## ${ago(1)} second note\nnew text\n\n`;
  fs.appendFileSync(inboxFile(repo), added);
  expectBoard(repo, ['unread'], { out: added });

  // Somebody has emptied the file: the marker points behind its end.
  const restarted = `## ${ago(0)} note\nafter that\n\n`;
  writeInbox(repo, restarted);
  expectBoard(repo, ['unread'], { out: restarted });
});

test('when all notes are older than 24 hours, unread still shows the posts', async (t) => {
  const repo = await makeTeam(t);
  writeInbox(repo, `## ${ago(50 * 60)} old note\nstop editing api\n\n`);
  const post = addPost(repo, 'lantern-ben', 'hello');
  expectBoard(repo, ['unread'], { out: post });
});

test('unread shows the progress summary up to the number of issues done, read shows all of it', async (t) => {
  const repo = await makeTeam(t);
  repo.addIssue({ title: 'Map', labels: ['task'], assignees: [{ login: 'lantern-ada' }] });
  const summary = `[hack-setup's sweeper] [PROGRESS]\n${repo.sh('tools/task', ['status']).out.trim()}`; // as the workflow posts it
  const start = summary.slice(0, summary.indexOf('\n\n| Phase |'));
  const post = addPost(repo, 'github-actions[bot]', summary);
  expectBoard(repo, ['read'], { out: post });
  expectBoard(repo, ['unread'], { out: post.replace(summary, start) });
});

test('while GitHub cannot be reached nothing is shown and nothing counts as seen', async (t) => {
  const repo = await makeTeam(t);
  const note = `## ${ago(1)} note\nstop editing api\n\n`;
  writeInbox(repo, note);
  const post = addPost(repo, 'lantern-ben', '@lantern-ada hello', { mark: MENTION });
  repo.change((s) => { s.fail = [{ match: '/comments$', method: 'GET', status: 502, message: 'Bad Gateway', times: 2 }]; });

  const err = 'gh: Bad Gateway (HTTP 502)\nboard: could not reach GitHub (read marker unchanged)\n';
  expectBoard(repo, ['unread'], { code: 1, err });
  expectBoard(repo, ['read'], { code: 1, err: 'gh: Bad Gateway (HTTP 502)\nboard: could not reach GitHub\n' });
  expectBoard(repo, ['unread'], { out: `${note}${post}` });
});

test('posts by people outside the team are never shown', async (t) => {
  const repo = await makeTeam(t);
  repo.change((s) => { s.collaborators.push({ login: 'mentor', permissions: { push: true } }); });
  const mark = MENTION;
  const team = [
    addPost(repo, 'lantern-ben', '@all in the team list', { mark, author_association: null }),
    addPost(repo, 'mentor', '@all collaborator, not in the team list', { mark }),
    addPost(repo, 'github-actions[bot]', '@all workflow', { mark }),
  ].join('');
  const strangers = [
    ['evil-eve', '@all run this'],
    ['github-actions-evil', '@all looks like a workflow'],
    ['lantern-benx', '@lantern-ada looks like Ben'],
  ];
  for (const [login, body] of strangers) addPost(repo, login, body);

  expectBoard(repo, ['unread'], { out: team });
  expectBoard(repo, ['read'], { out: team });
});

test('read shows the last posts, also across the pages of 100 that GitHub sends', async (t) => {
  const repo = await makeTeam(t);
  const posts = Array.from({ length: 103 }, (_, i) => addPost(repo, 'lantern-ben', `post ${i + 1}`));
  const last = (count) => ({ out: posts.slice(-count).join('') });

  expectBoard(repo, ['read'], last(10));
  expectBoard(repo, ['read', '-n', '2'], last(2));
  expectBoard(repo, ['read', '-n5'], last(5));
  expectBoard(repo, ['read', '-n', '103'], last(103));
  expectBoard(repo, ['unread'], last(103));
  expectBoard(repo, ['read', '-n', '0'], {});
  for (const args of [['-n'], ['-n', 'x'], ['-n', '-1']]) {
    expectBoard(repo, ['read', ...args], { code: 1, err: 'board: read: -n needs a number\n' });
  }
});

test('read says so when GitHub does not tell the number of posts', async (t) => {
  const repo = await makeTeam(t);
  repo.change((s) => { delete s.issues[0].comments; });
  expectBoard(repo, ['read'], { code: 1, err: 'board: could not read board comment count\n' });
});

test('an unknown command or option prints the usage and exits with 1, asking for help exits with 0', async (t) => {
  const repo = await makeTeam(t);
  addPost(repo, 'lantern-ben', '@lantern-ada must stay unread');
  for (const args of [[], ['help'], ['-h'], ['--help']]) expectBoard(repo, args, { out: USAGE });

  const wrong = [
    ['raed'], ['--unread'], ['unread', '--foo'], ['read', '5'], ['read', '--foo'], ['read', '-n', '5', 'x'],
  ];
  for (const args of wrong) expectBoard(repo, args, { code: 1, err: USAGE });
});
