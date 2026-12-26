// The rules in verdict.jq. Every row takes a pull request that is ready to merge, changes something and says what must happen.
// All rows run in one jq process, with the arguments that pr_verdict in pr-lib.sh passes.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../templates/repo/.github/hack/${file}`, import.meta.url), 'utf8');

const HEAD = 'c81e728d9d4c2f636f067f89cc14862c65a1b2f3';
const OLDER = 'a87ff679a2f3e71d9181a67b7542122c1e9d6c04';
const MAIN = '4f6c1d0a9b7e25c83f1d6ab09e7c54213d8f0b6a';
const at = (time) => `2026-03-14T${time}:00Z`;

const ARGS = {
  repo: 'lantern/pantry', default_branch: 'main', check: 'ci', reviewer: 'claude', reviewer_login: 'github-actions[bot]',
  fixer: 'claude', max_fix: 3, grace_minutes: 15, team: ['lantern-ada', 'lantern-ben'], paused: false,
  now: Date.parse(at('12:00')) / 1000, guarded: /^HK_GUARDED='(.+)'$/m.exec(read('../../tools/lib/hack-common.sh'))[1],
};

const person = (login) => ({ __typename: 'User', login });
const app = (login) => ({ __typename: 'Bot', login });
const PIPELINE = app('github-actions');
const ADA = person('lantern-ada');
const BEN = person('lantern-ben');
const STRANGER = person('passer-by');

const note = (author, time, authorAssociation) =>
  ({ author, authorAssociation, diffHunk: '@@ -1 +1 @@', body: 'Close at six, not at five.', createdAt: at(time) });
const openThread = (comments) =>
  ({ id: 'PRRT_1', isResolved: false, path: 'src/hours.js', line: 5, originalLine: 5, comments: { nodes: comments } });
const checkRun = (name, values) => ({ name, conclusion: 'SUCCESS', startedAt: at('11:00'), isRequired: false,
  checkSuite: { workflowRun: { databaseId: 71 } }, ...values });
// Each name is a file of its own, unless values name the file.
const suite = (name, conclusion, { file = name, ...values } = {}) =>
  ({ conclusion, workflowRun: { databaseId: 71, event: 'pull_request', workflow: { databaseId: file, name }, ...values } });

// Written by ada, tested with the present main ten minutes ago, reviewed by the bot, approved by nobody.
const ready = () => ({
  state: 'OPEN', isDraft: false, mergedAt: null, title: 'Show the opening hours', body: 'Closes #12',
  mergeable: 'MERGEABLE', reviewDecision: null,
  headRefOid: HEAD, headRefName: '12-opening-hours', baseRefName: 'main', baseRef: { target: { oid: MAIN } },
  author: ADA, authorAssociation: 'NONE',
  headRepository: { nameWithOwner: 'lantern/pantry' },
  labels: { nodes: [{ name: 'feature' }] },
  reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [{ ...openThread([note(BEN, '10:00', 'NONE')]), isResolved: true }] },
  latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', submittedAt: at('09:30'), commit: { oid: OLDER }, author: BEN }] },
  files: { nodes: [{ path: 'src/hours.js', changeType: 'MODIFIED' }], pageInfo: { hasNextPage: false } },
  reviews: { nodes: [{ author: PIPELINE, commit: { oid: HEAD }, body: `Fine. <!-- hack-review sha=${HEAD} -->` }] },
  comments: { pageInfo: { hasPreviousPage: false },
    nodes: [{ author: BEN, authorAssociation: 'NONE', body: 'Nice!', createdAt: at('09:00') }] },
  commits: { nodes: [{ commit: {
    oid: HEAD,
    checkSuites: { pageInfo: { hasPreviousPage: false }, nodes: [suite('web', 'SUCCESS')] },
    statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: [
      { context: 'ci', state: 'SUCCESS', description: `passed with main ${MAIN}`,
        targetUrl: 'https://github.com/lantern/pantry/actions/runs/71', createdAt: at('11:50'), isRequired: true },
      { context: 'hack-merge', state: 'PENDING', description: 'waiting: ci is running',
        targetUrl: null, createdAt: at('11:40'), isRequired: false },
      checkRun('unit'),
    ] } },
  } }] },
});

// Changes of that pull request.
const same = () => {};
const all = (...changes) => (pr) => changes.forEach((change) => change(pr));
const set = (values) => (pr) => Object.assign(pr, values);
const commitOf = (pr) => pr.commits.nodes[0].commit;
const contextsOf = (pr) => commitOf(pr).statusCheckRollup.contexts;
const label = (name) => (pr) => pr.labels.nodes.push({ name });
const ci = (values) => (pr) => Object.assign(contextsOf(pr).nodes[0], values);
const check = (...values) => (pr) => contextsOf(pr).nodes.push(checkRun(...values));
// A run of a workflow of the team: its name, the result of the whole run, and its id or event.
const run = (...values) => (pr) => commitOf(pr).checkSuites.nodes.push(suite(...values));
const thread = (author, association = 'NONE', ...replies) => (pr) =>
  pr.reviewThreads.nodes.push(openThread([note(author, '10:30', association), ...replies]));
