// The shell library that every script loads, and tools/test. Both run in /bin/bash, which is bash 3.2 on macOS.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './helpers.mjs';
import { pathsOverlap } from '../lib/model.js';

const TOOLS = fileURLToPath(new URL('../templates/repo/tools', import.meta.url));
const HIDDEN = '[REDACTED]';

// A repository with the tools and these files, in a directory with a space. Its PATH has bin/ and the commands of the system,
// and its language is that of a terminal, in which the tools of macOS stop at a broken character.
function fixture(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hack common '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'clone');
  const env = { HOME: dir, PATH: `${dir}/bin:/usr/bin:/bin`, LC_ALL: 'C.UTF-8', HACK_STATE_DIR: `${dir}/state`,
    GIT_CONFIG_NOSYSTEM: '1' };
  const start = (cmd, args, { env: more, input = '', cwd = root } = {}) => run(cmd, args, { cwd, env: { ...env, ...more }, input });
  const repo = {
    dir,
    root,
    git(...args) {
      const { code, err } = start('git', args);
      assert.equal(code, 0, err);
    },
    put(name, text, mode = 0o644) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text, { mode });
    },
    command: (name, script) => repo.put(`../bin/${name}`, `#!/bin/bash\n${script}\n`, 0o755),
    lib: (script, options) => start('/bin/bash', ['-c', `. tools/lib/hack-common.sh; ${script}`], options),
    test: (args, options) => start('/bin/bash', [path.join(root, 'tools/test'), ...args], options),
  };
  fs.cpSync(TOOLS, path.join(root, 'tools'), { recursive: true });
  repo.put('../.gitconfig', '[user]\nname = test\nemail = test@example.invalid\n');
  for (const [name, text] of Object.entries(files)) repo.put(name, text);
  repo.git('init', '-q', '-b', 'main');
  repo.git('add', '.');
  repo.git('commit', '-qm', 'fixture');
  return repo;
}

// Runs a script once per row, all in one shell. A row holds $a, $b and what the script prints for them.
function check(repo, script, rows, env) {
  const input = rows.map((row) => `${row.slice(0, -1).join('\x1f')}\n`).join('');
  const { out, err } = repo.lib(`while IFS="$HK_US" read -r a b; do ${script}; done`, { env, input });
  const answers = out.split('\n');
  assert.deepEqual(rows.map((row, i) => [...row.slice(0, -1), answers[i]]), rows, err);
}

// A `gh api ... --jq PROGRAM` that has this answer from GitHub.
function answer(repo, data) {
  repo.put('../gh.json', JSON.stringify(data));
  repo.command('gh', 'for last; do :; done; jq -r "$last" "$HOME/gh.json"');
}

test('hk_cfg asks the environment, this clone, .hack/config, the default; an empty value counts as not set', (t) => {
  const repo = fixture(t, { '.hack/config': 'A=repo\nB=repo\nC=repo\nD=\nEE=other\nF=x=y z\n', '../state/config': 'A=clone\nB=clone\nC=\n' });
  check(repo, 'hk_cfg "$a" default; echo', [
    ['A', 'environment'], ['B', 'clone'], ['C', 'repo'], ['D', 'default'], ['E', 'default'], ['F', 'x=y z'],
  ], { HACK_A: 'environment', HACK_B: '' });
});

test('what a clone remembers is shared by its worktrees', (t) => {
  const repo = fixture(t);
  repo.git('worktree', 'add', '-q', '--detach', '../second tree');
  for (const cwd of [repo.root, path.join(repo.dir, 'second tree')]) {
    assert.equal(repo.lib('echo "$HK_STATE"', { cwd, env: { HACK_STATE_DIR: '' } }).out, `${repo.root}/.git/hack-setup\n`);
  }
});

test('hk_repo understands every form of a remote and nothing else', (t) => {
  const repo = fixture(t);
  check(repo, 'git config remote.origin.url "$a"; echo "$(hk_repo)"', [
    ['git@github.com:acme/pantry.git', 'acme/pantry'], ['https://github.com/acme/pantry', 'acme/pantry'],
    ['https://name:word@github.com/acme/pan.try.git', 'acme/pan.try'], ['ssh://git@github.com:22/acme/pantry/', 'acme/pantry'],
    ['work:acme/pantry.git', 'acme/pantry'], ['org-123@github.com:/acme/pantry', 'acme/pantry'],
    ['https://example.com/a/b/c.git', ''], ['https://github.com/acme', ''], ['/srv/acme/pantry.git', ''],
  ]);
  assert.equal(repo.lib('hk_repo', { env: { HACK_REPO: 'a/b', GITHUB_REPOSITORY: 'c/d' } }).out, 'a/b\n');
  assert.equal(repo.lib('hk_repo', { env: { GITHUB_REPOSITORY: 'c/d' } }).out, 'c/d\n');
  assert.deepEqual(repo.lib('hk_repo', { env: { HACK_REPO: 'a b/c' } }), { code: 1, out: '', err: '' });
});

test('hk_me saves the login that GitHub gives, but not an error', (t) => {
  const repo = fixture(t);
  repo.command('gh', `echo '{"message":"Bad credentials"}'; exit 1`);
  assert.deepEqual(repo.lib('hk_me'), { code: 1, out: '', err: '' });
  repo.command('gh', 'echo mossy-otter');
  assert.equal(repo.lib('hk_me').out, 'mossy-otter\n');
  repo.command('gh', 'echo somebody-else');
  assert.equal(repo.lib('hk_me').out, 'mossy-otter\n');
  assert.equal(repo.lib('hk_me', { env: { HACK_LOGIN: 'cleo' } }).out, 'cleo\n');
});

test('people: names, logins and whose word counts', (t) => {
  const repo = fixture(t, { '.hack/team.tsv': '# login\tname\nmossy-otter\tMo\nLantern-Ben\t\n\tnobody\n' });
  check(repo, 'hk_tag "$a" $b; echo', [
    ['MOSSY-otter', '', "[Mo's agent]"], ['lantern-ben', '', "[lantern-ben's agent]"], ['cleo', 'sweeper', "[cleo's sweeper]"],
  ]);
  check(repo, 'hk_valid_login "$a" && echo yes || echo no', [
    ['mossy-otter', 'yes'], ['app[bot]', 'yes'], ['app[bots]', 'no'], ['two words', 'no'], ['-x', 'no'], ['', 'no'],
  ]);
  const trusted = 'hk_trusted "$a" "$b" && echo yes || echo no';
  check(repo, trusted, [
    ['GitHub-Actions[bot]', '', 'yes'], ['github-actions', '', 'no'], ['', '', 'no'], ['stranger', 'OWNER', 'yes'],
    ['stranger', 'COLLABORATOR', 'yes'], ['stranger', 'MEMBER', 'no'], ['stranger', 'NONE', 'no'], ['Mossy-Otter', 'NONE', 'yes'],
    ['lantern-ben', '', 'yes'], ['helper[bot]', 'NONE', 'yes'], ['helper', 'NONE', 'no'],
  ], { HACK_REVIEWER_LOGIN: 'Helper[bot]' });
  check(repo, trusted, [['helper[bot]', '', 'no'], ['helper', '', 'no']], { HACK_REVIEWER_LOGIN: 'helper' });
});

