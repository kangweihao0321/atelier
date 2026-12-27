import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { directoryLink } from '../atelier/install.mjs';
import { encode, exists, files, fingerprint, git, json, mkdir, read, remove, write } from '../atelier/common.mjs';

function fixture(t) {
  const temp = fs.mkdtempSync(join(tmpdir(), 'atelier-upgrade-'));
  t.after(() => remove(temp));
  const home = join(temp, 'home');
  const repo = join(temp, 'release');
  const root = join(home, '.atelier');
  const state = join(home, '.local/state/atelier/install.json');
  for (const dir of ['.claude', '.codex', '.gemini/config']) mkdir(join(home, dir));
  for (const dir of ['bin', 'atelier']) {
    for (const name of files(dir)) write(join(repo, dir, name), fs.readFileSync(join(dir, name)));
  }
  write(join(repo, '.gitignore'), '.DS_Store\n*.log\n');
  const skill = join(repo, 'skills/demo');
  write(join(skill, 'SKILL.md'), '---\nname: demo\ndescription: Example\n---\nHello\n');
  write(join(repo, 'atelier.lock.json'), encode({ 'pstack/demo': { name: 'demo', content: fingerprint(skill) } }));
  git(repo, 'init', '-b', 'main');
  function publish() {
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture',
      '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture');
  }
  publish();
  function run(command, { flags = [], crash, entry = resolve('bin/atelier.mjs'), env = process.env } = {}) {
    const args = [entry, command, '--from', repo, '--home', home, '--yes', ...flags];
    if (crash) {
      const preload = join(temp, 'interrupt.cjs');
      write(preload, crash);
      args.unshift('--require', preload);
    }
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000, cwd: temp, env });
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

function previousInstallation(t) {
  const setup = fixture(t);
  const { home, repo, publish } = setup;
  const oldRoot = join(home, '.skill-shelf');
  const oldState = join(home, '.local/state/skill-shelf');
  const win = process.platform === 'win32';
  const oldCommand = join(home, '.local/bin', win ? 'skill-shelf.cmd' : 'skill-shelf');
  const paths = [['atelier', 'shelf'], ['atelier.lock.json', 'shelf.lock.json'],
    ['bin/atelier.mjs', 'bin/skill-shelf.mjs']];
  for (const [from, to] of paths) fs.renameSync(join(repo, from), join(repo, to));
  publish();
  git(home, '-c', 'core.autocrlf=false', 'clone', '-q', repo, oldRoot);
  for (const [from, to] of paths) fs.renameSync(join(repo, to), join(repo, from));
  publish();

  const entry = join(oldRoot, 'bin/skill-shelf.mjs');
  mkdir(join(home, '.local/bin'));
  if (win) write(oldCommand, '@echo off\r\nnode "' + entry.replaceAll('%', '%%') + '" %*\r\n');
  else fs.symlinkSync(entry, oldCommand);
  const link = join(home, '.agents/skills/demo');
  const target = join(oldRoot, 'skills/demo');
  mkdir(join(home, '.agents/skills'));
  directoryLink(target, link);
  const original = join(home, '.codex/skills/demo');
  const backup = join(oldState, 'backups/saved/demo');
  write(join(backup, 'SKILL.md'), 'original');
  write(join(oldState, 'reports/previous.txt'), 'history');
  write(join(home, '.config/skill-shelf/codex-models.md'), 'model choice');
  write(join(oldState, 'install.json'), encode({
    revision: git(oldRoot, 'rev-parse', 'HEAD'), links: [{ path: link, target }],
    backups: [{ path: original, backup, digest: fingerprint(backup) }], conflicts: []
  }));
  return { ...setup, oldRoot, oldState, oldCommand, link, target, original, backup };
}

