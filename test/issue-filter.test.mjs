import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
test('issue rows handle missing, empty, and filled requirement sections', (t) => {
  if (spawnSync('jq', ['--version']).status !== 0) return t.skip('jq is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hack-setup-filter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const helper = path.join(pkg, 'templates/repo/tools/lib/hack-common.sh');
  for (const [body, requirement] of [
    ['', ''],
    ['## Requirement\n\n## Files\n- api/foo\n', ''],
    ['## Requirement\nREQ-1: Feature\n\n## Files\n- api/foo\n', 'REQ-1'],
  ]) {
    const r = spawnSync('bash', ['-c', 'source "$1"; jq -r "$HK_JQ_DEFS issue_row"', 'test', helper], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, HACK_STATE_DIR: path.join(dir, 'state') },
      input: JSON.stringify({ number: 1, state: 'open', labels: [], assignees: [], body, title: 'Task' }),
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trimEnd().split('\x1f')[6], requirement);
  }
});