test('tables lose their comments, and an empty column keeps its place', (t) => {
  const repo = fixture(t, {
    '.hack/areas.tsv': '# area\tpaths\nweb\tweb/\tnpm test\tmossy-otter lantern-ben\n\n  # note\napi\tapi/\t\tlantern-ben\n',
    '.hack/hot.tsv': '# path\nshared/\tcontract\npackage.json\thot\n',
  });
  assert.equal(repo.lib('hk_tsv .hack/areas.tsv | tr "$HK_US" "|"; hk_tsv .hack/none.tsv; hk_hot_paths').out,
    'web|web/|npm test|mossy-otter lantern-ben\napi|api/||lantern-ben\nshared/ package.json ');
  check(repo, 'echo "$(hk_area_command "$a"), $(hk_area_owner "$a")"', [
    ['web', 'npm test, mossy-otter lantern-ben'], ['api', ', lantern-ben'], ['none', ', '],
  ]);
  check(repo, 'hk_has_label "$a" "$b" && echo yes || echo no', [
    ['pause,web', 'web', 'yes'], ['pause,web', 'pause', 'yes'], ['no-pause,paused', 'pause', 'no'], ['', 'pause', 'no'], ['web', '*', 'no'],
  ]);
});

test('issue rows hold the sections of the body, and what an issue waits for', (t) => {
  const repo = fixture(t);
  const issue = (number, body, more) => ({ number, state: 'open', labels: [], assignees: [], title: `Task ${number}`, body, ...more });
  const hidden = (key) => `<!-- hack-setup:key=${key} -->`;
  const verified = [{ name: 'prereq' }, { name: 'verified' }];
  const text = '## Requirement\nREQ-1: Map\n\n## Files\n- `web/map.ts` new\n* api/x.py\n- none\n\n## Depends on\n- #2, #3\n\n'
    + `## Integrations\n- maps\n- mail\n- sms\n${hidden('REQ-1:1')}`;
  const more = { title: 'A\tb\nc', updated_at: '2026-01-02T03:04:05Z',
    labels: ['task', { name: 'area:web' }, { name: 'phase:2' }], assignees: [{ login: 'ann' }, { login: 'ben' }] };
  answer(repo, [
    issue(1, text, more),
    issue(2, null, { state: 'closed' }),
    issue(3, 'no sections', { pull_request: { url: 'x' } }),
    issue(4, `## Requirement\n\n## Files\n- none\n${hidden('prereq:maps')}`, { state: 'closed', labels: verified }),
    issue(5, hidden('prereq:mail'), { labels: verified }),
    issue(6, text.replaceAll('\n', '\r\n'), more), // written in the browser
    issue(7, hidden('board'), { labels: [{ name: 'Board' }] }), // the repository had this label before
    issue(8, hidden('prereq:maps')), // from a stranger, who cannot set a label; task 1 does not wait for it
  ]);
  const { out } = repo.lib('REPO=acme/pantry; hk_fetch_issues rows; hk_annotate rows');
  const row = 'open|task,area:web,phase:2|ann,ben|web|2|REQ-1|web/map.ts api/x.py|2 3|maps mail sms|REQ-1:1|A b c|2026-01-02T03:04:05Z'
    + '|0|waits on #3; integration mail not verified (prereq #5); integration sms has no prereq issue';
  assert.deepEqual(out.replaceAll('\x1f', '|').split('\n'), [
    `1|${row}`,
    '2|closed||||99||||||Task 2||1|',
    '4|closed|prereq,verified|||99|||||prereq:maps|Task 4||1|',
    '5|open|prereq,verified|||99|||||prereq:mail|Task 5||1|',
    `6|${row}`,
    '7|open|board|||99|||||board|Task 7||1|',
    '8|open||||99||||||Task 8||1|', '',
  ]);
});

test('closing words count as on GitHub; without one the branch 12-map closes issue 12', (t) => {
  const repo = fixture(t);
  check(repo, 'set -eo pipefail; numbers="$(printf "%b" "$a" | hk_closes)"; echo $numbers', [
    ['Closes #12 and closes #12', '12'], ['fixes #3, RESOLVED: #4', '3 4'], ['text\\r\\nFixed #9\\r\\n', '9'],
    ['encloses #5, prefix #6, closes other/repo#7, #8', ''], ['', ''],
  ]);
  const pull = (number, ref, body, more) => ({ number, title: 'T', user: { login: 'ann' }, draft: false, labels: [], body,
    head: { ref, sha: 'abc', repo: { full_name: 'acme/pantry' } }, ...more });
  answer(repo, [
    pull(1, '12-map', 'Closes #20, fixes: #3 and closes #20'),
    pull(2, '12-map', null),
    pull(3, 'map', 'discloses #4, closes other/repo#5', { title: 'A\tb', draft: true, labels: [{ name: 'x' }, { name: 'Pause' }] }),
    pull(4, '', '', { head: { ref: '7x', sha: 'abc', repo: null } }),
  ]);
  assert.deepEqual(repo.lib('REPO=acme/pantry; hk_fetch_prs rows; cat rows').out.replaceAll('\x1f', '|').split('\n'), [
    '1|ann|12-map|abc|acme/pantry|false||3 20|T', '2|ann|12-map|abc|acme/pantry|false||12|T',
    '3|ann|map|abc|acme/pantry|true|x,pause||A b', '4|ann|7x|abc||false|||T', '',
  ]);
});

test('hk_pr_files prints both names of a moved file', (t) => {
  const repo = fixture(t);
  answer(repo, [{ filename: 'api/x.ts', previous_filename: 'web/x.ts' }, { filename: 'b' }]);
  assert.equal(repo.lib('REPO=acme/pantry; hk_pr_files 1').out, 'api/x.ts\nweb/x.ts\nb\n');
});