test('rename previews, preserves backups, history and settings, and restores on uninstall', t => {
  const { home, root, state, ok, run, oldRoot, oldState, oldCommand, link, target, original, backup } = previousInstallation(t);
  const before = fingerprint(oldState);
  assert.match(ok('update', { flags: ['--dry-run'] }), /迁移共享版/);
  assert.equal(fingerprint(oldState), before);
  assert.equal(exists(root), false);
  write(join(root, 'personal'), 'keep');
  assert.match(run('update').output, /迁移目标已占用/);
  assert.equal(read(join(root, 'personal')), 'keep');
  assert.equal(fs.realpathSync(link), fs.realpathSync(target));
  assert.ok(exists(oldCommand));
  remove(root);
  ok('update');
  for (const path of [oldRoot, oldState, oldCommand, backup]) assert.equal(exists(path), false);
  assert.equal(fs.realpathSync(link), fs.realpathSync(join(root, 'skills/demo')));
  assert.equal(read(join(home, '.config/atelier/codex-models.md')), 'model choice');
  assert.equal(read(join(home, '.local/state/atelier/reports/previous.txt')), 'history');
  assert.equal(json(state).backups[0].backup, join(home, '.local/state/atelier/backups/saved/demo'));
  const ledger = read(state);
  ok('update');
  ok('status');
  assert.equal(read(state), ledger);
  ok('uninstall');
  assert.equal(read(join(original, 'SKILL.md')), 'original');
});

test('a failed release switch reverses the rename before retry', t => {
  const { home, root, oldState, oldCommand, ok, run, link, target } = previousInstallation(t);
  const before = fingerprint(oldState);
  const crash = `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = function(from, to) {
      if (to === ${JSON.stringify(root)}) throw new Error('simulated failure');
      return rename(from, to);
    };`;
  assert.match(run('update', { crash }).output, /simulated failure/);
  assert.equal(fingerprint(oldState), before);
  assert.equal(fs.realpathSync(link), fs.realpathSync(target));
  assert.ok(exists(oldCommand));
  assert.ok(exists(join(home, '.config/skill-shelf/codex-models.md')));
  assert.equal(exists(root), false);
  ok('update');
  ok('status');
});

test('an enabled plugin under the previous name blocks duplicate shared installs', t => {
  const { home, run } = fixture(t);
  write(join(home, '.codex/config.toml'), '[plugins."skill-shelf@skill-shelf"]\nenabled = true\n');
  write(join(home, '.claude/settings.json'), '{"enabledPlugins":{"skill-shelf@skill-shelf":true}}');
  assert.match(run('install').output, /已启用原生插件.*Codex.*Claude Code/);
});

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
  const runtime = join(home, '.local/state/atelier/runtime/result.log');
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
  write(join(repo, 'atelier/install-layout.json'), encode({ schemaVersion: 1, roles: { reviewer: 'demo' } }));
  write(join(repo, 'agents/reviewer.md'), 'review');
  write(join(repo, 'adapters/codex/reviewer.toml'), 'review');
  publish();
  ok('update', { entry: join(root, 'bin/atelier.mjs') });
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
  const restored = json(state);
  const lastRole = restored.links.pop();
  assert.ok(lastRole.role);
  write(state, encode(restored));
  const missing = run('update');
  assert.equal(missing.status, 1, missing.output);
  assert.match(missing.output, /--adopt-links/);
  ok('update', { flags: ['--adopt-links', '--dry-run'] });
  assert.deepEqual(json(state), restored);
  ok('update', { flags: ['--adopt-links'] });
  assert.deepEqual(json(state).links.at(-1), lastRole);
  const identity = fileIdentity(lastRole.path);
  ok('update');
  assert.deepEqual(fileIdentity(lastRole.path), identity);
  ok('status');
  assert.equal(read(lastRole.path), 'review');
  ok('uninstall');
  assert.equal(exists(lastRole.path), false);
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
  assert.ok(exists(join(home, '.atelier.installing')));
  ok('install', { flags: ['--dry-run'] });
  ok('install');
  ok('status');
  assert.ok(!fs.readdirSync(home).some(name => name.startsWith('.atelier-download-')));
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
  const lock = join(home, '.atelier.installing', process.pid + '.aaa.lock');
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
  const { home, repo, state, root, publish, ok, run } = fixture(t);
  ok('install');
  const before = read(state);
  write(join(repo, 'next.txt'), 'new');
  publish();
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
  const preserved = fs.readdirSync(home).find(name => name.startsWith('.atelier-download-'));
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
  const entry = join(root, 'bin/atelier.mjs');
  mkdir(join(home, '.example'));
  const layout = join(repo, 'atelier/install-layout.json');
  const rules = json(layout);
  rules.clients = [{ name: 'Example', binary: 'example', directory: '.example' }];
  write(layout, encode(rules));
  write(join(repo, 'bin/atelier.mjs'), 'throw new Error("unexpected execution");\n');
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