const opinion = (state, author, oid = HEAD, time = '11:30') => (pr) =>
  pr.latestOpinionatedReviews.nodes.push({ state, submittedAt: at(time), commit: { oid }, author });
const reviews = (...list) => (pr) => { pr.reviews.nodes = list; };
const review = (author, oid = HEAD) => ({ author, commit: { oid }, body: `Fine. <!-- hack-review sha=${oid} -->` });
// A check and a status of other services. Branch protection requires them.
const preview = (conclusion, values) =>
  check('preview', { conclusion, isRequired: true, checkSuite: { workflowRun: null }, ...values });
const deploy = (state) => (pr) =>
  contextsOf(pr).nodes.push({ context: 'deploy', state, createdAt: at('11:00'), isRequired: true });
const files = (...paths) => (pr) => { pr.files.nodes = paths.map((path) => ({ path })); };
const comment = (author, body, time) => (pr) =>
  pr.comments.nodes.push({ author, authorAssociation: 'NONE', body, createdAt: at(time) });
const call = (sha, author = PIPELINE, reason = 'push refused') =>
  comment(author, `needs human: ${reason}. <!-- hack-needs-human sha=${sha} -->`, '11:00');
const answered = (pr) => pr.reviewThreads.nodes[0].comments.nodes.push(note(BEN, '11:30', 'NONE'));
const attempt = (time, author = PIPELINE, sha = OLDER, pushed = false) =>
  comment(author, `Look at the log. <!-- hack-fix sha=${sha} reason=ci pushed=${pushed} -->`, time);
const by = (author, authorAssociation = 'NONE') => set({ author, authorAssociation });
const fork = set({ headRepository: { nameWithOwner: 'passer-by/pantry' } });
const conflict = set({ mergeable: 'CONFLICTING' });
const lateReport = ci({ createdAt: at('11:44') });
const olderMain = ci({ description: `passed with main ${OLDER}` });

const COMPUTING = 'GitHub is still computing whether it can merge';
const OUTSIDER = 'was opened by someone outside the team';
const OUTSIDE = 'a comment by someone outside the team is open: a teammate must resolve it';
const PERSON = 'a person must approve or merge it: ';
const GUARDED = `${PERSON}it changes how the pipeline or the agents work: `;
const DEMO = 'it targets demo, so the bots leave it alone';
const UNTESTED = 'nobody tested the fix with lint, because these workflows start only when a person pushes';
const PAUSED = 'everything is paused, see the board issue';

