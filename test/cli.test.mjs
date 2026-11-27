import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = process.env.TEST_CLI || path.join(pkg, 'bin/hack-setup.js');
const skill = fs.readFileSync(path.join(pkg, 'SKILL.md'));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hack-setup-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'isolated home');
  fs.mkdirSync(home);
  return { root, home, run: (...args) => spawnSync(process.execPath, [cli, ...args], {
    cwd: root, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 10000,
  }) };
}

test('skill stdout is exactly the packaged bytes', (t) => {
  const f = fixture(t);
  const r = f.run('skill');
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.deepEqual(Buffer.from(r.stdout), skill);
});

test('skill install writes defaults and every extra root, including spaces and equals', (t) => {
  const f = fixture(t);
  const extras = [path.join(f.root, 'team skills'), path.join(f.root, 'other=skills')];
  const args = ['skill', 'install', '--dir', extras[0], `--dir=${extras[1]}`];
  for (let pass = 0; pass < 2; pass++) {
    const r = f.run(...args);
    assert.equal(r.status, 0, r.stderr);
    const roots = [path.join(f.home, '.claude/skills'), path.join(f.home, '.factory/skills'), ...extras];
    assert.deepEqual(r.stdout.trim().split('\n'), roots.map((root) => `wrote ${path.join(root, 'hack-setup/SKILL.md')}`));
    for (const root of roots) {
      const dst = path.join(root, 'hack-setup/SKILL.md');
      assert.deepEqual(fs.readFileSync(dst), skill);
      fs.writeFileSync(dst, 'outdated');
    }
  }
});

test('missing directory values fail before installing anything', (t) => {
  const f = fixture(t);
  for (const args of [['--dir'], ['--dir='], ['--dir', ''], ['--dir', '--force']]) {
    const r = f.run('skill', 'install', ...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--dir requires a directory value/);
    assert.equal(r.stdout, '');
    assert.equal(fs.existsSync(path.join(f.home, '.claude')), false);
  }
});

test('existing commands still use only the last directory', (t) => {
  const f = fixture(t);
  const dirs = ['first clone', 'second clone'].map((p) => path.join(f.root, p));
  dirs.forEach((p) => fs.mkdirSync(p));
  const r = f.run('init', '--dir', dirs[0], '--dir', dirs[1]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(dirs[0], 'PROJECT.md')), false);
  assert.equal(fs.existsSync(path.join(dirs[1], 'PROJECT.md')), true);
});

test('init preserves either existing input and creates the missing starter', (t) => {
  const f = fixture(t);
  for (const kept of ['PROJECT.md', 'HACKATHON.md']) {
    const dir = path.join(f.root, kept);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, kept), 'User-owned input\n');
    const r = f.run('init', '--dir', dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(dir, kept), 'utf8'), 'User-owned input\n');
    const missing = kept === 'PROJECT.md' ? 'HACKATHON.md' : 'PROJECT.md';
    assert.deepEqual(fs.readFileSync(path.join(dir, missing)), fs.readFileSync(path.join(pkg, 'templates/inputs', missing)));
  }
});

test('filled example inputs produce a successful plan', (t) => {
  const f = fixture(t);
  for (const name of ['PROJECT.md', 'HACKATHON.md']) fs.copyFileSync(path.join(pkg, 'examples', name), path.join(f.root, name));
  const r = f.run('plan', '--json');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const plan = JSON.parse(r.stdout);
  assert.deepEqual(plan.errors, []);
  assert.ok(plan.files.includes('.github/workflows/hack-ci.yml'));
  assert.ok(plan.files.includes('.hack/config'));
});

test('help documents skill commands and rejects unknown skill subcommands', (t) => {
  const f = fixture(t);
  const r = f.run('--help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /skill\s+print/);
  assert.match(r.stdout, /skill install/);
  assert.match(r.stdout, /repeat for extra skill directories/);
  assert.equal(f.run('skill', 'unknown').status, 1);
});