test('migration ignores system metadata but preserves it and rejects extra user files', t => {
  const { repo, home, state, ok } = fixture(t);
  const original = join(home, '.codex/skills/demo');
  const skill = join(repo, 'skills/demo');
  fs.cpSync(skill, original, { recursive: true });
  write(join(original, '.DS_Store'), 'finder');
  write(join(original, 'nested/desktop.ini'), 'windows');
  const personal = join(home, '.claude/skills/demo');
  fs.cpSync(skill, personal, { recursive: true });
  write(join(personal, 'notes.log'), 'mine');
  ok('install');
  assert.equal(exists(original), false);
  assert.equal(read(join(personal, 'notes.log')), 'mine');
  const [record] = json(state).backups;
  assert.equal(record.digest, fingerprint(skill));
  write(join(record.backup, 'Thumbs.db'), 'updated');
  ok('status');
  ok('uninstall');
  assert.equal(read(join(original, '.DS_Store')), 'finder');
  assert.equal(read(join(original, 'Thumbs.db')), 'updated');
});

test('changed, missing and occupied backups stay pending until a safe uninstall retry', t => {
  const { repo, home, root, state, run, ok } = fixture(t);
  for (const dir of ['.codex', '.claude', '.gemini/config', '.cursor']) {
    fs.cpSync(join(repo, 'skills/demo'), join(home, dir, 'skills/demo'), { recursive: true });
  }
  ok('install');
  const before = read(state);
  const [changed, missing, occupied, safe] = json(state).backups;
  write(join(changed.backup, 'notes.txt'), 'mine');
  fs.renameSync(missing.backup, missing.backup + '.moved');
  if (exists(occupied.path)) fs.unlinkSync(occupied.path);
  write(join(occupied.path, 'local.txt'), 'keep');
  for (const command of ['status', 'update']) {
    const result = run(command);
    assert.equal(result.status, 1, result.output);
    assert.ok(result.output.includes(changed.backup));
    assert.ok(result.output.includes(missing.backup));
    assert.equal(read(state), before);
  }
  const entry = join(root, 'bin/atelier.mjs');
  for (const command of ['uninstall', 'status', 'uninstall']) {
    const result = run(command, { entry });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /未恢复|待恢复/);
    for (const item of [changed, missing, occupied]) {
      assert.ok(result.output.includes(item.path));
      assert.ok(result.output.includes(item.backup));
    }
    assert.deepEqual(json(state).backups, [changed, missing, occupied]);
    assert.equal(read(join(occupied.path, 'local.txt')), 'keep');
    assert.equal(read(join(changed.backup, 'notes.txt')), 'mine');
    assert.match(read(join(safe.path, 'SKILL.md')), /Hello/);
    assert.equal(exists(changed.path), false);
  }
  fs.unlinkSync(join(changed.backup, 'notes.txt'));
  fs.renameSync(missing.backup + '.moved', missing.backup);
  fs.renameSync(occupied.path, occupied.path + '.personal');
  ok('uninstall', { entry });
  assert.equal(exists(root), false);
  assert.equal(exists(state), false);
  for (const item of [changed, missing, occupied, safe]) {
    assert.equal(fingerprint(item.path), fingerprint(join(repo, 'skills/demo')));
  }
});

