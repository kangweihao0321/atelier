import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { git, json, read, remove, write } from '../shelf/common.mjs';

const cli = resolve('bin/skill-shelf.mjs');
const guide = [
  'Call /teach, $tdd, /skill-shelf:tdd, **tdd** or "teach".',
  'Use `tdd` skill. Use `teach` skill.',
  'Read `../tdd/SKILL.md` and `/skill-shelf:teach`.',
  '[teach](../teach/SKILL.md) and [test](../tdd/SKILL.md)',
  'Do you teach tdd? See https://example.com/teach.'
].join('\n');

function commit(directory) {
  git(directory, 'add', '-A');
  git(directory, '-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture');
}

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'shelf-selection-'));
  t.after(() => remove(root));
  const mirrors = join(root, 'mirrors');
  const sources = {};
  for (const source of ['matt', 'pstack']) {
    const repo = join(mirrors, source);
    const include = ['teach', 'tdd', 'how', 'why', source + '-guide'];
    sources[source] = { repository: 'example/' + source, path: 'skills', include };
    write(join(repo, 'LICENSE'), 'MIT');
    for (const name of include) {
      write(join(repo, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${source}\n---\n`);
    }
    write(join(repo, 'skills', source + '-guide', 'calls.md'), guide);
    write(join(repo, 'skills/how/example.md'), 'Use **tdd** or /teach.');
    git(repo, 'init', '-b', 'main');
    commit(repo);
  }
  write(join(root, 'shelf.yaml'), JSON.stringify({ sources }));
  for (const client of ['codex', 'claude']) {
    write(join(root, '.' + client + '-plugin/plugin.json'), '{"version":"1.0.0"}');
  }
  function run(command, args = [], { input, status = 0 } = {}) {
    const invocation = input ? ['--input-type=module', '-e', `
      Object.defineProperty(process.stdin, 'isTTY', { value: true });
      process.stdin.setRawMode = () => {};
      Object.defineProperty(process.stdout, 'isTTY', { value: true });
      process.stdout.columns = 100;
      await import(${JSON.stringify(pathToFileURL(cli).href)});
    `] : [cli];
    const argsWithOptions = [...invocation, command, ...args, '--yes', '--mirrors', mirrors];
    const result = spawnSync(process.execPath, argsWithOptions, { cwd: root, encoding: 'utf8', input, timeout: 30000 });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, status, output);
    return output;
  }
  run('sync');
  const calls = source => read(join(root, 'skills', source + '-guide', 'calls.md'));
  const lock = () => json(join(root, 'shelf.lock.json'));
  return { root, mirrors, run, calls, lock };
}

for (const [removed, kept] of [['pstack', 'matt'], ['matt', 'pstack']]) {
  test(`removing ${removed} names offline never redirects its callers to ${kept}, even after sync`, t => {
    const { root, mirrors, run, calls, lock } = fixture(t);
    const ids = source => [source + '/tdd', source + '/teach'];
    const both = lock();
    const offline = join(root, 'offline');
    fs.renameSync(mirrors, offline);
    const preview = run('remove', ids(removed));
    fs.renameSync(offline, mirrors);
    assert.doesNotMatch(preview, /上游缺失/);
    const missing = calls(removed);
    for (const id of ids(removed)) {
      assert.ok(preview.includes(id));
      assert.ok(missing.includes(id), missing);
    }
    assert.match(missing, /未收录/);
    assert.doesNotMatch(missing, /\]\(\.\.\//);
    assert.doesNotMatch(missing, /(?:^|\s)[/$](?:skill-shelf:)?(?:tdd|teach)|\.\.\/(?:tdd|teach)\/|\*\*tdd\*\*|"teach"/);
    assert.ok(missing.endsWith('Do you teach tdd? See https://example.com/teach.'));
    assert.equal(calls(kept), guide);
    const afterRemoval = lock();
    run('sync');
    assert.equal(calls(removed), missing);
    assert.deepEqual(lock(), afterRemoval);
    run('add', ids(removed));
    assert.deepEqual(lock(), both);
    assert.ok(calls(removed).includes('Use `' + removed + '-tdd` skill.'));
    run('remove', ids(kept));
    assert.equal(calls(removed), guide);
    run('sync');
    assert.equal(calls(removed), guide);
  });
}

test('interactive, command and YAML selection preview the same approval as automatic sync', t => {
  const { root, mirrors, run, lock } = fixture(t);
  run('remove', Object.keys(lock()).filter(id => id.startsWith('pstack/')));
  const repo = join(mirrors, 'matt');
  write(join(repo, 'skills/newcomer/SKILL.md'), '---\nname: newcomer\n---\n');
  write(join(repo, 'skills/newcomer/demo.sh'), 'echo pending\n');
  commit(repo);
  const id = 'matt/newcomer';
  const before = lock();
  const plan = output => output.slice(output.indexOf('+ 新增')).split('正在读取')[0].trim();
  const add = plan(run('add', [id, '--dry-run']));
  assert.match(add, /^\+ 新增 newcomer .*matt\/newcomer/);
  assert.match(add, /--approve-scripts [a-f0-9]{64}/);
  assert.equal(plan(run('select', ['--dry-run'], { input: '/newcomer\r \r' })), add);
  const config = join(root, 'shelf.yaml');
  const settings = parse(read(config));
  settings.sources.matt.include.push('newcomer');
  write(config, JSON.stringify(settings));
  const inventory = fs.mkdtempSync(join(tmpdir(), 'shelf-report-'));
  t.after(() => remove(inventory));
  const report = join(inventory, 'inventory.json');
  assert.equal(plan(run('sync', ['--dry-run', '--inventory', report])), add);
  assert.ok(json(report).some(item => item.id === id && item.scripts));
  assert.deepEqual(lock(), before);
  const token = add.match(/--approve-scripts ([a-f0-9]{64})/)[1];
  assert.ok(run('sync', ['--approve-scripts', token]).startsWith(add));
  assert.equal(lock()[id].revision, git(repo, 'rev-parse', 'HEAD'));
  assert.equal(read(join(root, 'skills/newcomer/demo.sh')), 'echo pending\n');
});

test('dry runs leave the development directory untouched even during staging', t => {
  const { root, run, lock } = fixture(t);
  const before = lock();
  fs.utimesSync(root, 1000000000, 1000000000);
  const timestamp = fs.statSync(root).mtimeMs;
  assert.match(run('remove', ['matt/teach', '--dry-run']), /移除 matt\/teach/);
  assert.equal(fs.statSync(root).mtimeMs, timestamp);
  assert.deepEqual(lock(), before);
});

test('selection keeps reviewed files and approval when a newer upstream skill needs a script', t => {
  const { root, mirrors, run, lock } = fixture(t);
  const before = lock();
  const source = join(mirrors, 'matt');
  write(join(source, 'skills/tdd/new.sh'), 'echo unreviewed\n');
  commit(source);
  const revision = git(source, 'rev-parse', 'HEAD');
  assert.ok(run('info', ['matt/tdd']).includes(revision));
  const selection = run('select', [], { input: '/matt/tdd\ri\r' });
  assert.ok(selection.includes(before['matt/tdd'].revision));
  assert.doesNotMatch(selection, /new\.sh/);
  assert.deepEqual(lock(), before);
  run('remove', ['pstack/tdd']);
  const retained = lock()['matt/tdd'];
  assert.equal(retained.name, 'tdd');
  assert.equal(retained.revision, before['matt/tdd'].revision);
  assert.equal(retained.upstream, before['matt/tdd'].upstream);
  assert.deepEqual(retained.scripts, {});
  assert.equal(fs.existsSync(join(root, 'skills/tdd/new.sh')), false);
  assert.match(run('sync', ['--dry-run']), /new\.sh[\s\S]*--approve-scripts/);
  assert.deepEqual(lock()['matt/tdd'], retained);
});

test('an unrelated offline edit preserves unavailable calls without a local catalog', t => {
  const { root, mirrors, run } = fixture(t);
  fs.renameSync(mirrors, join(root, 'offline'));
  run('remove', ['pstack/tdd', 'pstack/teach']);
  const file = join(root, 'skills/pstack-how/example.md');
  const missing = read(file);
  assert.match(missing, /未收录.*pstack\/tdd/);
  run('remove', ['matt/matt-guide']);
  assert.equal(read(file), missing);
});

test('select marks an upstream deletion, retains the locked copy and permits explicit removal', t => {
  const { mirrors, run, lock } = fixture(t);
  const original = lock();
  const repo = join(mirrors, 'pstack');
  remove(join(repo, 'skills/tdd'));
  commit(repo);
  const output = run('select', [], { input: '/pstack/tdd\r\r' });
  assert.match(output, /\[x\] tdd.*上游缺失/);
  assert.match(output, /上游缺失 pstack\/tdd.*保留本地/);
  assert.deepEqual(lock(), original);
  assert.match(run('sync', [], { status: 1 }), /上游未找到 pstack\/tdd/);
  assert.deepEqual(lock(), original);
  const removed = run('select', [], { input: '/pstack/tdd\r \r' });
  assert.match(removed, /移除 pstack\/tdd/);
  assert.equal(lock()['pstack/tdd'], undefined);
  const afterRemoval = lock();
  run('sync');
  assert.deepEqual(lock(), afterRemoval);
});
