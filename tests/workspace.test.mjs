import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { exists, git, json, mkdir, read, remove, write } from '../atelier/common.mjs';
import { bundleFiles } from '../atelier/pstack-rules.mjs';
import { manage } from '../atelier/sync.mjs';
import { manifests, withWriter } from '../atelier/workspace.mjs';

function workspace(t) {
  const base = fs.mkdtempSync(join(tmpdir(), 'atelier workspace-'));
  t.after(() => remove(base));
  const dev = join(base, 'dev');
  mkdir(dev);
  return { base, dev, mirrors: join(base, 'inputs') };
}

function upstream(mirrors, source, skills, pack = '') {
  const repo = join(mirrors, source);
  const root = join(repo, pack);
  write(join(root, 'LICENSE'), 'MIT');
  if (pack) {
    for (const file of bundleFiles) write(join(root, file), '{"version":"1"}');
  }
  for (const [name, body] of Object.entries(skills)) {
    write(join(root, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n${body}\n`);
  }
  git(repo, 'init', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture',
    '-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'fixture');
}

test('catalog queries skip local skill content and rejected removals stage no copies', async t => {
  const { dev, mirrors } = workspace(t);
  upstream(mirrors, 'matt', { reader: '[test](../tdd/SKILL.md)', tdd: 'testing', other: 'extra' });
  const sources = { matt: { repository: 'example/matt', path: 'skills', include: ['reader', 'tdd', 'other'] } };
  write(join(dev, 'atelier.yaml'), JSON.stringify({ sources }));
  for (const path of manifests) write(join(dev, path), '{"version":"1.0.0"}');
  await manage(dev, 'sync', [], { mirrors, yes: true });
  const local = join(dev, 'skills/tdd/SKILL.md');
  const originalRead = fs.readFileSync;
  const reads = t.mock.method(fs, 'readFileSync', originalRead);
  const copies = t.mock.method(fs, 'copyFileSync', fs.copyFileSync);
  const preview = { mirrors, dryRun: true };
  for (const command of ['info', 'search']) await manage(dev, command, ['matt/tdd'], preview);
  assert.ok(!reads.mock.calls.some(call => call.arguments[0] === local));
  await assert.rejects(manage(dev, 'remove', ['matt/tdd'], preview), /缺少必需项/);
  assert.equal(copies.mock.callCount(), 0);
  await manage(dev, 'remove', ['matt/other'], preview);
  assert.ok(!copies.mock.calls.some(call => call.arguments[0] === local));
  assert.equal(read(local), '---\nname: tdd\n---\ntesting\n');
});

test('a concurrent note survives rollback alongside the original skill', async t => {
  const { dev, mirrors } = workspace(t);
  upstream(mirrors, 'pstack', { tdd: 'first', 'poteto-mode': 'Call /tdd' }, 'pstack');
  upstream(mirrors, 'matt', { tdd: 'second' });
  const sources = {
    pstack: { repository: 'cursor/plugins', path: 'pstack/skills', mode: 'all', exclude: [] },
    matt: { repository: 'example/matt', path: 'skills', include: [] }
  };
  for (const path of manifests) write(join(dev, path), '{"version":"1.0.0"}');
  write(join(dev, 'atelier.yaml'), JSON.stringify({ sources }));
  write(join(dev, 'catalog.json'), '["pstack/poteto-mode", "pstack/tdd"]');
  const options = { mirrors, yes: true };
  await manage(dev, 'sync', [], options);
  const target = join(dev, 'skills/poteto-mode');
  const original = read(join(target, 'SKILL.md'));
  const rename = fs.renameSync;
  let edited = false;
  t.mock.method(fs, 'renameSync', (from, to) => {
    rename(from, to);
    if (to === target && !edited) {
      execFileSync(process.execPath, ['-e',
        'require("node:fs").writeFileSync(process.argv[1], "my notes")', join(target, 'notes.txt')]);
      edited = true;
    }
  });
  const add = () => manage(dev, 'add', ['matt/tdd'], options);
  await assert.rejects(add(), error => {
    assert.ok(edited, error.message);
    assert.equal(read(join(target, 'SKILL.md')), original);
    const note = fs.readdirSync(dev, { recursive: true }).find(path => path.endsWith('notes.txt'));
    assert.ok(note, error.message);
    assert.equal(read(join(dev, note)), 'my notes');
    assert.ok(error.message.includes(dirname(join(dev, note))), error.message);
    return true;
  });
  await assert.rejects(add(), /上次同步尚未恢复/);
});

test('changes to skill permissions invalidate the preview', async t => {
  const { dev, mirrors } = workspace(t);
  const sources = { matt: { repository: 'example/matt', path: 'skills', include: ['tdd'] } };
  write(join(dev, 'atelier.yaml'), JSON.stringify({ sources }));
  upstream(mirrors, 'matt', { tdd: 'first' });
  await manage(dev, 'sync', [], { mirrors, yes: true });
  for (const path of manifests) write(join(dev, path), '{"version":"1.0.0"}');
  const target = join(dev, 'skills/tdd');
  const entry = join(target, 'SKILL.md');
  const removeAfterChange = (path, mode) => manage(dev, 'remove', ['matt/tdd'], { mirrors }, async () => {
    fs.chmodSync(path, mode);
    return true;
  });
  await assert.rejects(removeAfterChange(entry, 0o444), /预览后/);
  assert.equal(fs.statSync(entry).mode & 0o200, 0);
  fs.chmodSync(entry, 0o644);
  if (process.platform !== 'win32') {
    fs.chmodSync(target, 0o755);
    await assert.rejects(removeAfterChange(target, 0o700), /预览后/);
    assert.equal(fs.statSync(target).mode & 0o777, 0o700);
  }
});

test('a retry can take an empty lock but cannot interrupt its new owner', async t => {
  const { dev } = workspace(t);
  const lock = join(dev, '.atelier-sync-lock');
  mkdir(lock);
  await withWriter(dev, async () => {
    await assert.rejects(withWriter(dev, assert.fail), /正在同步/);
  });
  assert.ok(!exists(lock));
});

test('a writer finishing after a retry leaves the new lock intact', async t => {
  const { dev } = workspace(t);
  const lock = join(dev, '.atelier-sync-lock');
  const next = join(lock, process.pid + '-abcd');
  const unlink = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', path => {
    unlink(path);
    if (dirname(path) === lock) write(next, 'active');
  });
  await withWriter(dev, () => {});
  assert.equal(read(next), 'active');
});

function inventoryFixture(t) {
  const { base, dev, mirrors } = workspace(t);
  const sources = { matt: { repository: 'example/matt', path: 'skills', include: [] } };
  write(join(dev, 'atelier.yaml'), JSON.stringify({ sources }));
  upstream(mirrors, 'matt', { tdd: 'candidate' });
  const cli = resolve('bin/atelier.mjs');
  function run(path, mode = '--dry-run') {
    const result = spawnSync(process.execPath,
      [cli, 'sync', mode, '--mirrors', mirrors, '--inventory', path], { cwd: dev, encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
  }
  return { base, dev, run };
}

test('sync exports the Actions inventory once and previews cannot overwrite it', t => {
  const { base, run } = inventoryFixture(t);
  const output = join(base, 'inventory.json');
  const first = run(output, '--yes');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(json(output)[0].id, 'matt/tdd');
  write(output, 'personal');
  const repeat = run(output);
  assert.equal(repeat.status, 1, repeat.stdout);
  assert.equal(read(output), 'personal');
});

test('a preview cannot create files anywhere inside the workspace', t => {
  const { dev, run } = inventoryFixture(t);
  const output = join(dev, 'new/inventory.json');
  const result = run(output);
  assert.equal(result.status, 1, result.stdout);
  assert.ok(!exists(dirname(output)));
  const manifest = join(dev, 'atelier.yaml');
  const original = read(manifest);
  assert.equal(run(manifest).status, 1);
  assert.equal(read(manifest), original);
});

test('a directory link outside the workspace cannot redirect exports inside', t => {
  const { base, dev, run } = inventoryFixture(t);
  const alias = join(base, 'alias');
  mkdir(join(dev, 'nested'));
  fs.symlinkSync(join(dev, 'nested'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(run(join(alias, 'inventory.json')).status, 1);
  assert.ok(!exists(join(dev, 'nested/inventory.json')));
  if (process.platform !== 'win32') {
    assert.equal(run(alias + '/../inventory.json').status, 1);
    assert.ok(!exists(join(dev, 'inventory.json')));
  }
});

test('an inventory cannot follow an existing link to a missing file', t => {
  const { base, run } = inventoryFixture(t);
  const link = join(base, 'inventory.json');
  const missing = join(base, 'missing');
  try {
    fs.symlinkSync(missing, link, 'file');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    return t.skip('Creating file symlinks requires Windows developer mode or elevated privileges');
  }
  assert.equal(run(link).status, 1);
  assert.ok(!exists(missing));
  assert.ok(fs.lstatSync(link).isSymbolicLink());
});

test('an inventory requires a file name, not a directory path', t => {
  const { base, run } = inventoryFixture(t);
  const path = join(base, 'reports');
  assert.equal(run(path + '/').status, 1);
  assert.ok(!exists(path));
});

test('a workspace link to an external directory is still a workspace path', t => {
  const { base, dev, run } = inventoryFixture(t);
  const outside = join(base, 'reports');
  mkdir(outside);
  fs.symlinkSync(outside, join(dev, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(run('link/inventory.json').status, 1);
  assert.ok(!exists(join(outside, 'inventory.json')));
});

test('only the bundled source gets the pstack adapter, including when the published name changes', async t => {
  const { dev, mirrors } = workspace(t);
  const body = 'See ../../README.md and ../../docs/guide/README.md.';
  upstream(mirrors, 'pstack', { arena: body }, 'pstack');
  upstream(mirrors, 'matt', { arena: body });
  const sources = {
    pstack: { repository: 'cursor/plugins', path: 'pstack/skills', mode: 'all', exclude: [] },
    matt: { repository: 'example/matt', path: 'skills', include: ['arena'] }
  };
  for (const path of manifests) write(join(dev, path), '{"version":"1.0.0"}');
  write(join(dev, 'atelier.yaml'), JSON.stringify({ sources }));
  write(join(dev, 'catalog.json'), '["pstack/arena"]');
  const options = { mirrors, yes: true };
  await manage(dev, 'sync', [], options);
  const installed = name => read(join(dev, 'skills', name, 'SKILL.md'));
  const adapted = installed('pstack-arena');
  assert.equal(adapted.match(/^> Atelier:/gm)?.length, 1);
  assert.ok(adapted.includes('../../upstream/pstack/docs/guide/README.md'));
  assert.ok(installed('matt-arena').endsWith(body + '\n'));
  assert.doesNotMatch(installed('matt-arena'), /adapters\/pstack/);
  await manage(dev, 'remove', ['matt/arena'], options);
  assert.equal(installed('arena'), adapted.replace('name: pstack-arena', 'name: arena'));
  await manage(dev, 'add', ['matt/arena'], options);
  assert.equal(installed('pstack-arena'), adapted);
});

test('identical scripts in a bundle and a skill require independent approval and publish together', async t => {
  const { dev, mirrors } = workspace(t);
  upstream(mirrors, 'pstack', { sample: 'body', arena: 'requires adapter' }, 'pstack');
  const repo = join(mirrors, 'pstack');
  const sources = { pstack: { repository: 'cursor/plugins', path: 'pstack/skills', mode: 'all', exclude: [] } };
  write(join(dev, 'atelier.yaml'), JSON.stringify({ sources }));
  write(join(dev, 'catalog.json'), '["pstack/sample","pstack/arena"]');
  const contents = '#!/bin/sh\nexit 42\n';
  for (const base of ['pstack', 'pstack/skills/sample']) write(join(repo, base, 'scripts/check'), contents);
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'scripts');
  const run = confirm => manage(dev, 'sync', [], { mirrors, yes: true }, confirm);
  const prompts = [];
  await assert.rejects(run(async question => prompts.push(question) === 1), /脚本等待明确确认/);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /pstack 配套/);
  assert.match(prompts[1], /pstack\/sample/);
  for (const path of ['upstream', 'skills', 'atelier.lock.json']) assert.ok(!exists(join(dev, path)));
  await run(async () => true);
  const lock = json(join(dev, 'atelier.lock.json'));
  const pack = json(join(dev, 'upstream/pstack.lock.json'));
  assert.deepEqual(Object.keys(pack.scripts), ['scripts/check']);
  assert.deepEqual(pack.scripts, lock['pstack/sample'].scripts);
  for (const base of ['upstream/pstack', 'skills/sample']) {
    assert.equal(read(join(dev, base, 'scripts/check')), contents);
  }
  await run(async () => assert.fail('approved scripts should not prompt again'));
});