// Can two paths mean the same file? In both orders. Next.js has folders such as [id]: brackets are part of the name.
const PAIRS = [
  ['api/x/', 'api/x/a.ts', 'yes'], ['api/x', 'api/x/a.ts', 'yes'], ['api/x/', 'api/x', 'yes'], ['api/', 'api/x/', 'yes'],
  ['api/x', 'api/xy/a.ts', 'no'], ['api/x/', 'api/xy/a.ts', 'no'], ['x.ts', 'x.ts', 'yes'], ['web/**', 'web/a.js', 'yes'],
  ['web/*.ts', 'web/a.ts', 'yes'], ['api/*.md', 'api/a.ts', 'no'], ['web/**/*.css', 'web/map/', 'yes'], ['web/**/*.css', 'web', 'no'],
  ['api/v2/**', 'api/', 'yes'], ['api/v2/**', 'web/', 'no'], ['web/*.ts', 'web/**', 'yes'], ['a/b/**', 'a/**', 'yes'],
  ['a/b/**', 'a/c/**', 'no'], ['a?.ts', 'ab.ts', 'yes'], ['a?.ts', 'abc.ts', 'no'],
  ['app/[user-id]/page.tsx', 'app/x/page.tsx', 'no'], ['app/[id]/page.tsx', 'app/i/page.tsx', 'no'],
  ['app/[id]/page.tsx', 'app/[id]/page.tsx', 'yes'], ['app/[id]/', 'app/[id]/page.tsx', 'yes'], ['app/[id]/*', 'app/[id]/page.tsx', 'yes'],
  ['app/[id]/*', 'app/i/page.tsx', 'no'], ['app/*/page.tsx', 'app/[id]/page.tsx', 'yes'], ['app/[id]/*', 'app/i/*', 'no'],
  ['app/[[...slug]]/', 'app/[[...slug]]/page.tsx', 'yes'], ['app/[[...slug]]/*', 'app/[[...slug]]/page.tsx', 'yes'],
  ['app/[id]', 'app/[id]-old/page.tsx', 'no'],
].flatMap(([a, b, answers]) => [[a, b, answers], [b, a, answers]]);

test('hk_overlap: can two paths mean the same file', (t) => {
  const repo = fixture(t, { 'app/i': '' });
  check(repo, 'hk_overlap "$a" "$b" && echo yes || echo no', PAIRS);
  assert.equal(repo.lib('hk_overlaps "api/x.py web/** app/[id]" "web/map.ts api/x.py app/[id]"').out,
    'api/x.py\nweb/** ~ web/map.ts\napp/[id]\n');
});

test('the installer gives the same answers as hk_overlap', () => {
  assert.deepEqual(PAIRS.map(([a, b]) => [a, b, pathsOverlap(a, b) ? 'yes' : 'no']), PAIRS);
});

test('hk_norm_path gives the directory of an area path', (t) => {
  const repo = fixture(t, { 'src.v2/a': '' });
  check(repo, 'hk_norm_path "$a"', [
    ['web', 'web'], ['web/', 'web'], ['./web/', 'web'], ['web/**', 'web'], ['src/*.ts', 'src'], ['api/main.py', 'api'], ['main.py', '.'],
    ['.', '.'], ['./', '.'], ['**', '.'], ['apps/web.v2/**', 'apps/web.v2'], ['.github/', '.github'], ['src.v2', 'src.v2'], ['src.v3', '.'],
    ['app/[id]/**', 'app/[id]'], ['app/[id]/', 'app/[id]'], ['app/[id]/page.tsx', 'app/[id]'],
    ['src/test_*.py', 'src'], ['./src/a?.py', 'src'], ['src/*', 'src'], ['test_*.py', '.'], ['apps/w*/src', 'apps'],
  ]);
});

test('files of hack-setup, and files that tell agents what to do', (t) => {
  const repo = fixture(t);
  check(repo, 'hk_is_automation "$a" && echo yes || echo no', [
    ['.github/workflows/x.yml', 'yes'], ['.hack/config', 'yes'], ['tools/task', 'yes'], ['tools/lib/hack-common.sh', 'yes'],
    ['tools/other', 'no'], ['web/.hack/config', 'no'], ['src/app.ts', 'no'],
  ]);
  const guarded = ['.github/workflows/x.yml', '.GitHub/workflows/x.yml', 'tools/test', 'AGENTS.md', 'agents.md', 'web/CLAUDE.md',
    'CLAUDE.local.md', 'GEMINI.md', '.mcp.json', '.gitmodules', '.Claude/settings.json', 'sub/.claude', 'sub/.claude/hooks/x.sh',
    'web/AGENTS.override.md', '.agents/skills/x/SKILL.md', '.factory/skills/x/SKILL.md', '.aider.conf.yml',
    '.codex/config.toml', '.cursor/rules/a.mdc', '.cursorrules', '.gemini/x', '.husky/pre-commit', '.HACK/config', '.hack', 'tools/board',
    'tools/respond', 'Tools/Task', 'tools/wt', 'tools/lib/hack-common.sh', 'web/.gitattributes', 'AGENTS.md/x',
    'Tools', 'tools/Lib']; // links with these names replace the folders on a Mac
  const open = ['docs/claude.md.txt', 'my.claude/x', 'src/agents.mdx', 'src/app.ts', 'README.md', 'tools/tasks', 'tools/lib/x.sh',
    'web/tools/task', '.claudeignore', 'src/agents/x.ts'];
  check(repo, 'hk_is_guarded "$a" && echo yes || echo no', [...guarded.map((name) => [name, 'yes']), ...open.map((name) => [name, 'no'])]);
});

test('hk_areas_for_files: what has to be tested after a change', (t) => {
  const repo = fixture(t, { '.hack/hot.tsv': 'shared/**\thot\n',
    '.hack/areas.tsv': '# area\nweb\t./web/\tnpm test\napi\tapi packages/*/\tpytest\nnotes\tnotes/\t\tann\n' });
  check(repo, 'echo $(tr " " "\\n" <<< "$a" | hk_areas_for_files)', [
    ['web/app/[slug]/page.tsx', 'web'], ['api/a.py web/b.ts', 'web api'], ['packages/maps/x.ts', 'api'], ['webpack.js', 'web api'],
    ['notes/x.ts', ''], ['web/README.md', 'web'], ['README.md docs/x.ts LICENSE .gitignore', ''], ['shared/x.md', 'web api'],
    ['tools/task web/b.ts', 'web'], ['tools/task', ''],
    ['', ''],
  ]);
  // An area with path $a and another one, asked for file $b.
  const spellings = ['src', 'src/', './src', './src/', 'src/**', 'src/*', '.', './', '**'];
  check(repo, 'printf "x\\t%s\\ttrue\\ny\\tz/\\ttrue\\n" "$a" > .hack/areas.tsv; echo $(hk_areas_for_files <<< "$b")', [
    ...spellings.map((spelling) => [spelling, 'src/a/b.ts', 'x']), ['src/*.js', 'src/a/b.ts', 'x y'],
    ['app/[id]/', 'app/[id]/page.tsx', 'x'], ['app/[id]/', 'app/i/page.tsx', 'x y'],
  ]);
});