// [what must happen, change of the facts, arguments, action, reason, more of the result]. Without the last one, hold and
// stale_label must be false.
const TABLES = {
  'ready to merge': [
    ['merges what is tested with the present main and reviewed', same, {}, 'merge', '', {
      reviewed: true, attempts: 0, head: HEAD, ref: '12-opening-hours', base_tip: MAIN, author: 'lantern-ada',
      shown: 'pending waiting: ci is running' }],
    ['tests again after main has moved, and the queue waits', olderMain, {}, 'retest', 'tested with an older main', { hold: true }],
    ['tests again when the status does not say with which main', ci({ description: null }), {},
      'retest', 'tested with an older main', { hold: true }],
    ['shows nothing before the first status hack-merge', (pr) => contextsOf(pr).nodes.splice(1, 1), {},
      'merge', '', { shown: ' ' }],
  ],

  'nothing to do for the pipeline': [
    ['merged', set({ state: 'MERGED' }), {}, 'none', 'merged'],
    ['merged by a person as a draft', set({ state: 'MERGED', isDraft: true }), {}, 'none', 'merged'],
    ['merged by the person who was called', all(label('needs-human'), call(HEAD), set({ state: 'MERGED' })), {}, 'none', 'merged'],
    ['closed', set({ state: 'CLOSED' }), {}, 'none', 'closed'],
    ['draft', set({ isDraft: true }), {}, 'none', 'it is a draft'],
    ['draft for another branch', set({ isDraft: true, baseRefName: 'demo' }), {}, 'none', 'it is a draft'],
    ['another branch than main', set({ baseRefName: 'demo' }), {}, 'none', DEMO],
    ['another branch while everything is paused', set({ baseRefName: 'demo' }), { paused: true }, 'none', DEMO],
    ['label pause', label('pause'), {}, 'none', 'the label pause is set'],
    ['label Pause, as the repository spells it', label('Pause'), {}, 'none', 'the label pause is set'],
    ['everything is paused', same, { paused: true }, 'none', PAUSED],
    ['paused, and the label needs-human too', all(label('needs-human'), call(OLDER)), { paused: true },
      'none', PAUSED, { stale_label: true }],
  ],

  'label needs-human': [
    ['set by a person: stays', label('needs-human'), {}, 'none', 'needs-human'],
    ['set by a person: not even a conflict is touched', all(label('needs-human'), conflict), {}, 'none', 'needs-human'],
    ['set by the bots for this commit: stays', all(label('needs-human'), call(HEAD)), {}, 'none', 'needs-human'],
    ['set by the bots, and everything is paused: stays', all(label('needs-human'), call(HEAD)), { paused: true },
      'none', 'needs-human'],
    ['set by the bots, and the label pause too: stays', all(label('needs-human'), call(HEAD), label('pause')), {},
      'none', 'needs-human'],
    ['set by the bots, and then a draft: stays', all(label('needs-human'), call(HEAD), set({ isDraft: true })), {},
      'none', 'needs-human'],
    ['set by the bots for an older commit: goes', all(label('needs-human'), call(OLDER)), {}, 'merge', '', { stale_label: true }],
    ['a call typed by a person does not make the label one of the bots',
      all(label('needs-human'), call(OLDER, ADA)), {}, 'none', 'needs-human'],
    ['the newest call counts', all(label('needs-human'), call(OLDER), call(HEAD)), {}, 'none', 'needs-human'],
    ['an answer of the team in an open thread takes it off',
      all(label('needs-human'), call(HEAD), thread(PIPELINE, 'NONE', note(BEN, '11:30', 'NONE'))), {},
      'fix', 'review', { stale_label: true }],
    ['an answer from before the call does not',
      all(label('needs-human'), call(HEAD), thread(PIPELINE, 'NONE', note(BEN, '10:45', 'NONE'))), {}, 'none', 'needs-human'],
    ['an answer from before the last attempt does not',
      all(label('needs-human'), call(HEAD), attempt('11:45'), thread(PIPELINE, 'NONE', note(BEN, '11:30', 'NONE'))), {},
      'none', 'needs-human'],
    ['an answer of a bot does not',
      all(label('needs-human'), call(HEAD), thread(BEN, 'NONE', note(PIPELINE, '11:30', 'NONE'))), {}, 'none', 'needs-human'],
    ['an answer of a stranger does not',
      all(label('needs-human'), call(HEAD), thread(PIPELINE, 'NONE', note(STRANGER, '11:30', 'NONE'))), {}, 'none', 'needs-human'],
    ['an answer in a thread that is resolved now takes it off too', all(label('needs-human'), call(HEAD), answered), {},
      'merge', '', { stale_label: true }],
    ['the call was about open threads, and all are resolved without an answer',
      all(label('needs-human'), call(HEAD, PIPELINE, 'answer and resolve the open review threads: src/hours.js:5')), {},
      'merge', '', { stale_label: true }],
    ['the fix bot gave up on the threads, and only one of a stranger is open',
      all(label('needs-human'), call(HEAD, PIPELINE, 'the fix bot used its 3 attempts (review)'), thread(STRANGER)), {},
      'wait', OUTSIDE, { stale_label: true }],
    ['the call was about open threads, and one of them is still open',
      all(label('needs-human'), call(HEAD, PIPELINE, 'answer and resolve the open review threads: src/hours.js:5'),
        thread(PIPELINE)), {}, 'none', 'needs-human'],
    ['nobody tested the fix: an answer does not take it off, or it would merge untested',
      all(label('needs-human'), call(HEAD, PIPELINE, UNTESTED), answered), {}, 'none', 'needs-human'],
    ['nobody tested the fix: an approval of this commit after the call does',
      all(label('needs-human'), call(HEAD, PIPELINE, UNTESTED), opinion('APPROVED', BEN)), {}, 'merge', '', { stale_label: true }],
    ['an approval from before the call does not',
      all(label('needs-human'), call(HEAD), opinion('APPROVED', BEN, HEAD, '10:45')), {}, 'none', 'needs-human'],
    ['without the label a call for an older commit means nothing', call(OLDER), {}, 'merge', ''],
  ],

  forks: [
    ['a person decides', fork, {}, 'human', 'comes from a fork'],
    ['a person was called for this commit', all(fork, label('needs-human'), call(HEAD)), {}, 'none', 'needs-human'],
    ['a person was called for an older commit: not again after every push', all(fork, label('needs-human'), call(OLDER)), {},
      'none', 'needs-human'],
    ['the deleted repository of a fork', set({ headRepository: null }), {}, 'human', 'comes from a fork'],
  ],

  'who opened it': [
    ['a member of the organization who is not in the team: a person decides', by(STRANGER, 'MEMBER'), {}, 'human', OUTSIDER],
    ['such a member, and somebody of the team approved: still a person', all(by(STRANGER, 'MEMBER'), opinion('APPROVED', BEN)), {},
      'human', OUTSIDER],
    ['such a member, and a conflict: no work for the fix bot', all(by(STRANGER, 'MEMBER'), conflict), {}, 'human', OUTSIDER],
    ['such a member, and a person was called: not again after a push',
      all(by(STRANGER, 'MEMBER'), label('needs-human'), call(OLDER)), {}, 'none', 'needs-human'],
    ['a stranger: a person decides', by(STRANGER), {}, 'human', OUTSIDER],
    ['a stranger, and GitHub does not say what he is to the repository', by(STRANGER, null), {}, 'human', OUTSIDER],
    ['a deleted account: a person decides', by(null), {}, 'human', OUTSIDER],
    ['a person who is called github-actions: a person decides', by(person('github-actions')), {}, 'human', OUTSIDER],
    ['somebody from team.tsv, in other letter case: merges', by(person('Lantern-Ada')), {}, 'merge', ''],
    ['a collaborator: merges', by(person('helper'), 'COLLABORATOR'), {}, 'merge', ''],
  ],

  'what GitHub knows about the commit': [
    ['conflict: work for the fix bot', conflict, {}, 'fix', 'conflict'],
    ['conflict, and no fix bot', conflict, { fixer: 'none' }, 'wait', 'conflict; the fix bot is off'],
    ['conflict, and the checks are those of the commit before',
      all(conflict, (pr) => { commitOf(pr).oid = OLDER; }), {}, 'fix', 'conflict'],
    ['not yet known whether it can merge', set({ mergeable: 'UNKNOWN' }), {}, 'wait', COMPUTING],
    ['not yet known, and more than 100 threads',
      all(set({ mergeable: 'UNKNOWN' }), (pr) => { pr.reviewThreads.pageInfo.hasNextPage = true; }), {}, 'wait', COMPUTING],
    ['the checks are those of the commit before', (pr) => { commitOf(pr).oid = OLDER; }, {},
      'wait', 'GitHub is still taking in the last push'],
    ['more than 100 threads', (pr) => { pr.reviewThreads.pageInfo.hasNextPage = true; }, {},
      'human', 'has more than 100 checks or review threads'],
    ['more than 100 checks', (pr) => { contextsOf(pr).pageInfo.hasNextPage = true; }, {},
      'human', 'has more than 100 checks or review threads'],
    ['more than 100 runs of workflows', (pr) => { commitOf(pr).checkSuites.pageInfo.hasPreviousPage = true; }, {},
      'human', 'has more than 100 checks or review threads'],
    ['more than 100 comments hide the attempts of the fix bot: it does not begin again, not even with a conflict',
      all(conflict, (pr) => { pr.comments.pageInfo.hasPreviousPage = true; }), {}, 'human', 'has more than 100 comments'],
  ],

  'the status of the tests': [
    ['failed', ci({ state: 'FAILURE' }), {}, 'fix', 'ci'],
    ['could not be planned: tested again, and no fix is paid', ci({ state: 'ERROR' }), {}, 'ci', 'the tests could not be planned'],
    ['failed, and no fix bot', ci({ state: 'FAILURE' }), { fixer: 'none' }, 'wait', 'ci; the fix bot is off'],
    ['missing', (pr) => contextsOf(pr).nodes.shift(), {}, 'ci', 'ci has not started'],
    ['missing under the name in the settings', same, { check: 'build' }, 'ci', 'build has not started'],
    ['no checks at all', (pr) => { commitOf(pr).statusCheckRollup = null; }, {}, 'ci', 'ci has not started'],
    ['running', ci({ state: 'PENDING', description: `testing with main ${MAIN}` }), {}, 'wait', 'ci is running'],
    ['running for 30 minutes', ci({ state: 'PENDING', createdAt: at('11:30') }), {}, 'wait', 'ci is running'],
    ['running for more than 30 minutes', ci({ state: 'PENDING', createdAt: at('11:29') }), {}, 'ci', 'ci has stopped reporting'],
    ['running again: the queue waits', ci({ state: 'PENDING', description: `re-testing with main ${MAIN}` }), {},
      'wait', 'ci is running', { hold: true }],
    ['running again, but the review is missing: the queue goes on',
      all(ci({ state: 'PENDING', description: `re-testing with main ${MAIN}` }), reviews()), {},
      'wait', 'ci is running', { reviewed: false }],
    ['the newest one counts, in whatever order GitHub lists them, even without branch protection',
      all(ci({ isRequired: false }), (pr) => contextsOf(pr).nodes.unshift(
        contextsOf(pr).nodes[0], { ...contextsOf(pr).nodes[0], state: 'PENDING', createdAt: at('11:55') })), {},
      'wait', 'ci is running'],
    ['a state that does not exist yet is not a pass, even without branch protection',
      ci({ state: 'EXPECTED', isRequired: false }), {}, 'wait', 'ci is running'],
  ],

  'the workflows of the team': [
    ['failed', run('e2e', 'FAILURE'), {}, 'fix', 'ci', { failed_runs: '71' }],
    ['ran out of time', run('e2e', 'TIMED_OUT'), {}, 'fix', 'ci', { failed_runs: '71' }],
    ['failed, and a thread is open: first the test', all(run('e2e', 'FAILURE'), thread(BEN)), {}, 'fix', 'ci'],
    ['cancelled, perhaps before its first job', run('e2e', 'CANCELLED'), {}, 'wait', 'e2e was cancelled'],
    ['cancelled for a push, because the run for the pull request took its place and passed',
      all(run('e2e', 'CANCELLED', { event: 'push' }), run('e2e', 'SUCCESS', { databaseId: 72 })), {}, 'merge', ''],
    ['passed, and a later run for the same event was cancelled',
      all(run('e2e', 'SUCCESS'), run('e2e', 'CANCELLED', { databaseId: 72 })), {}, 'wait', 'e2e was cancelled'],
    ['not ended: it is queued, or between two jobs', run('e2e', null), {}, 'wait', 'e2e is running'],
    ['a job that may fail has failed: the run counts as passed', check('lint', { conclusion: 'FAILURE' }), {}, 'merge', ''],
    ['GitHub cannot start it: that stops no merge', run('e2e', 'STARTUP_FAILURE'), {}, 'merge', ''],
    ['failed twice and passed later, whatever the order of the list',
      all(run('e2e', 'FAILURE'), run('e2e', 'SUCCESS', { databaseId: 73 }), run('e2e', 'FAILURE', { databaseId: 72 })), {},
      'merge', ''],
    ['failed, and a later run tested nothing', all(run('e2e', 'FAILURE'), run('e2e', 'SKIPPED', { databaseId: 73 })), {},
      'fix', 'ci', { failed_runs: '71' }],
    ['failed for one event and passed for another, and a second one failed',
      all(run('e2e', 'FAILURE', { event: 'push' }), run('e2e', 'SUCCESS', { databaseId: 72 }),
        run('lint', 'FAILURE', { databaseId: 73 })), {}, 'fix', 'ci', { failed_runs: '71 73' }],
    ['failed, and a later one with the same name in another file passed',
      all(run('CI', 'FAILURE', { file: 1 }), run('CI', 'SUCCESS', { file: 2, databaseId: 72 })), {}, 'fix', 'ci',
      { failed_runs: '71' }],
    ['failed, another one passed, and GitHub does not say the numbers of their files',
      all(run('e2e', 'FAILURE', { file: null }), run('lint', 'SUCCESS', { file: null, databaseId: 72 })), {}, 'fix', 'ci'],
    ['a workflow of the pipeline is not one of the team', run('hack-review', 'FAILURE'), {}, 'merge', '', { failed_runs: '' }],
    ['a check suite of an app is not one of the team',
      (pr) => commitOf(pr).checkSuites.nodes.push({ conclusion: 'FAILURE', workflowRun: null }), {}, 'merge', ''],
    ['GitHub gives no name for it', run(null, null), {}, 'wait', 'a workflow is running'],
    ['a name with characters that pr_verdict uses as separators', run('web\ttests\u001f1\r\n2', 'CANCELLED'), {},
      'wait', 'web tests 1  2 was cancelled'],
    ['held back by GitHub: a person must release it', run('e2e', 'ACTION_REQUIRED'), {},
      'wait', 'e2e waits for approval on the pull request page'],
    ['held back, and a thread is open: the fix bot goes on first', all(run('e2e', 'ACTION_REQUIRED'), thread(PIPELINE)), {},
      'fix', 'review'],
    ['held back, and the review is missing: that comes first', all(run('e2e', 'ACTION_REQUIRED'), reviews()), {},
      'wait', 'review of c81e728'],
  ],

  'open threads: whoever opened it decides': [
    ['the review bot', thread(PIPELINE), {}, 'fix', 'review'],
    ['the review bot, with [bot] in the login', thread(app('github-actions[bot]')), {}, 'fix', 'review'],
    ['the review bot, and no fix bot', thread(PIPELINE), { fixer: 'none' }, 'wait', 'review; the fix bot is off'],
    ['somebody from team.tsv', thread(BEN), {}, 'fix', 'review'],
    ['somebody from team.tsv, in other letter case', thread(person('Lantern-Ben')), {}, 'fix', 'review'],
    ['a collaborator', thread(person('helper'), 'COLLABORATOR'), {}, 'fix', 'review'],
    ['the owner', thread(person('landlord'), 'OWNER'), {}, 'fix', 'review'],
    ['a member of the organization who is not in the team', thread(STRANGER, 'MEMBER'), {}, 'wait', OUTSIDE],
    ['a stranger', thread(STRANGER), {}, 'wait', OUTSIDE],
    ['a stranger, and the review bot answered', thread(STRANGER, 'NONE', note(PIPELINE, '11:30', 'NONE')), {}, 'wait', OUTSIDE],
    ['a stranger, and in another thread somebody of the team', all(thread(STRANGER), thread(BEN)), {}, 'fix', 'review'],
    ['another app, even when it can push', thread(app('style-bot'), 'COLLABORATOR'), {}, 'wait', OUTSIDE],
    ['a person who is called github-actions', thread(person('github-actions')), {}, 'wait', OUTSIDE],
    ['a deleted account', thread(null), {}, 'wait', OUTSIDE],
    ['a thread without a comment', (pr) => pr.reviewThreads.nodes.push(openThread([])), {}, 'wait', OUTSIDE],
    ['the app from the settings', thread(app('review-app')), { reviewer: 'other', reviewer_login: 'review-app[bot]' },
      'fix', 'review'],
    ['the person from the settings', thread(person('Rita')), { reviewer: 'other', reviewer_login: 'rita' }, 'fix', 'review'],
    ['an app with the name of the person from the settings', thread(app('rita')), { reviewer: 'other', reviewer_login: 'rita' },
      'wait', OUTSIDE],
    ['an app without a name, and no reviewer in the settings', thread(app('')), { reviewer: 'none', reviewer_login: '' },
      'wait', OUTSIDE],
  ],

  'changes requested': [
    ['by a person', opinion('CHANGES_REQUESTED', BEN), {}, 'wait', 'changes requested by @lantern-ben'],
    ['by one person while another approved',
      all(opinion('APPROVED', BEN), opinion('CHANGES_REQUESTED', person('lantern-cleo'))), {},
      'wait', 'changes requested by @lantern-cleo'],
    ['by a person on an older commit', opinion('CHANGES_REQUESTED', BEN, OLDER), {}, 'wait', 'changes requested by @lantern-ben'],
    ['by a deleted account', opinion('CHANGES_REQUESTED', null), {}, 'wait', 'changes requested by @'],
    ['by an app: its threads say what to do', opinion('CHANGES_REQUESTED', app('style-bot')), {}, 'merge', ''],
  ],

  'the review': [
    ['missing: the bot has 15 minutes', all(reviews(), ci({ createdAt: at('11:45') })), {},
      'wait', 'review of c81e728', { reviewed: false }],
    ['missing for longer: started again', all(reviews(), lateReport), {},
      'review', 'review of c81e728 is missing', { reviewed: false }],
    ['missing, and a workflow of the team still runs', all(reviews(), run('e2e', null)), {}, 'wait', 'e2e is running'],
    ['of an older commit', reviews(review(PIPELINE, OLDER)), {}, 'wait', 'review of c81e728'],
    ['with a marker that a person typed', reviews(review(ADA)), {}, 'wait', 'review of c81e728'],
    ['by a person who is called github-actions', reviews(review(person('github-actions'))), {}, 'wait', 'review of c81e728'],
    ['by the bot, with [bot] in the login', reviews(review(app('github-actions[bot]'))), {}, 'merge', '', { reviewed: true }],
    ['switched off', reviews(), { reviewer: 'none' }, 'merge', '', { reviewed: true }],
    ['a person approved this commit', all(reviews(), opinion('APPROVED', BEN)), {}, 'merge', '', { reviewed: true }],
    ['the author approved', all(reviews(), opinion('APPROVED', ADA)), {}, 'wait', 'review of c81e728'],
    ['the author approved, in other letter case', all(reviews(), opinion('APPROVED', person('Lantern-Ada'))), {},
      'wait', 'review of c81e728'],
    ['an app approved', all(reviews(), opinion('APPROVED', app('style-bot'))), {}, 'wait', 'review of c81e728'],
    ['the app from the settings reviewed', reviews(review(app('Review-App'))),
      { reviewer: 'other', reviewer_login: 'review-app[bot]' }, 'merge', '', { reviewed: true }],
    ['the app from the settings reviewed an older commit', reviews(review(app('review-app'), OLDER)),
      { reviewer: 'other', reviewer_login: 'review-app[bot]' }, 'wait', 'review of c81e728'],
    ['a person with the name of the app from the settings', reviews(review(person('review-app'))),
      { reviewer: 'other', reviewer_login: 'review-app[bot]' }, 'wait', 'review of c81e728'],
    ['the person from the settings reviewed', reviews(review(person('Rita'))),
      { reviewer: 'other', reviewer_login: 'rita' }, 'merge', '', { reviewed: true }],
  ],

  'what does not merge without a person': [
    ['opened by an app', by(app('dependabot')), {}, 'wait', `${PERSON}opened by the app dependabot`],
    ['opened by an app and approved', all(by(app('dependabot')), opinion('APPROVED', BEN)), {}, 'merge', ''],
    ['opened by a workflow of the team', by(PIPELINE), {}, 'wait', `${PERSON}opened by the app github-actions`],
    ...['.hack/config', '.github/workflows/web.yml', 'tools/task', 'tools/lib/hack-common.sh', 'web/.gitattributes', 'AGENTS.md',
      '.claude/settings.json', '.HACK/config'].map(
      (path) => [`changes ${path}`, files('src/hours.js', path), {}, 'wait', GUARDED + path]),
    ['changes .hack/config, written with the sign for Kelvin: a Mac takes it for the same file', files('.hac\u212a/config'), {},
      'wait', `${GUARDED}.hac\u212a/config`],
    ['changes many of these files: the first three are named', files('.hack/a', '.hack/b', 'web/x.js', '.hack/c', '.hack/d'), {},
      'wait', `${GUARDED}.hack/a, .hack/b, .hack/c`],
    ['changes files with similar names: merges',
      files('.hackathon/plan.txt', 'web/agents.md.txt', 'tools/test.sh', 'tools/lib/hours.sh', 'src/.hack/config'), {},
      'merge', ''],
    ['changes the pipeline and is approved', all(files('.hack/config'), opinion('APPROVED', BEN)), {}, 'merge', ''],
    ['changes more than 100 files', (pr) => { pr.files.pageInfo.hasNextPage = true; }, {},
      'wait', `${PERSON}it changes more than 100 files`],
    ['changes more than 100 files and is approved',
      all((pr) => { pr.files.pageInfo.hasNextPage = true; }, opinion('APPROVED', BEN)), {}, 'merge', ''],
    ['changes the pipeline, and main has moved', all(files('.hack/config'), olderMain), {}, 'wait', `${GUARDED}.hack/config`],
  ],

  'branch protection asks for more than ci': [
    ['a check of another service has not ended', preview(null), {}, 'wait', 'preview is running'],
    ['it has failed', preview('FAILURE'), {}, 'wait', 'preview failed, and the branch protection requires it'],
    ['it found nothing to test', all(preview('NEUTRAL'), preview('SKIPPED', { name: 'docs' })), {}, 'merge', ''],
    ['it failed twice and passed later',
      all(preview('FAILURE'), preview('SUCCESS', { startedAt: at('11:20') }), preview('FAILURE')), {}, 'merge', ''],
    ['it passed first and waits for its second start', all(preview(null, { startedAt: null }), preview('SUCCESS')), {},
      'wait', 'preview is running'],
    ['a status has not ended, and main has moved: nothing is tested again', all(deploy('PENDING'), olderMain), {},
      'wait', 'deploy is running'],
    ['a status has failed', deploy('ERROR'), {}, 'wait', 'deploy failed, and the branch protection requires it'],
    ['a check of another service has failed, but is not required', preview('FAILURE', { isRequired: false }), {}, 'merge', ''],
    ['a job of the pipeline is required: it does not wait for itself', check('route', { conclusion: null, isRequired: true }), {},
      'merge', ''],
    ['an approval is missing', set({ reviewDecision: 'REVIEW_REQUIRED' }), {},
      'wait', 'the branch protection asks for an approving review'],
  ],

  'attempts of the fix bot': [
    ['it found nothing to change, and ci is red again', all(ci({ state: 'FAILURE' }), attempt('11:10', PIPELINE, HEAD)), {},
      'human', 'ci is still red, and the fix bot found nothing to change', { attempts: 1 }],
    ['it found nothing to change, and a workflow of the team is red again',
      all(run('e2e', 'FAILURE'), attempt('11:10', PIPELINE, HEAD)), {},
      'human', 'ci is still red, and the fix bot found nothing to change', { attempts: 1 }],
    ['it failed, so it did not look for a cause', all(ci({ state: 'FAILURE' }), attempt('11:10', PIPELINE, HEAD, 'failed')), {},
      'fix', 'ci', { attempts: 1 }],
    ['it pushed this commit, and ci is red', all(ci({ state: 'FAILURE' }), attempt('11:10', PIPELINE, HEAD, true)), {},
      'fix', 'ci', { attempts: 1 }],
    ['it found nothing to change in an older commit', all(ci({ state: 'FAILURE' }), attempt('11:10')), {},
      'fix', 'ci', { attempts: 1 }],
    ['it found nothing to change, and since then somebody took the label off',
      all(ci({ state: 'FAILURE' }), attempt('10:10', PIPELINE, HEAD), call(HEAD)), {}, 'fix', 'ci', { attempts: 0 }],
    ['two are used', all(conflict, attempt('11:10'), attempt('11:20')), {}, 'fix', 'conflict', { attempts: 2 }],
    ['all are used', all(conflict, attempt('11:10'), attempt('11:20'), attempt('11:30')), {},
      'human', 'the fix bot used its 3 attempts (conflict)', { attempts: 3 }],
    ['all are used, as many as the settings say', all(ci({ state: 'FAILURE' }), attempt('11:10')), { max_fix: 1 },
      'human', 'the fix bot used its 1 attempts (ci)', { attempts: 1 }],
    ['all are used, but the fix bot is off', all(conflict, attempt('11:10')), { max_fix: 1, fixer: 'none' },
      'wait', 'conflict; the fix bot is off', { attempts: 1 }],
    ['those from before the last call for a person do not count',
      all(conflict, attempt('10:10'), attempt('10:20'), attempt('10:30'), call(OLDER), attempt('11:10')), {},
      'fix', 'conflict', { attempts: 1 }],
    ['a marker typed by a person does not count', all(conflict, attempt('11:10', ADA)), { max_fix: 1 },
      'fix', 'conflict', { attempts: 0 }],
    ['nor one of a person who is called github-actions', all(conflict, attempt('11:10', person('github-actions'))), { max_fix: 1 },
      'fix', 'conflict', { attempts: 0 }],
  ],
};

