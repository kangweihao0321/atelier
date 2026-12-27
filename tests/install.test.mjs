import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { encode, exists, files, fingerprint, git, json, mkdir, read, remove, write } from '../shelf/common.mjs';

function fixture(t) {
  const temp = fs.mkdtempSync(join(tmpdir(), 'skill-shelf-upgrade-'));
  t.after(() => remove(temp));
  const home = join(temp, 'home');
  const repo = join(temp, 'release');
  const root = join(home, '.skill-shelf');
  const state = join(home, '.local/state/skill-shelf/install.json');
  for (const dir of ['.claude', '.codex', '.gemini/config']) mkdir(join(home, dir));
  for (const dir of ['bin', 'shelf']) {
    for (const name of files(dir)) write(join(repo, dir, name), fs.readFileSync(join(dir, name)));
  }
  write(join(repo, '.gitignore'), '.DS_Store\n*.log\n');
  const skill = join(repo, 'skills/demo');
  write(join(skill, 'SKILL.md'), '---\nname: demo\ndescription: Example\n---\nHello\n');
  write(join(repo, 'shelf.lock.json'), encode({ 'pstack/demo': { name: 'demo', content: fingerprint(skill) } }));
  git(repo, 'init', '-b', 'main');
  function publish() {
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture',
      '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture');
  }
  publish();
  function run(command, { flags = [], crash, entry = resolve('bin/skill-shelf.mjs') } = {}) {
    const args = [entry, command, '--from', repo, '--home', home, '--yes', ...flags];
    if (crash) {
      const preload = join(temp, 'interrupt.cjs');
      write(preload, crash);
      args.unshift('--require', preload);
    }
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000, cwd: temp });
    assert.ifError(result.error);
    return { status: result.status, output: result.stdout + result.stderr };
  }
  function ok(command, options) {
    const result = run(command, options);
    assert.equal(result.status, 0, result.output);
    return result.output;
  }
  return { home, repo, root, state, publish, run, ok };
}

test('a local Claude conflict preserves other clients and a later repair restores just Claude', t => {
  const { home, ok } = fixture(t);
  ok('install');
  const entry = join(home, '.claude/skills/demo');
  fs.unlinkSync(entry);
  write(join(entry, 'my-note.txt'), 'keep');
  assert.match(ok('update'), /已跳过/);
  assert.equal(read(join(entry, 'my-note.txt')), 'keep');
  for (const dir of ['.agents/skills', '.gemini/config/skills']) {
    assert.match(read(join(home, dir, 'demo/SKILL.md')), /Hello/);
  }
  assert.match(ok('status'), /已跳过/);
  remove(entry);
  ok('update');
  assert.match(read(join(entry, 'SKILL.md')), /Hello/);
});

test('status, update and uninstall tolerate system metadata and preserve unrelated files', t => {
  const { root, home, ok, run } = fixture(t);
  ok('install');
  write(join(root, '.DS_Store'), 'metadata');
  write(join(root, 'skills/demo/.DS_Store'), 'metadata');
  ok('status');
  ok('update');
  const log = join(root, 'notes.log');
  write(log, 'mine');
  for (const command of ['status', 'update', 'uninstall']) {
    const result = run(command);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /notes\.log/);
    assert.equal(read(log), 'mine');
  }
  remove(log);
  const runtime = join(home, '.local/state/skill-shelf/runtime/result.log');
  write(runtime, 'kept outside the release');
  write(join(root, '.DS_Store'), 'metadata');
  ok('uninstall');
  assert.equal(read(runtime), 'kept outside the release');
});

test('the installed CLI uses target role declarations in one update and diagnoses an incomplete ledger', t => {
  const { repo, state, root, publish, ok, run } = fixture(t);
  ok('install');
  const initial = json(state);
  delete initial.schemaVersion;
  write(state, encode(initial));
  write(join(repo, 'upstream/pstack/README.md'), 'fixture');
  write(join(repo, 'upstream/pstack.lock.json'), encode({ content: fingerprint(join(repo, 'upstream/pstack')) }));
  write(join(repo, 'adapters/pstack.md'), 'fixture');
  write(join(repo, 'shelf/install-layout.json'), encode({ schemaVersion: 1, roles: { reviewer: 'demo' } }));
  write(join(repo, 'agents/reviewer.md'), 'review');
  write(join(repo, 'adapters/codex/reviewer.toml'), 'review');
  publish();
  ok('update', { entry: join(root, 'bin/skill-shelf.mjs') });
  const record = json(state);
  assert.equal(record.schemaVersion, 1);
  const roles = record.links.filter(link => link.role);
  assert.equal(roles.length, 3);
  for (const role of roles) assert.equal(read(role.path), 'review');
  fs.unlinkSync(roles[0].path);
  record.links = record.links.filter(link => link.path !== roles[0].path);
  write(state, encode(record));
  const status = run('status');
  assert.notEqual(status.status, 0);
  assert.match(status.output, /reviewer/);
  ok('update');
  ok('status');
  assert.equal(read(roles[0].path), 'review');
});

test('interruption while preparing an install leaves a recoverable lock', t => {
  const { home, ok, run } = fixture(t);
  const crash = `
    const child = require('node:child_process');
    const original = child.execFileSync;
    child.execFileSync = (...args) => {
      const result = original(...args);
      if (args[1].includes('clone')) process.exit(61);
      return result;
    };
  `;
  assert.equal(run('install', { crash }).status, 61);
  assert.ok(exists(join(home, '.skill-shelf.installing')));
  ok('install', { flags: ['--dry-run'] });
  ok('install');
  ok('status');
  assert.ok(!fs.readdirSync(home).some(name => name.startsWith('.shelf-download-')));
});