test('hk_paused stops everything with the label pause, and when the board cannot be read, and says why', (t) => {
  const repo = fixture(t, { '.hack/config': 'BOARD_ISSUE=7\n' });
  const paused = (more = '') => repo.lib(`REPO=acme/pantry HACK_RETRY_SECONDS=0; hk_paused ${more}`);
  answer(repo, { labels: [{ name: 'paused' }] });
  assert.deepEqual(paused(), { code: 1, out: '', err: '' });
  answer(repo, { labels: [{ name: 'x' }, { name: 'Pause' }] });
  assert.deepEqual(paused(), { code: 0, out: '', err: 'hack: the label pause is on the board issue #7\n' });
  assert.equal(paused('2>&-').code, 0); // also when nobody can read why
  // An error that is gone a moment later stops nothing.
  repo.command('gh', '[ -e "$HOME/asked" ] || { touch "$HOME/asked"; echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1; }; echo task');
  assert.deepEqual(paused(), { code: 1, out: '', err: '' });
  for (const [says, why] of [
    [`echo pause; echo a note >&2`, 'hack: the label pause is on the board issue #7\n'],
    [`printf '{"message":"Not Found"}'; printf '%s\\n' 'gh: Not Found (HTTP 404)' 'gh: It needs the "repo" scope.' >&2; exit 1`,
      'hack: cannot read the board issue #7: Not Found (HTTP 404)\n'],
    [`printf '%s\\n' 'To get started, run:  gh auth login' 'Or set a token.' >&2; exit 4`,
      'hack: cannot read the board issue #7: To get started, run:  gh auth login\n'],
  ]) {
    repo.command('gh', says);
    assert.deepEqual(paused(), { code: 0, out: '', err: why });
  }
});

test('every value in a .env file is a secret, however it is written', (t) => {
  const files = [
    ['A=plain-value', 'plain-value'], ['export B=with-export', 'with-export'], ['  C = 2 spaces around ', '2 spaces around'],
    ['D=equals==inside==', 'equals==inside=='], ['E=hash#inside', 'hash#inside'], ['F=before-comment # note', 'before-comment'],
    ['G="in 2 quotes" # note', 'in 2 quotes'], ['H="quotes #and hash"', 'quotes #and hash'], ["I='single # quotes' # note", 'single # quotes'],
    ['J="{\\"id\\":\\"escaped\\"}"', '{"id":"escaped"}'], ['K=ab$cd/ef&gh\\ij[k]*', 'ab$cd/ef&gh\\ij[k]*'],
    ['L_KEY="first line\nsecond line\nthird line"\nM=after-the-lines', 'first line', 'second line', 'third line', 'after-the-lines'],
    ['N=windows-end\r\nO="windows 2 quotes"\r\nP="windows-1\r\nwindows-2"\r\n', 'windows-end', 'windows 2 quotes', 'windows-1', 'windows-2'],
    ['# Q=commented-out', 'commented-out'], ['R=tab-behind\t# note', 'tab-behind'],
    ['S=text #1 and #2 # note\nS2=further-left # note', 'text #1 and #2', 'further-left'],
    ['T="junk-behind"; export T', 'junk-behind'], ['U="2 backslashes\\\\"\nV=below-1', '2 backslashes', 'below-1'],
    ['W="never-closed\nX=below-2', 'never-closed', 'below-2'], ['Y="line-1\nline-2" # note\nZ=below-3', 'line-1', 'line-2', 'below-3'],
    ['A=\'{\n  "id": "in-json",\n  "password": "swordfish",\n  "list": [\n    "in-a-list",\n  ]\n}\'', 'in-json', 'swordfish', 'in-a-list'],
    ['B_KEY=\'{\n  "user": "hedgehog"\n}\'', 'hedgehog'], ['C="aGVsbG8gd29y\nbGQgMTIzNDU2Nw=="', 'aGVsbG8gd29y', 'bGQgMTIzNDU2Nw=='],
    ['D=12345\nE="true"\nF=\'{\n  "beta": false,\n  "size": 12345\n},\'\n# a comment\nnot a setting'],
  ];
  const repo = fixture(t);
  files.forEach(([text], i) => repo.put(`${i % 2 ? 'web/' : ''}.env.${i}`, text));
  const values = files.flatMap(([, ...rest]) => rest);
  const text = (words) => `${words.map((word) => `x ${word}y`).join('\n')}\n{ "beta": false, "a": "true" }, # a comment\n`;
  assert.equal(repo.lib('hk_redact', { input: text(values) }).out, text(values.map(() => HIDDEN)));
});

test('plain words and addresses on this computer are no secrets, unless the name of the variable sounds like one', (t) => {
  const readable = { NODE_ENV: 'development', TITLE: '"The Pantry Team"', API_URL: 'http://localhost:8000', HOST: '127.0.0.1:8000/a-b/',
    DATABASE_URL: 'postgres://localhost/pantry' };
  const hidden = { POSTGRES_PASSWORD: 'postgres', SMTP_PASS: 'abcdefghijklmnop', api_keys: 'words of a key', My_Token: 'words of a token',
    SECRET: 'words of a secret', DB_PW: 'words of a db', BASIC_AUTH: 'words of a user', CREDENTIAL: 'words of nobody',
    MNEMONIC: 'words of a wallet', SEED: 'words of a plant', RECOVERY_PHRASE: 'words of a doctor',
    A: 'http://me:pw12345@localhost:8000', B: 'http://localhost/db?user=me&word=abc', C: 'http://localhost.example', D: 'localhost/x y' };
  const repo = fixture(t);
  repo.put('.env', Object.entries({ ...readable, ...hidden }).map(([name, value]) => `${name}=${value}\n`).join(''));
  assert.deepEqual(repo.lib('hk_secret_values | sort').out.trimEnd().split('\n'), Object.values(hidden).sort());
  const input = 'The Pantry Team runs the development server on http://localhost:8000\n';
  assert.equal(repo.lib('hk_redact', { input }).out, input);
});

test('hk_env_files finds .env files at the top, one and two folders down, and where integrations.tsv says', (t) => {
  const repo = fixture(t, { '.hack/integrations.tsv':
    '# key\npay\tPay\tann\t-\tA B\ttrue\tA:github A:services/pay/api/.env B:apps/web/.env B:none/.env\n' });
  const found = ['.env', '.env.local', 'apps/my web/.env.local', 'apps/web/.env', 'services/pay/api/.env', 'web/.env.local'];
  const others = ['services/pay/web/.env', 'node_modules/x/.env', 'web/x.env', '.envrc', 'github'];
  for (const name of [...found, ...others]) repo.put(name, 'A=x\n');
  assert.deepEqual(repo.lib('cd /; hk_env_files "$HK_ROOT"').out.trimEnd().split('\n').sort(), found);
});