// A null in one of these must stop the merge, with a reason or with an error of jq: then pr_verdict fails.
const NEEDED = ['state', 'mergeable', 'headRefOid', 'baseRefName', 'baseRef', 'headRepository', 'author', 'commits',
  'commits.nodes.0.commit', 'commits.nodes.0.commit.oid', 'commits.nodes.0.commit.statusCheckRollup',
  'commits.nodes.0.commit.statusCheckRollup.contexts.nodes', 'commits.nodes.0.commit.statusCheckRollup.contexts.nodes.0.state',
  'commits.nodes.0.commit.statusCheckRollup.contexts.nodes.0.context',
  'commits.nodes.0.commit.statusCheckRollup.contexts.nodes.0.description', 'reviews', 'reviews.nodes.0.author'];
const without = (path) => (pr) => {
  const names = path.split('.');
  const last = names.pop();
  names.reduce((part, name) => part[name], pr)[last] = null;
};

function verdicts(cases) {
  const trust = /^TRUST_JQ='([^']+)'$/m.exec(read('pr-lib.sh'))[1];
  const names = Object.keys(ARGS).map((name) => `$${name}`).join(', ');
  const program = `.[] | . as {$facts, $args} | $args as {${names}} |
    try ($facts | ${trust}\n${read('verdict.jq')}) catch {error: .}`;
  const input = cases.map(([change, args]) => {
    const pr = structuredClone(ready());
    change(pr);
    return { facts: { data: { repository: { pullRequest: pr } } }, args: { ...ARGS, ...args } };
  });
  const jq = spawnSync('jq', ['-c', program], { input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(jq.stderr, '');
  return jq.stdout.trim().split('\n').map((line) => JSON.parse(line));
}

const rows = Object.values(TABLES).flat();
const results = verdicts([...rows.map(([, change, args]) => [change, args]), ...NEEDED.map((path) => [without(path), {}])]);

for (const [title, table] of Object.entries(TABLES)) {
  describe(title, () => {
    for (const row of table) {
      const [what, , , action, reason, more] = row;
      test(what, () => {
        const result = results[rows.indexOf(row)];
        const expected = { action, reason, hold: false, stale_label: false, ...more };
        const compared = Object.fromEntries(Object.keys(expected).map((name) => [name, result[name]]));
        assert.deepEqual(compared, expected, result.error ?? '');
      });
    }
  });
}

test('a fact that is missing never leads to a merge', () => {
  const merged = NEEDED.filter((path, i) => results[rows.length + i].action === 'merge');
  assert.deepEqual(merged, []);
});

test('the pull request of these tests has exactly the fields that facts.graphql asks for', () => {
  const words = read('facts.graphql').replace(/#.*|\([^)]*\)/g, '').replace(/\.{3} on \w+/g, '...').match(/\.{3}|\w+|[{}]/g);
  const asked = new Set();
  const parents = [];
  let last = '';
  for (const word of words) {
    if (word === '{') parents.push(last);
    else if (word === '}') parents.pop();
    else {
      last = word === '...' ? '' : word;
      asked.add([...parents, last].filter(Boolean).join('.'));
    }
  }
  const fields = (value, path) => {
    if (Array.isArray(value)) return value.flatMap((item) => fields(item, path));
    if (value === null || typeof value !== 'object') return [path];
    return [path, ...Object.entries(value).flatMap(([name, part]) => fields(part, `${path}.${name}`))];
  };
  const given = new Set(['query', 'query.repository', ...fields(ready(), 'query.repository.pullRequest')]);
  assert.deepEqual([...given].sort(), [...asked].sort());
});
