// What a security reviewer wants to be sure of, for all workflows that hack-setup generates.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateFiles } from '../lib/generate.js';
import { buildPlan } from '../lib/model.js';
import { hasRuby, yamlLoad } from './actions.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const skip = !hasRuby() && 'ruby is missing';

// Every job and all that it may do. A wider right has to be written down here as well.
const RIGHTS = {
  'hack-ci/plan': 'contents:read pull-requests:read statuses:write',
  'hack-ci/test': 'contents:read',
  'hack-ci/report': 'contents:read pull-requests:read statuses:write actions:write',
  'hack-pipeline/route': 'contents:read pull-requests:write issues:write checks:read statuses:write actions:read',
  'hack-pipeline/fix': 'contents:read pull-requests:read issues:read actions:read checks:read statuses:read',
  'hack-pipeline/publish': 'contents:write pull-requests:write issues:write actions:write checks:read statuses:write',
  'hack-pipeline/queue': 'contents:write pull-requests:write issues:write checks:read statuses:write actions:write',
  'hack-review/review': 'contents:read pull-requests:write issues:write checks:read statuses:write actions:write',
  'hack-sweeper/sweep': 'contents:read pull-requests:write issues:write checks:read statuses:write actions:write',
  'hack-sweeper/summary': 'contents:read issues:write pull-requests:read statuses:read',
  'hack-verify/verify': 'contents:read issues:write',
};
// What a job checks out when it is not the default branch. Without a ref that is the merge commit of the pull request: it has the
// scripts of hack-setup when the pull request brings them, and also when its branch is older than the setup.
const COMMITS = { 'hack-ci/plan': undefined, 'hack-ci/test': '${{ needs.plan.outputs.ref }}', 'hack-ci/report': undefined };
const FOREIGN_CODE = /tools\/test|claude\.sh|fix\.sh run/; // the code of a pull request, or a model
// What may start a workflow. Never pull_request_target.
const EVENTS = ['pull_request', 'pull_request_review', 'push', 'workflow_dispatch', 'workflow_run', 'schedule', 'issues'];
const ACTIONS = ['actions/checkout@v7', 'actions/upload-artifact@v7', 'actions/download-artifact@v8'];

function check(name, job, workflow) {
  const isForeign = job.steps.some(({ run }) => FOREIGN_CODE.test(run));
  assert.deepEqual(Object.entries(job.permissions).map((right) => right.join(':')).sort(), RIGHTS[name].split(' ').sort(), name);
  assert.ok(job['timeout-minutes'] > 0, `${name} has a time limit`);
  if (isForeign && name !== 'hack-review/review') assert.doesNotMatch(RIGHTS[name], /write/, name);
  const usesPushToken = JSON.stringify(job).includes('BOT_PUSH_TOKEN');
  assert.equal(usesPushToken, ['hack-pipeline/publish', 'hack-pipeline/queue'].includes(name), `${name} and BOT_PUSH_TOKEN`);
  for (const { uses, with: options = {}, run = '', env } of job.steps) {
    if (uses) assert.ok(ACTIONS.includes(uses), `${name} uses ${uses}`);
    assert.doesNotMatch(run, /\$\{\{/, `${name}: values reach a script only through env`);
    if (FOREIGN_CODE.test(run)) {
      const { GH_TOKEN = '', GITHUB_TOKEN = '' } = { ...workflow.env, ...job.env, ...env };
      assert.deepEqual([GH_TOKEN, GITHUB_TOKEN], ['', ''], `${name} gives no token to ${run}`);
    }
    if (!uses?.startsWith('actions/checkout')) continue;
    // A secret that has expired would stop the job here, before anybody hears of it.
    assert.deepEqual([options.token, options['persist-credentials']], [undefined, false], `${name} checks out without a login`);
    // With rights to write only scripts of the team run: a fork gets no such rights, and whoever can push here is trusted.
    assert.equal(options.ref, name in COMMITS ? COMMITS[name] : 'main', `${name} checks out another commit`);
  }
}

test('each job has only the rights it needs, and foreign code gets none', { skip }, () => {
  const hackathon = read('examples/HACKATHON.md');
  const ownFixer = hackathon.replace('- Fixer: claude', '- Fixer: command\n- Fix command: ./fix.sh\n- Fix secret: FIX_KEY');
  for (const input of [hackathon, ownFixer]) {
    const files = [...generateFiles(buildPlan(read('examples/PROJECT.md'), input))].filter(([file]) => file.startsWith('.github/workflows/'));
    const seen = files.flatMap(([file, { content }]) => {
      const workflow = yamlLoad(content);
      assert.deepEqual(workflow.permissions, {}, file);
      assert.deepEqual(Object.keys(workflow.on).filter((event) => !EVENTS.includes(event)), [], file);
      const jobs = Object.entries(workflow.jobs).map(([id, job]) => [`${path.basename(file, '.yml')}/${id}`, job]);
      for (const [name, job] of jobs) check(name, job, workflow);
      return jobs.map(([name]) => name);
    });
    assert.deepEqual(seen.sort(), Object.keys(RIGHTS).sort());
  }
});