test('secrets come from all worktrees and the environment, not from files that git tracks; the longest goes first', (t) => {
  const repo = fixture(t, { '.env.example': 'A=from-the-example\n', '.hack/integrations.tsv': '# key\nmaps\tMaps\tann\t-\tMAPS_KEY OTHER\n' });
  repo.git('worktree', 'add', '-q', '--detach', '../second tree');
  repo.put('../second tree/apps/web/.env.local', 'A=https://db.example\nB=https://db.example/x?word=Zq81xYkkR\n');
  const input = 'https://db.example/x?word=Zq81xYkkR, https://db.example, https://db.example, from-the-example, of the environment\n';
  assert.equal(repo.lib('hk_redact', { input, env: { MAPS_KEY: 'of the environment' } }).out,
    `${HIDDEN}, ${HIDDEN}, ${HIDDEN}, from-the-example, ${HIDDEN}\n`);
});

test('what looks like a secret is hidden; `formats` leaves code with names and values alone', (t) => {
  const repo = fixture(t);
  const long = 'a1B2'.repeat(10);
  const tokens = [...['ghp_', 'ghs_', 'github_pat_', 'sk-', 'xoxb-', 'AIza', 'sk_test_', 'rk_live_'].map((start) => start + long),
    `AKIA${'Q7'.repeat(8)}`, `sk-${'aB1_'.repeat(6)}`, `eyJ${long}.eyJ${long}.a1-B2_c3`]; // the last one is a JSON Web Token
  const lines = [ // a line, what is left of it, and what `formats` leaves when that differs
    ...tokens.map((token) => [`say ${token} now`, `say ${HIDDEN} now`]),
    [`Authorization: Bearer ${long}`, `Authorization: Bearer ${HIDDEN}`],
    ['API_TOKEN=0123456789abcdefg', `API_TOKEN=${HIDDEN}`, 'API_TOKEN=0123456789abcdefg'],
    ['apiKey: process.env.MAPS_API_KEY', `apiKey: ${HIDDEN}`, 'apiKey: process.env.MAPS_API_KEY'],
    ['password = hunter22', `password = ${HIDDEN}`, 'password = hunter22'],
    ...['passwd: ', 'DB_PASS=', 'MYSQL_PWD=', 'admin_pw = '].map((name) => [`${name}hunter`, name + HIDDEN, `${name}hunter`]),
    ...[['api_key=', "b'abcdefgh12345678abcdefgh'"], ['API_KEYS=', '["k1a2b3c4d5e6f7g8h9i0","z9y8x7w6v5u4t3s2r1q0"]'],
      ['API_KEY=', 'abcdefgh,1234567'], ['DB_SECRET=', '{"user":"svc","pw":"hunter22"}'], ['PASSWORD=', 'ab,cd1']].map(
      ([name, value]) => [name + value, name + HIDDEN, name + value]),
    ...[
      ['{"password":"hunter22","user":"ann"}', `{"password":${HIDDEN},"user":"ann"}`],
      ['{\\"password\\":\\"hunter,22\\",\\"user\\":\\"ann\\"}', `{\\"password\\":${HIDDEN},\\"user\\":\\"ann\\"}`],
      ['[{"API_TOKEN": "0123456789abcdefg"},{"id":2}]', `[{"API_TOKEN": ${HIDDEN},{"id":2}]`],
      ["{'API_TOKEN': SecretStr('0123456789abcdefg')}", `{'API_TOKEN': ${HIDDEN}`],
      ["'DB_PASS' => 'hunter22', 'x' => 1", `'DB_PASS' => ${HIDDEN}, 'x' => 1`],
    ].map(([line, left]) => [line, left, line]),
    ...['tests_passed: 1234567', 'first_passenger=Benjamin', 'bypass = everything', 'smoke_pass: false', 'secret: false',
      '{"input_tokens":4,"output_tokens":512}', 'key: node-modules-v1, path: node_modules', 'tokens => tokens.filter(Boolean)',
      '{"has_password":false,"items":3} == {"items":3,"has_password":false}', '{ has_password: false, items: 3 }',
      '{"key":"node-modules-1","secret":"yes"}'].map((line) => [line, line]),
    ['key: string, tokens: number[]', 'key: string, tokens: number[]'],
    [`?a%3Dsk-proj-${long}-x_y&b=1`, `?a%3D${HIDDEN}&b=1`],
    ...['web/task-details-dialog-view.tsx', '2-ask-the-user-for-location-perm', 'task-12-add-login-form', 'task-2025-01-31',
      'web/network_test_configuration.js'].map((name) => [name, name]),
    ['-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\nafter', '[REDACTED PRIVATE KEY]\nafter'],
    ['-----BEGIN PRIVATE KEY----- abc -----END PRIVATE KEY-----\nafter', '[REDACTED PRIVATE KEY]\nafter'],
  ];
  const input = lines.map(([line]) => `${line}\n`).join('');
  assert.equal(repo.lib('hk_redact', { input }).out, lines.map(([, left]) => `${left}\n`).join(''));
  assert.equal(repo.lib('hk_redact formats', { input }).out, lines.map(([, left, code = left]) => `${code}\n`).join(''));
});

test('a character that was cut in two, or is not UTF-8, stops neither hk_redact nor hk_is_guarded', (t) => {
  const repo = fixture(t);
  repo.put('.env', Buffer.from('A=gr\xfcn-und-blau\nB=after-the-foreign-letter\n', 'latin1'));
  const input = Buffer.from(`half \xe2\x9c\nsay after-the-foreign-letter\nsay ghp_${'a1B2'.repeat(10)}\n`, 'latin1');
  assert.deepEqual(repo.lib('hk_redact', { input }), { code: 0, out: `half \ufffd\nsay ${HIDDEN}\nsay ${HIDDEN}\n`, err: '' });
  assert.equal(repo.lib(`hk_is_guarded $'caf\\351/.claude/x' && echo yes`).out, 'yes\n');
});