test('only a confirmed upgrade records the first digest for a readable legacy backup', t => {
  const { repo, home, state, root, run, ok } = fixture(t);
  const path = join(home, '.codex/skills/demo');
  fs.cpSync(join(repo, 'skills/demo'), path, { recursive: true });
  ok('install');
  const legacy = json(state);
  const [record] = legacy.backups;
  delete record.digest;
  write(state, encode(legacy));
  write(join(record.backup, 'SKILL.md'), '---\nname: demo\n---\nold revision\n');
  assert.match(ok('status'), /基线|摘要/);
  assert.match(ok('update', { flags: ['--dry-run'] }), /基线|摘要/);
  assert.equal(run('uninstall').status, 1);
  assert.ok(exists(root));
  assert.deepEqual(json(state), legacy);
  fs.renameSync(record.backup, record.backup + '.missing');
  const failed = run('update');
  assert.equal(failed.status, 1, failed.output);
  assert.ok(failed.output.includes(record.backup));
  assert.deepEqual(json(state), legacy);
  fs.renameSync(record.backup + '.missing', record.backup);
  ok('update');
  assert.equal(json(state).backups[0].digest, fingerprint(record.backup));
  ok('uninstall');
  assert.match(read(join(path, 'SKILL.md')), /old revision/);
});

test('aliases of the future shared directory use one entry before and after installation', t => {
  const { home, state, ok } = fixture(t);
  const shared = join(home, '.agents/skills');
  const alias = join(home, '.claude/skills');
  directoryLink(shared, alias);
  directoryLink(shared, join(home, '.codex/skills'));
  ok('install', { flags: ['--dry-run'] });
  assert.equal(exists(shared), false);
  ok('install');
  assert.deepEqual(json(state).links.map(link => link.path), [
    join(shared, 'demo'), join(home, '.gemini/config/skills/demo')
  ]);
  assert.match(read(join(alias, 'demo/SKILL.md')), /Hello/);
  ok('status');
  ok('update');
  ok('uninstall');
  assert.ok(fs.lstatSync(alias).isSymbolicLink());
  assert.equal(exists(join(alias, 'demo')), false);
});

for (const ready of [false, true]) {
  test(`an earlier client alias keeps the recorded path when its target starts ${ready ? 'present' : 'missing'}`, t => {
    const { home, state, ok } = fixture(t);
    const target = join(home, '.gemini/config/skills');
    const alias = join(home, '.claude/skills');
    if (ready) mkdir(target);
    directoryLink(target, alias);
    ok('install');
    const original = json(state);
    assert.equal(original.links.length, 2);
    assert.ok(original.links.some(link => link.path === join(ready ? alias : target, 'demo')));
    assert.match(read(join(alias, 'demo/SKILL.md')), /Hello/);
    ok('status');
    ok('update');
    ok('update', { flags: ['--adopt-links'] });
    assert.deepEqual(json(state), original);
    ok('uninstall');
    assert.ok(fs.lstatSync(alias).isSymbolicLink());
    assert.equal(exists(join(target, 'demo')), false);
  });
}

test('an unrelated dangling client or legacy directory is reported and left alone', t => {
  const { home, state, ok } = fixture(t);
  const other = join(home, 'other/skills');
  const broken = [join(home, '.claude/skills'), join(home, '.codex/skills')];
  for (const path of broken) directoryLink(other, path);
  const output = ok('install');
  for (const path of broken) {
    assert.ok(output.split('\n').some(line => line.includes(path) && /失效|无效|跳过/.test(line)), output);
  }
  assert.match(read(join(home, '.agents/skills/demo/SKILL.md')), /Hello/);
  assert.match(read(join(home, '.gemini/config/skills/demo/SKILL.md')), /Hello/);
  assert.equal(json(state).links.length, 2);
  ok('status');
  ok('update');
  ok('uninstall');
  assert.equal(exists(other), false);
  for (const path of broken) assert.ok(fs.lstatSync(path).isSymbolicLink());
});

