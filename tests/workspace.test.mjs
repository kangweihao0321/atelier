import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exists, git, mkdir, read, remove, write } from '../shelf/common.mjs';
import { bundleFiles } from '../shelf/pstack-rules.mjs';
import { manage } from '../shelf/sync.mjs';
import { manifests, withWriter } from '../shelf/workspace.mjs';

function workspace(t) {
  const base = fs.mkdtempSync(join(tmpdir(), 'shelf workspace-'));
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

test('a concurrent note survives rollback alongside the original skill', async t => {
  const { dev, mirrors } = workspace(t);
  upstream(mirrors, 'pstack', { tdd: 'first', 'poteto-mode': 'Call /tdd' }, 'pstack');
  upstream(mirrors, 'matt', { tdd: 'second' });
  const sources = {
    pstack: { repository: 'cursor/plugins', path: 'pstack/skills', mode: 'all', exclude: [] },
    matt: { repository: 'example/matt', path: 'skills', include: [] }
  };
  for (const path of manifests) write(join(dev, path), '{"version":"1.0.0"}');
  write(join(dev, 'shelf.yaml'), JSON.stringify({ sources }));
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

test('a permission change to a skill folder invalidates the preview', {
  skip: process.platform === 'win32' && 'Windows does not expose POSIX permission bits on directories'
}, async t => {
  const { dev, mirrors } = workspace(t);
  const sources = { matt: { repository: 'example/matt', path: 'skills', include: ['tdd'] } };
  write(join(dev, 'shelf.yaml'), JSON.stringify({ sources }));
  upstream(mirrors, 'matt', { tdd: 'first' });
  await manage(dev, 'sync', [], { mirrors, yes: true });
  for (const path of manifests) write(join(dev, path), '{"version":"1.0.0"}');
  const target = join(dev, 'skills/tdd');
  fs.chmodSync(target, 0o755);
  await assert.rejects(manage(dev, 'remove', ['matt/tdd'], { mirrors }, async () => {
    fs.chmodSync(target, 0o700);
    return true;
  }), /预览后/);
  assert.equal(fs.statSync(target).mode & 0o777, 0o700);
});

test('a retry can take an empty lock but cannot interrupt its new owner', async t => {
  const { dev } = workspace(t);
  const lock = join(dev, '.shelf-sync-lock');
  mkdir(lock);
  await withWriter(dev, async () => {
    await assert.rejects(withWriter(dev, assert.fail), /正在同步/);
  });
  assert.ok(!exists(lock));
});

test('a writer finishing after a retry leaves the new lock intact', async t => {
  const { dev } = workspace(t);
  const lock = join(dev, '.shelf-sync-lock');
  const next = join(lock, process.pid + '-abcd');
  const unlink = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', path => {
    unlink(path);
    if (dirname(path) === lock) write(next, 'active');
  });
  await withWriter(dev, () => {});
  assert.equal(read(next), 'active');
});