test('hk_ago prints a time as GitHub writes it', (t) => {
  const time = fixture(t).lib('hk_ago 90').out.trim();
  assert.match(time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const minutes = (Date.now() - Date.parse(time)) / 60000;
  assert.ok(Math.abs(minutes - 90) < 0.2, `${minutes} minutes`);
});

test('tools/test runs every area that it is asked for and fails when one of them fails', (t) => {
  const repo = fixture(t, {
    'web/a.ts': '',
    'api/main.py': '',
    i: '',
    '.hack/areas.tsv': 'web\tweb/\techo tested\napi\tapi/main.py\techo broken; exit 3\nreader\tweb/a*.ts\tcat; echo read\n'
      + 'empty\tweb/none/ [id]/\ttrue\npack\tweb/\tnpm test\nruby\tapi/\tbundle exec rspec\n',
  });
  repo.command('bundle', 'echo "$*"; exit 1');
  const web = '== web ==\ntested\nweb: PASS\n';
  const rows = [
    [['web'], 0, web],
    [['api', 'reader'], 1, '== api ==\nbroken\napi: FAIL\n== reader ==\nread\nreader: PASS\n'],
    [['none', 'web'], 1, web, 'test: unknown area: none\n'],
    [['', 'web'], 1, web, 'test: unknown area: (empty)\n'],
    [['empty'], 0, 'empty: skipped (no tracked files under area paths)\nempty: PASS\n'],
    [['pack'], 0, 'pack: skipped (no package.json in root or area directories)\npack: PASS\n'],
    [['ruby'], 1, '== ruby ==\nexec rspec\nruby: FAIL\n'], // bundle is not bun
    [[], 2, '', 'usage: tools/test <area>... | tools/test --all | tools/test --changed\n'],
  ];
  for (const [args, code, out, err = ''] of rows) assert.deepEqual(repo.test(args, { input: 'typed\n' }), { code, out, err });
  assert.equal(repo.test(['empty'], { env: { GITHUB_ACTIONS: 'true' } }).out,
    '::notice::empty: skipped (no tracked files under area paths)\nempty: PASS\n');
  repo.put('.hack/areas.tsv', 'notes\tnotes/\t\n');
  assert.deepEqual(repo.test(['--all']), { code: 0, out: 'test: nothing to test\n', err: '' });
  fs.rmSync(path.join(repo.root, '.hack/areas.tsv'));
  for (const all of ['--all', '--changed']) {
    assert.deepEqual(repo.test([all]), { code: 1, out: '', err: 'test: .hack/areas.tsv not found\n' });
  }
});

test('tools/test --changed tests what differs from the default branch, committed or not', (t) => {
  const areas = ['a', 'b', 'c', 'd', 'e', 'f'];
  const repo = fixture(t, { '.hack/areas.tsv': areas.map((name) => `${name}\t${name}/\ttrue\n`).join(''), 'a/1': '', 'b/1': '', 'c/1': '',
    'd/1': '', 'e/1': '', 'e/2': 'text\n', 'f/1': '' });
  const changed = () => {
    const { code, out, err } = repo.test(['--changed']);
    return [code, areas.filter((name) => out.includes(`== ${name} ==\n${name}: PASS\n`)).join(' '), err];
  };
  assert.deepEqual(changed(), [0, 'a b c d e f', 'test: origin/main not reachable; running all areas\n']);
  // The default branch went on after this one began. What it changed in e is no change of this branch.
  repo.git('checkout', '-qb', 'other');
  repo.put('e/1', 'x');
  repo.git('commit', '-qam', 'e');
  repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  repo.git('checkout', '-q', 'main');
  assert.deepEqual(changed(), [0, '', '']);
  repo.put('a/1', 'x');
  repo.git('commit', '-qam', 'a');
  repo.put('b/1', 'x');
  repo.git('add', '.');
  repo.put('c/1', 'x');
  repo.put('d/ü 2.txt', '');
  assert.deepEqual(changed(), [0, 'a b c d', '']);
  // A moved file changes two areas, before and after the commit.
  repo.git('mv', 'e/2', 'f/2');
  assert.deepEqual(changed(), [0, 'a b c d e f', '']);
  repo.git('commit', '-qm', 'move');
  assert.deepEqual(changed(), [0, 'a b c d e f', '']);
});

test('tools/test fails for an area that this branch empties and skips one that nobody has begun or that has no test', (t) => {
  const repo = fixture(t, { 'old/[id]/x': '', 'apps/package.json': '', 'apps/web/x': '', 'docs/x': '',
    '.hack/config': 'DEFAULT_BRANCH=trunk\n', '.hack/areas.tsv': 'old\told/[id]/\tnpm test\nweb\tapps/web/\tnpm test\n'
      + 'docs\tdocs/\tnpm test\nnew\tnew/\tpytest\nart\told/\ttrue\nbare\told/\t\n' });
  const files = 'no tracked files under area paths';
  const packages = 'no package.json in root or area directories';
  const advice = 'any more. If that is meant, change the area in PROJECT.md, '
    + 'run npx team-repo-setup apply --repo OWNER/NAME and commit what it writes.\n';
  const skip = (name, reason) => `${name}: skipped (${reason})\n${name}: PASS\n`;
  const others = skip('docs', packages) + skip('new', files) + skip('art', files) + skip('bare', files);
  const skipped = { code: 0, err: '', out: skip('old', files) + skip('web', packages) + others };
  const failed = { code: 1, err: `test: old: ${files} ${advice}test: web: ${packages} ${advice}`,
    out: `old: FAIL\nweb: FAIL\n${others}` };
  const areas = ['old', 'web', 'docs', 'new', 'art', 'bare'];
  const says = (what, wanted) => assert.deepEqual([what, repo.test(areas)], [what, wanted]);
  const origin = (commit) => repo.git('update-ref', 'refs/remotes/origin/trunk', commit);
  repo.git('checkout', '-qb', 'trunk');
  repo.put('new/x', '');
  repo.git('add', '.');
  repo.git('commit', '-qm', 'new');
  repo.git('checkout', '-q', '--orphan', 'foreign');
  repo.git('commit', '-qm', 'foreign');
  repo.git('checkout', '-q', 'main');
  repo.git('rm', '-qr', 'old');
  fs.rmSync(path.join(repo.root, 'apps/package.json'));
  repo.put('package.json', ''); // as the sandbox of Claude leaves it: no package
  says('no origin', skipped);
  origin('foreign');
  says('no common commit', skipped);
  origin('trunk');
  says('new was begun on the default branch after this branch had left it', failed);
  repo.git('commit', '-qam', 'move');
  says('the same after a commit', failed);
  repo.put('.git/info/exclude', 'old/\n');
  repo.put('old/[id]/cache', '');
  says('only a file that git ignores is left in the old folder', failed);
  origin('HEAD');
  says('after a push to the default branch', skipped);
});

// Commands that write down who they are and how and where they are called. The global ones of npm and pip bring the command that
// they install, uv and poetry a python3. A file poetry.toml stands for the setting that poetry works without an environment.
// As with the real npm, npm ci has deleted the packages when it fails, but npm install leaves them and its own file as they are,
// and the dry run of npm ci changes nothing.
function fakeInstallers(repo, names) {
  fs.rmSync(path.join(repo.dir, 'bin'), { recursive: true, force: true });
  for (const name of names) {
    repo.command(name, `me="\${0#"$HOME"/}"
      echo "\${me#bin/} $* in \${PWD##*/}" >> "$HOME/calls"
      if [ "\${0##*/} $*" = "npm ci" ]; then rm -r node_modules 2>/dev/null; mkdir node_modules; fi
      if [ -f "$HOME/broken" ]; then echo "no network"; exit 1; fi
      bring() { mkdir -p "$1" && cp "$0" "$1/$2"; }
      case "\${0##*/} $*" in
        "python3 -c import pytest") exit 1 ;;
        "npm install -g "*|"python3 -m pip install uv") bring "$HOME/bin" "\${!#}" ;;
        "uv sync --all-packages") bring .venv/bin python3 ;;
        "poetry install") [ -f poetry.toml ] || bring "$HOME/envs/\${PWD##*/}/bin" python3 ;;
        "poetry env info --path") [ ! -f poetry.toml ] && echo "$HOME/envs/\${PWD##*/}" ;;
        "npm ci"|"npm install"*) mkdir -p node_modules && touch node_modules/.package-lock.json ;;
      esac`);
  }
}

test('tools/test installs what the lock files ask for before it runs the test command', (t) => {
  const repo = fixture(t, { 'web/a.ts': '', 'api/a.py': '', 'workspace.json': '{"workspaces":["web"]}',
    'workspace.yaml': 'packages: [web]\n',
    '.hack/areas.tsv': 'web\tweb/ api/a.py\techo tested >> "$HOME/calls"\npy\tapi/\tpython3 -m pytest\n'
      + 'route\t[id]/\tpython3 [id]/a.py\nsrc\tweb/src/ web/lib/\tnpm --prefix web test\n'
      + 'both\tapi/ web/\tpython3 both.py\n' });
  const log = () => fs.readFileSync(path.join(repo.dir, 'calls'), 'utf8').trimEnd().split('\n');
  // The names of files that are there, what the commands have to be, what else they need. Each file is ten seconds newer than the
  // one before it, and so is its folder. The name a->b is a link, and a-> is an empty file.
  const calls = (names, env, areas = ['web']) => {
    repo.git('clean', '-fdxq');
    fs.rmSync(path.join(repo.dir, 'calls'), { force: true });
    for (const [i, name] of names.split(' ').entries()) {
      const [file, target] = name.split('->');
      if (target) fs.symlinkSync(target, path.join(repo.root, file));
      else repo.put(file, target ?? '{}');
      for (const place of [file, path.dirname(file)]) fs.lutimesSync(path.join(repo.root, place), 1e9 + 10 * i, 1e9 + 10 * i);
    }
    return { ...repo.test(areas, { env }), calls: log() };
  };
  const CI = { CI: '1' };
  const pnpm = 'pnpm install --frozen-lockfile --config.confirmModulesPurge=false';
  const renew = ['npm ci --dry-run --ignore-scripts in clone', 'npm install --no-save in clone'];
  const rows = [
    ['package.json', {}, 'npm install --no-package-lock in clone'],
    ['package.json package-lock.json web/package.json', {}, 'npm ci in clone', 'npm install --no-package-lock in web'],
    ['package.json npm-shrinkwrap.json', {}, 'npm ci in clone'],
    ['web/package.json web/pnpm-lock.yaml', {}, `${pnpm} in web`],
    ['package.json yarn.lock', {}, 'yarn install --frozen-lockfile in clone'],
    ['package.json yarn.lock .yarnrc.yml', {}, 'yarn install --immutable in clone'],
    ['package.json bun.lockb', {}, 'bun install --frozen-lockfile in clone'],
    // The root installs the packages of a workspace. That of pnpm needs no package.json, but both of its other files.
    ['package.json->workspace.json package-lock.json web/package.json', {}, 'npm ci in clone'],
    ['package.json pnpm-lock.yaml pnpm-workspace.yaml->workspace.yaml web/package.json', {}, `${pnpm} in clone`],
    ['pnpm-lock.yaml pnpm-workspace.yaml->workspace.yaml web/package.json', {}, `${pnpm} in clone`],
    ['pnpm-lock.yaml', {}],
    ['pnpm-workspace.yaml', {}],
    // pnpm also writes that file with settings only. Then the root does not install the folders below it.
    ['pnpm-workspace.yaml web/package.json web/package-lock.json', {}, 'npm ci in web'],
    ['web/uv.lock web/pyproject.toml api/poetry.lock', {}, 'uv sync --all-packages in web', 'poetry install in api',
      'poetry env info --path in api'],
    ['requirements.txt web/pyproject.toml', {}],
    ['requirements.txt web/pyproject.toml', CI, 'python3 -m pip install -r requirements.txt in clone', 'python3 -m pip install -e . in web'],
    ['requirements.txt', { VIRTUAL_ENV: '/x' }, 'python3 -m pip install -r requirements.txt in clone'],
    // Here packages are there. pnpm, yarn and bun find out by themselves whether they are old.
    ['package.json pnpm-lock.yaml node_modules/x', {}, `${pnpm} in clone`],
    ['package.json yarn.lock node_modules/x', {}, 'yarn install --frozen-lockfile in clone'],
    ['package.json yarn.lock .yarnrc.yml node_modules/x', {}, 'yarn install --immutable in clone'],
    ['package.json bun.lock node_modules/x', {}, 'bun install --frozen-lockfile in clone'],
    ['package.json bun.lockb node_modules/x', {}, 'bun install --frozen-lockfile in clone'],
    // Those of npm are old when the lock file is newer than the file that npm writes last, or when that file is missing.
    ['package-lock.json node_modules/.package-lock.json package.json', {}],
    ['package.json node_modules/.package-lock.json package-lock.json node_modules/x', {}, ...renew],
    ['package.json node_modules/.package-lock.json npm-shrinkwrap.json node_modules/x', {}, ...renew],
    ['package.json package-lock.json node_modules/x', {}, ...renew],
    ['node_modules/.package-lock.json package.json', {}],
    ['web/package.json web/package-lock.json web/node_modules/.package-lock.json', {}],
    // Behind a link are the packages of another checkout, unless it leads nowhere.
    ['package.json node_modules->web package-lock.json', {}],
    ['package.json node_modules->web pnpm-lock.yaml', {}],
    ['package.json node_modules->web yarn.lock', {}],
    ['package.json node_modules->web bun.lock', {}],
    ['web/package.json web/node_modules->../api web/package-lock.json', {}],
    ['package.json node_modules->gone package-lock.json', {}, 'npm ci in clone'],
    // An empty file counts as missing.
    ['package.json-> pnpm-lock.yaml->', {}],
    ['pnpm-workspace.yaml pnpm-lock.yaml->', {}],
    ['package.json .yarnrc.yml pnpm-lock.yaml-> yarn.lock-> bun.lock-> bun.lockb-> package-lock.json-> npm-shrinkwrap.json->', {},
      'npm install --no-package-lock in clone'],
    ['package.json yarn.lock .yarnrc.yml->', {}, 'yarn install --frozen-lockfile in clone'],
    ['package.json node_modules/.package-lock.json package-lock.json-> npm-shrinkwrap.json-> node_modules/x', {}],
    ['package.json package-lock.json-> npm-shrinkwrap.json-> node_modules/x', {}],
  ];
  fakeInstallers(repo, ['npm', 'pnpm', 'yarn', 'bun', 'uv', 'poetry', 'python3']);
  for (const [names, env, ...wanted] of rows) {
    const result = calls(names, env);
    assert.deepEqual([names, result.err, ...result.calls], [names, '', ...wanted, 'tested']);
  }
  const pytest = ['python3 -c import pytest in clone', 'python3 -m pip install pytest in clone'];
  const others = [ // The same with the names of areas in front and with all commands behind.
    ['route', '[id]/package.json i/package.json', {}, 'npm install --no-package-lock in [id]', 'python3 [id]/a.py in clone'],
    // The packages of an area can also belong to a folder above it.
    ['src', 'web/package.json web/uv.lock web/src/a.js', {}, 'npm install --no-package-lock in web',
      'uv sync --all-packages in web', 'npm --prefix web test in clone'],
    // That folder can be a workspace. A member has no lock file, and npm leaves it alone when it has packages.
    ['src', 'web/pnpm-workspace.yaml web/pnpm-lock.yaml web/package.json web/src/node_modules/x web/src/package.json', {},
      `${pnpm} in web`, 'npm --prefix web test in clone'],
    // Two areas share what is installed at the root.
    ['web py', 'package.json node_modules/.package-lock.json package-lock.json', {}, ...renew, 'tested',
      'python3 -m pytest in clone'],
    // What the first area has installed is not installed again for the second one, but its other folder is.
    ['py both', 'api/uv.lock web/uv.lock', {}, 'uv sync --all-packages in api', 'clone/api/.venv/bin/python3 -m pytest in clone',
      'uv sync --all-packages in web', 'clone/web/.venv/bin/python3 both.py in clone'],
    // Only the test command gets the python3 of the nearest Python project.
    ['py route', 'api/uv.lock [id]/a.py', {}, 'uv sync --all-packages in api', 'clone/api/.venv/bin/python3 -m pytest in clone',
      'python3 [id]/a.py in clone'],
    ['py', 'uv.lock api/poetry.lock', {}, 'uv sync --all-packages in clone', 'poetry install in api',
      'poetry env info --path in api', 'envs/api/bin/python3 -m pytest in clone'],
    ['py', 'api/poetry.lock api/poetry.toml', {}, 'poetry install in api', 'poetry env info --path in api',
      'python3 -m pytest in clone'],
    // A requirements.txt means the python3 of the machine, on a laptop too. A lock file in the same folder counts more.
    ['py', 'uv.lock api/requirements.txt', CI, 'uv sync --all-packages in clone',
      'python3 -m pip install -r requirements.txt in api', ...pytest, 'python3 -m pytest in clone'],
    ['py', 'uv.lock api/requirements.txt', {}, 'uv sync --all-packages in clone', 'python3 -m pytest in clone'],
    ['py', 'poetry.lock api/requirements.txt', {}, 'poetry install in clone', 'poetry env info --path in clone',
      'python3 -m pytest in clone'],
    ['py', 'api/requirements.txt api/uv.lock', {}, 'uv sync --all-packages in api',
      'clone/api/.venv/bin/python3 -m pytest in clone'],
    ['py', 'requirements.txt api/uv.lock', {}, 'uv sync --all-packages in api', 'clone/api/.venv/bin/python3 -m pytest in clone'],
    ['py', 'api/requirements.txt api/poetry.lock', {}, 'poetry install in api', 'poetry env info --path in api',
      'envs/api/bin/python3 -m pytest in clone'],
    // A pyproject.toml without a lock file belongs to the project of uv or poetry in a folder above it.
    ['py', 'uv.lock api/pyproject.toml', CI, 'uv sync --all-packages in clone', ...pytest,
      'clone/./.venv/bin/python3 -m pytest in clone'],
    ['py', 'poetry.lock api/pyproject.toml', CI, 'poetry install in clone', 'poetry env info --path in clone', ...pytest,
      'envs/clone/bin/python3 -m pytest in clone'],
    ['src', 'web/package.json web/uv.lock web/src/pyproject.toml', CI, 'npm install --no-package-lock in web',
      'uv sync --all-packages in web', 'npm --prefix web test in clone'],
    // The packages of a project beside it are in the python3 of the machine, so the command gets that one in both orders.
    ['both', 'api/uv.lock web/pyproject.toml', CI, 'uv sync --all-packages in api', 'python3 -m pip install -e . in web',
      'python3 both.py in clone'],
    ['both', 'web/uv.lock api/requirements.txt', {}, 'uv sync --all-packages in web', 'python3 both.py in clone'],
  ];
  for (const [areas, names, env, ...wanted] of others) {
    assert.deepEqual([names, ...calls(names, env, areas.split(' ')).calls], [names, ...wanted]);
  }
  // In CI a missing package manager is installed too, and pytest when the command needs it.
  fakeInstallers(repo, ['npm', 'python3']);
  assert.deepEqual(calls('web/package.json web/pnpm-lock.yaml api/uv.lock', CI, ['web', 'py']).calls, [
    'npm install -g pnpm in clone', `${pnpm} in web`, 'python3 -m pip install uv in clone', 'uv sync --all-packages in api',
    'tested', ...pytest, 'clone/api/.venv/bin/python3 -m pytest in clone',
  ]);
  // The output of an install is shown when it fails, and then the test command does not run. The packages stay, and the next
  // area and the next run try again.
  const install = 'npm ci --dry-run --ignore-scripts && npm install --no-save';
  const failed = `test: failed: (cd '.' && ${install})\nno network\n`;
  repo.put('../broken', '');
  assert.deepEqual(calls('package.json node_modules/x node_modules/.package-lock.json package-lock.json', {}, ['web', 'web']),
    { code: 1, out: '== web ==\nweb: FAIL\n'.repeat(2), err: failed.repeat(2), calls: Array(2).fill(renew[0]) });
  assert.ok(fs.existsSync(path.join(repo.root, 'node_modules/x')));
  fs.rmSync(path.join(repo.dir, 'broken'));
  assert.deepEqual([repo.test(['web']).code, repo.test(['web']).code], [0, 0]);
  assert.deepEqual(log(), [...Array(2).fill(renew[0]), ...renew, 'tested', 'tested']);
});