test('unrecorded links require explicit adoption and a third-party target stays independent', t => {
  const { home, repo, state, run, ok } = fixture(t);
  ok('install');
  const recorded = json(state);
  const [lost, foreign] = recorded.links.splice(0, 2);
  write(state, encode(recorded));
  const other = join(home, 'external/demo');
  fs.cpSync(join(repo, 'skills/demo'), other, { recursive: true });
  fs.unlinkSync(foreign.path);
  directoryLink(other, foreign.path);
  for (const command of ['status', 'update', 'update', 'uninstall']) {
    const result = run(command);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /update --adopt-links/);
    assert.ok(result.output.includes(lost.path));
    assert.deepEqual(json(state), recorded);
    assert.match(read(join(lost.path, 'SKILL.md')), /Hello/);
  }
  const preview = ok('update', { flags: ['--adopt-links', '--dry-run'] });
  assert.match(preview, /接管/);
  assert.deepEqual(json(state), recorded);
  ok('update', { flags: ['--adopt-links'] });
  const managed = json(state).links;
  assert.ok(managed.some(item => item.path === lost.path));
  assert.ok(!managed.some(item => item.path === foreign.path));
  ok('status');
  ok('uninstall');
  assert.equal(exists(lost.path), false);
  assert.equal(fs.realpathSync(foreign.path), fs.realpathSync(other));
});

function fileIdentity(path) {
  const { dev, ino, birthtimeNs } = fs.lstatSync(path, { bigint: true });
  return { dev, ino, birthtimeNs };
}

test('same-revision updates verify the remote and only repair missing entries or add new clients', t => {
  const { repo, home, root, state, ok, run } = fixture(t);
  ok('install');
  const [missing, intact] = json(state).links;
  const stable = [root, join(root, 'skills/demo/SKILL.md'), intact.path];
  const initial = stable.map(fileIdentity);
  const ledger = fileIdentity(state);
  const trace = join(home, 'git-events.jsonl');
  ok('update', { env: { ...process.env, GIT_TRACE2_EVENT: trace } });
  const commands = read(trace).trim().split('\n').map(line => JSON.parse(line))
    .filter(event => event.event === 'cmd_name').map(event => event.name);
  assert.ok(!commands.includes('clone'), 'unchanged release downloaded again');
  ok('install');
  assert.deepEqual(stable.map(fileIdentity), initial);
  assert.deepEqual(fileIdentity(state), ledger);
  fs.unlinkSync(missing.path);
  ok('update');
  assert.match(read(join(missing.path, 'SKILL.md')), /Hello/);
  assert.deepEqual(stable.map(fileIdentity), initial);
  assert.deepEqual(fileIdentity(state), ledger);
  mkdir(join(home, '.codeium/windsurf'));
  const newEntry = join(home, '.codeium/windsurf/skills/demo');
  ok('update');
  assert.match(read(join(newEntry, 'SKILL.md')), /Hello/);
  assert.ok(json(state).links.some(link => link.path === newEntry));
  assert.deepEqual(stable.map(fileIdentity), initial);
  const updated = fileIdentity(state);
  fs.renameSync(repo, repo + '.offline');
  assert.equal(run('update').status, 1);
  assert.deepEqual(stable.map(fileIdentity), initial);
  assert.deepEqual(fileIdentity(state), updated);
  ok('status');
});

test('an interrupted same-revision repair rolls back only the new entry before retry', t => {
  const { repo, root, state, home, ok, run } = fixture(t);
  ok('install');
  const initial = [root, state].map(fileIdentity);
  mkdir(join(home, '.codeium/windsurf'));
  const newEntry = join(home, '.codeium/windsurf/skills/demo');
  const crash = `
    const fs = require('node:fs');
    const original = fs.renameSync;
    fs.renameSync = (from, to) => {
      original(from, to);
      if (to === ${JSON.stringify(newEntry)}) process.exit(65);
    };
  `;
  assert.equal(run('update', { crash }).status, 65);
  assert.ok(exists(newEntry));
  assert.deepEqual([root, state].map(fileIdentity), initial);
  fs.renameSync(repo, repo + '.offline');
  assert.equal(run('update').status, 1);
  assert.equal(exists(newEntry), false);
  assert.deepEqual([root, state].map(fileIdentity), initial);
  fs.renameSync(repo + '.offline', repo);
  ok('update');
  ok('status');
  assert.match(read(join(newEntry, 'SKILL.md')), /Hello/);
});
