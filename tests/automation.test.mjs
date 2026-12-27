import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { git, remove, write } from '../atelier/common.mjs';

const script = resolve('atelier/automation.mjs');
const branch = 'automation/skill-updates';

// Only gh is simulated. Run the published entry point, git pushes and retries in fresh clones.
const intercept = `
  import childProcess from 'node:child_process';
  import { appendFileSync, readFileSync } from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  const execute = childProcess.execFileSync;
  childProcess.execFileSync = (program, args, options) => {
    if (program !== 'gh') return execute(program, args, options);
    const state = JSON.parse(readFileSync('../response.json', 'utf8'));
    if (args[1] === 'list') return JSON.stringify(args[0] === 'pr' ? state.prs : []);
    appendFileSync('../calls.txt', JSON.stringify(args) + '\\n');
    if (args[1] === 'create' && state.fail) throw Error('simulated outage');
    return '';
  };
  syncBuiltinESMExports();
`;

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'atelier-automation-'));
  t.after(() => remove(root));
  const origin = join(root, 'origin.git');
  const main = join(root, 'source');
  const job = join(root, 'job');
  const callsFile = join(root, 'calls.txt');
  const ref = 'refs/heads/' + branch;
  git(root, 'init', '--bare', '-b', 'main', origin);
  git(root, 'init', '-b', 'main', main);
  git(main, 'remote', 'add', 'origin', pathToFileURL(origin).href);
  git(main, 'config', 'user.email', 'fixture@example.com');
  git(main, 'config', 'user.name', 'Fixture');
  git(main, 'config', 'commit.gpgsign', 'false');
  const skill = 'skills/sample/SKILL.md';
  for (const file of [skill, 'upstream/pstack/README.md', 'licenses/matt.txt', 'atelier.lock.json',
    '.codex-plugin/plugin.json', '.claude-plugin/plugin.json']) write(join(main, file), 'base\n');

  function commit(file, content, destination = 'main') {
    write(join(main, file), content + '\n');
    git(main, 'add', '-A');
    git(main, 'commit', '-qm', content);
    git(main, 'push', 'origin', 'HEAD:refs/heads/' + destination);
  }

  commit('README.md', 'base');
  const head = () => git(origin, 'rev-parse', ref);
  const bot = body => ({
    number: 12, author: { login: 'app/github-actions' }, state: 'OPEN',
    baseRefName: 'main', isCrossRepository: false, headRefOid: head(), body
  });
  function run(content, prs = [], fail = false, prepare) {
    remove(job);
    git(root, 'clone', '-q', '--depth=1', pathToFileURL(origin).href, job);
    write(join(job, skill), content + '\n');
    if (prepare) prepare(job);
    write(join(root, 'report.txt'), 'upstream ' + content);
    write(join(root, 'response.json'), JSON.stringify({ prs, fail }));
    write(callsFile, '');
    const result = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(intercept),
      script, '../no-inventory', '../report.txt', 'success'
    ], { cwd: job, encoding: 'utf8', timeout: 30000 });
    assert.ifError(result.error);
    const calls = fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    return { ...result, calls };
  }
  function ok(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.calls;
  }
  function open() {
    const [create] = ok('updated');
    assert.deepEqual(create.slice(0, 2), ['pr', 'create']);
    return bot(create[create.indexOf('--body') + 1]);
  }
  return { commit, head, run, ok, main, open };
}

test('a proposed role move includes both managed paths and excludes personal agents', t => {
  const { commit, main, ok, head } = fixture(t);
  const active = 'agents/comment-sicko.md';
  const inactive = 'adapters/inactive-roles/comment-sicko.md';
  commit(active, 'role');
  ok('base', [], false, job => {
    remove(join(job, active));
    write(join(job, inactive), 'role\n');
    write(join(job, 'agents/mine.md'), 'personal');
  });
  git(main, 'fetch', 'origin', branch);
  const paths = git(main, 'ls-tree', '-r', '--name-only', head()).split('\n');
  assert.ok(paths.includes(inactive));
  assert.ok(!paths.includes(active) && !paths.includes('agents/mine.md'));
});

test('post-push outage retries PR creation against the same branch without overwriting it', t => {
  const { run, ok, head } = fixture(t);
  const failure = run('updated', [], true);
  assert.match(failure.stderr, /simulated outage/);
  const original = head();
  assert.deepEqual(ok('updated').map(args => args.slice(0, 2)), [['pr', 'create']]);
  assert.equal(head(), original);
});

test('unchanged upstream stays quiet across unrelated main changes and a closed review', t => {
  const { open, ok, commit, head } = fixture(t);
  const pr = open();
  commit('README.md', 'documentation only');
  assert.deepEqual(ok('updated', [pr]), []);
  assert.deepEqual(ok('updated', [{ ...pr, state: 'CLOSED' }]), []);
  assert.equal(head(), pr.headRefOid);
  assert.deepEqual(ok('different', [pr]).map(args => args.slice(0, 3)), [['pr', 'edit', '12']]);
});

test('withdrawal closes only the matching open automated review', t => {
  const { open, ok, head } = fixture(t);
  const pr = open();
  const actions = ok('base', [pr]);
  assert.deepEqual(actions.filter(args => args[1] !== 'edit').map(args => args.slice(0, 3)), [['pr', 'close', '12']]);
  assert.deepEqual(ok('base', [{ ...pr, state: 'CLOSED' }]), []);
  assert.equal(head(), pr.headRefOid);
});

test('a human commit survives both update and withdrawal even when the PR reflects that new head', t => {
  const { open, commit, head, run, main } = fixture(t);
  const pr = open();
  git(main, 'fetch', 'origin', branch);
  git(main, 'switch', '--detach', 'FETCH_HEAD');
  commit('note.txt', 'my work', branch);
  pr.headRefOid = head();
  for (const content of ['different', 'base']) {
    const result = run(content, [pr]);
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.calls, []);
    assert.equal(head(), pr.headRefOid);
  }
});

test('a withdrawn change can be proposed again if it returns upstream', t => {
  const { open, ok } = fixture(t);
  const pr = open();
  const edit = ok('base', [pr]).find(args => args[1] === 'edit');
  if (edit) pr.body = edit[edit.indexOf('--body') + 1];
  pr.state = 'CLOSED';
  assert.deepEqual(ok('updated', [pr]).map(args => args.slice(0, 2)), [['pr', 'create']]);
});

test('a manually edited review body is protected before an update can replace the branch', t => {
  const { open, head, run } = fixture(t);
  const pr = open();
  pr.body = 'A human added this note.\n' + pr.body;
  const result = run('new release', [pr]);
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.calls, []);
  assert.equal(head(), pr.headRefOid);
});

for (const [action, next] of [['update', 'new release'], ['withdrawal', 'base']]) {
  test('a legacy PR with a note in the middle is protected on ' + action, t => {
    const { open, head, run, main } = fixture(t);
    const pr = open();
    const tree = git(join(main, '..', 'origin.git'), 'rev-parse', pr.headRefOid + '^{tree}');
    pr.body = [
      '请核对 Files changed，合并后可在本机运行 `atelier update`。',
      'upstream updated\n维护者补充说明，保留这段文字。',
      '<!-- atelier-tree ' + tree + ' -->'
    ].join('\n\n');
    const result = run(next, [pr]);
    assert.equal(head(), pr.headRefOid);
    assert.deepEqual(result.calls, []);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /PR 描述/);
  });
}