test('a killed cutover rolls back the old installation before the next update attempt', t => {
  const { home, repo, root, state, publish, ok, run } = fixture(t);
  ok('install');
  const before = read(state);
  write(join(repo, 'next.txt'), 'new');
  publish();
  const crash = `
    const fs = require('node:fs');
    const original = fs.renameSync;
    fs.renameSync = (from, to) => {
      original(from, to);
      if (from === ${JSON.stringify(root)}) process.exit(62);
    };
  `;
  assert.equal(run('update', { crash }).status, 62);
  assert.ok(!exists(root));
  const suspended = repo + '.offline';
  fs.renameSync(repo, suspended);
  assert.notEqual(run('update').status, 0);
  assert.equal(read(state), before);
  assert.match(read(join(home, '.agents/skills/demo/SKILL.md')), /Hello/);
  fs.renameSync(suspended, repo);
  ok('update');
  assert.equal(read(join(root, 'next.txt')), 'new');
  ok('status');
});

test('a second installer cannot take the running owner’s lock', t => {
  const { home, run } = fixture(t);
  const lock = join(home, '.skill-shelf.installing', process.pid + '.aaa.lock');
  write(lock, '');
  const attempt = run('install');
  assert.notEqual(attempt.status, 0);
  assert.match(attempt.output, /正在运行/);
  assert.ok(exists(lock));
});

test('an interruption after replacing the ledger restores it together with the release', t => {
  const { home, repo, root, state, publish, ok, run } = fixture(t);
  ok('install');
  const before = read(state);
  write(join(repo, 'skills/extra/SKILL.md'), '---\nname: extra\ndescription: New\n---\n');
  publish();
  const crash = `
    const fs = require('node:fs');
    const original = fs.renameSync;
    fs.renameSync = (from, to) => {
      original(from, to);
      if (to === ${JSON.stringify(state)}) process.exit(63);
    };
  `;
  assert.equal(run('update', { crash }).status, 63);
  assert.notEqual(read(state), before);
  assert.ok(exists(join(home, '.agents/skills/extra')));
  fs.renameSync(repo, repo + '.offline');
  assert.notEqual(run('update').status, 0);
  assert.equal(read(state), before);
  assert.ok(!exists(join(home, '.agents/skills/extra')));
  assert.ok(!exists(join(root, 'skills/extra')));
  ok('status');
});

test('recovery keeps edits made to a promoted checkout before rollback', t => {
  const { home, repo, state, root, ok, run } = fixture(t);
  ok('install');
  const before = read(state);
  const crash = `
    const fs = require('node:fs');
    const original = fs.renameSync;
    fs.renameSync = (from, to) => {
      original(from, to);
      if (to === ${JSON.stringify(root)}) process.exit(64);
    };
  `;
  assert.equal(run('update', { crash }).status, 64);
  write(join(root, 'note.log'), 'mine');
  fs.renameSync(repo, repo + '.offline');
  const recovery = run('update');
  assert.notEqual(recovery.status, 0);
  const preserved = fs.readdirSync(home).find(name => name.startsWith('.shelf-download-'));
  assert.ok(preserved, recovery.output);
  assert.ok(recovery.output.includes(preserved));
  assert.equal(read(join(home, preserved, 'note.log')), 'mine');
  assert.equal(read(state), before);
  ok('status');
});

test('a client with an older protocol cannot overwrite a newer installation record', t => {
  const { state, ok, run } = fixture(t);
  ok('install');
  const newer = encode({ ...json(state), schemaVersion: 9 });
  write(state, newer);
  for (const command of ['status', 'update', 'uninstall']) {
    assert.notEqual(run(command).status, 0);
    assert.equal(read(state), newer);
  }
});

test('an existing checkout without its ledger is diagnosed, not reported as absent', t => {
  const { state, ok, run, root } = fixture(t);
  ok('install');
  fs.unlinkSync(state);
  const result = run('status');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /安装记录|未受管理/);
  assert.ok(exists(join(root, 'skills/demo/SKILL.md')));
});

test('one update from the installed CLI includes a newly declared client without running the downloaded CLI', t => {
  const { home, repo, root, state, publish, ok, run } = fixture(t);
  ok('install');
  const entry = join(root, 'bin/skill-shelf.mjs');
  mkdir(join(home, '.example'));
  const layout = join(repo, 'shelf/install-layout.json');
  const rules = json(layout);
  rules.clients = [{ name: 'Example', binary: 'example', directory: '.example' }];
  write(layout, encode(rules));
  write(join(repo, 'bin/skill-shelf.mjs'), 'throw new Error("unexpected execution");\n');
  publish();
  ok('update', { entry });
  const path = join(home, '.example/skills/demo');
  assert.ok(json(state).links.some(item => item.path === path));
  assert.equal(fs.realpathSync(path), fs.realpathSync(join(root, 'skills/demo')));
  ok('status');
  rules.clients[0].directory = '../other';
  write(layout, encode(rules));
  publish();
  assert.equal(run('update').status, 1);
  assert.ok(exists(path));
});

test('a complete pre-schema installation remains usable and migrates in the next normal update', t => {
  const { state, ok, run } = fixture(t);
  ok('install');
  const original = json(state);
  delete original.schemaVersion;
  write(state, encode(original));
  ok('status');
  assert.deepEqual(json(state), original);
  write(state, encode({ ...original, links: original.links.slice(1) }));
  assert.equal(run('status').status, 1);
  write(state, encode(original));
  ok('update');
  assert.equal(json(state).schemaVersion, 1);
});
