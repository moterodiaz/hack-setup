// Release smoke test: no GitHub calls, global installs, pushes, or publishing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageName = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).name;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hack-setup-pack-'));
const home = path.join(root, 'isolated home');
fs.mkdirSync(home);
const env = { ...process.env, HOME: home, npm_config_cache: path.join(root, 'npm cache') };
function run(cmd, args, cwd = pkg, extraEnv = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}\n${r.error || ''}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}
function files(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = path.join(dir, entry.name);
    return entry.isDirectory() ? files(p, base) : [path.relative(base, p)];
  });
}
try {
  const dry = JSON.parse(run('npm', ['pack', '--dry-run', '--json']))[0];
  const expected = files(path.join(pkg, 'templates')).map((p) => `templates/${p}`);
  const shipped = new Set(dry.files.map((f) => f.path));
  for (const p of expected) assert.ok(shipped.has(p), `missing template: ${p}`);
  assert.ok(![...shipped].some((p) => /^(internal|test|node_modules)\//.test(p) || p.endsWith('.tgz')));
  console.log(`Dry run: ${shipped.size} files, all ${expected.length} templates included; internal tooling and tarballs excluded.`);

  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', root]))[0];
  assert.deepEqual(packed.files.map((f) => f.path), dry.files.map((f) => f.path));
  const repo = path.join(root, 'temporary repo');
  fs.mkdirSync(repo);
  run('git', ['init', '-q', '-b', 'main'], repo);
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', path.join(root, packed.filename)], repo);
  const installed = path.join(repo, 'node_modules', packageName);
  for (const p of expected) assert.deepEqual(fs.readFileSync(path.join(installed, p)), fs.readFileSync(path.join(pkg, p)));
  const cli = path.join(repo, 'node_modules/.bin/hack-setup');
  assert.equal(run(cli, ['skill'], repo), fs.readFileSync(path.join(pkg, 'SKILL.md'), 'utf8'));
  assert.equal(run('npx', ['--offline', packageName, 'skill'], repo),
    fs.readFileSync(path.join(pkg, 'SKILL.md'), 'utf8'));
  console.log(run(process.execPath, ['--test', path.join(pkg, 'test/cli.test.mjs')], repo, { TEST_CLI: cli }).trim());
  console.log('Installed tarball: exact skill output and the tests of the command line passed.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
