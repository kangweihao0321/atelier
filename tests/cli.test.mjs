import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { manage } from '../atelier/sync.mjs';
import { config } from '../atelier/catalog.mjs';
import { directoryLink } from '../atelier/install.mjs';
import { newCandidates } from '../atelier/automation.mjs';
import { read, write, json, exists, remove, git, fingerprint, mkdir, files } from '../atelier/common.mjs';

const cli = resolve('bin/atelier.mjs');
const skill = (name, body = '') => `---\nname: ${name}\ndescription: Example\n---\n${body}\n`;

function commit(path) {
  git(path, 'add', '-A');
  git(path, '-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture',
    '-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'fixture');
}

function copyFixture(source, destination) {
  for (const relative of files(source)) {
    write(join(destination, relative), fs.readFileSync(join(source, relative)));
  }
}

function fixture(t) {
  const base = fs.mkdtempSync(join(tmpdir(), '技能 测试-'));
  t.after(() => remove(base));
  const dev = join(base, 'dev');
  const mirrors = join(base, 'inputs');
  const home = join(base, 'home');
  const release = join(home, '.atelier');
  const root = join(home, '.agents/skills');
  const file = name => join(dev, name);
  const source = (repo, name) => join(mirrors, repo, 'skills', name);
  for (const dir of ['bin', 'atelier', '.agents', '.codex-plugin', '.claude-plugin']) {
    copyFixture(dir, file(dir));
  }
  git(dev, 'init', '-b', 'main');
  const sources = {};
  for (const repo of ['pstack', 'matt']) {
    const path = join(mirrors, repo);
    mkdir(path);
    git(path, 'init', '-b', 'main');
    write(join(path, 'LICENSE'), 'MIT fixture\n');
    write(join(source(repo, 'tdd'), 'SKILL.md'), skill('tdd', repo));
    write(join(source(repo, 'tdd'), 'docs/ref.md'), 'Reference\n');
    sources[repo] = { repository: 'example/' + repo, path: 'skills', include: [] };
  }
  write(join(source('matt', 'reader'), 'SKILL.md'), skill('reader', 'Call /tdd. See [test](../tdd/SKILL.md)'));
  write(join(source('matt', 'script'), 'SKILL.md'), skill('script'));
  write(join(source('matt', 'script'), 'test.sh'), 'touch SHOULD_NEVER_RUN\n');
  for (const repo of Object.keys(sources)) commit(join(mirrors, repo));
  write(file('atelier.yaml'), JSON.stringify({ sources }));
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args, '--home', home, '--mirrors', mirrors, '--from', dev],
      { cwd: dev, encoding: 'utf8', timeout: 30000 });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    return { status: result.status, output };
  }
  function ok(...args) {
    const result = run(...args, '--yes');
    assert.equal(result.status, 0, result.output);
    return result.output;
  }
  function fail(pattern, ...args) {
    const result = run(...args);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, pattern);
  }
  function approval(...args) {
    const preview = ok(...args, '--dry-run');
    const tokens = [...preview.matchAll(/--approve-scripts ([a-f0-9]{64})/g)];
    assert.ok(tokens.length, 'Expected a snapshot-bound approval in the preview');
    return tokens.flatMap(match => ['--approve-scripts', match[1]]);
  }
  function prepare() {
    ok('add', 'matt/tdd');
    commit(dev);
  }
  return { dev, mirrors, file, source, home, release, root, ok, fail, prepare, approval };
}

test('spec and inventory agree with the two plugin manifests', () => {
  const current = config(process.cwd());
  assert.ok(current.sources);
  const manifest = json('.codex-plugin/plugin.json');
  assert.deepEqual(manifest, json('.claude-plugin/plugin.json'));
  assert.equal(manifest.name, 'atelier');
  assert.equal(manifest.repository, 'https://github.com/kangweihao0321/atelier');
  assert.equal(json('package.json').name, manifest.name);
  assert.deepEqual(json('package.json').bin, { atelier: 'bin/atelier.mjs' });
  assert.ok(exists('bin/atelier.mjs'));
  for (const path of ['.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json']) {
    assert.equal(json(path).name, manifest.name);
    assert.equal(json(path).plugins[0].name, manifest.name);
  }
  const records = json('atelier.lock.json');
  assert.deepEqual(new Set(Object.keys(records)), current.selected);
  if (current.bundled) {
    assert.equal(fingerprint('upstream/pstack'), json('upstream/pstack.lock.json').content);
    assert.ok(exists('adapters/pstack.md'));
  }
  for (const record of Object.values(records)) {
    assert.equal(fingerprint(join('skills', record.name)), record.content);
  }
  for (const file of fs.readdirSync('.github/workflows')) parse(read(join('.github/workflows', file)));
});

test('search, info, add, edit YAML, sync, list, remove and rename references', t => {
  const { file, ok, fail } = fixture(t);
  assert.match(ok('search', 'tdd'), /pstack\/tdd/);
  assert.match(ok('info', 'matt/reader'), /matt\/tdd/);
  fail(/缺少必需项/, 'add', 'matt/reader', '-y');
  ok('add', 'matt/tdd', 'matt/reader');
  assert.equal(read(file('skills/tdd/docs/ref.md')), 'Reference\n');
  const settings = parse(read(file('atelier.yaml')));
  settings.sources.pstack.include.push('tdd');
  write(file('atelier.yaml'), JSON.stringify(settings));
  assert.match(ok('sync', '--dry-run'), /改名/);
  assert.ok(exists(file('skills/tdd')));
  ok('sync');
  assert.match(ok('list'), /pstack-tdd/);
  assert.match(read(file('skills/matt-tdd/SKILL.md')), /name: matt-tdd/);
  assert.match(read(file('skills/reader/SKILL.md')), /Call \/matt-tdd.*\.\.\/matt-tdd/);
  fail(/缺少必需项/, 'remove', 'matt/tdd', '-y');
  ok('remove', 'pstack/tdd');
  assert.match(read(file('skills/reader/SKILL.md')), /Call \/tdd/);
  assert.ok(!exists(file('skills/matt-tdd')));
  assert.match(ok('sync'), /没有内容变化/);
});

test('scripts require separate approval on import and on change', t => {
  const { fail, file, ok, source, mirrors, approval } = fixture(t);
  fail(/明确确认/, 'add', 'matt/script', '-y');
  assert.ok(!exists(file('skills/script')));
  ok('add', 'matt/script', ...approval('add', 'matt/script'));
  write(join(source('matt', 'script'), 'test.sh'), 'touch SHOULD_NEVER_RUN\n# changed\n');
  commit(join(mirrors, 'matt'));
  fail(/明确确认/, 'sync', '-y');
  assert.ok(!exists(file('SHOULD_NEVER_RUN')));
  assert.doesNotMatch(read(file('skills/script/test.sh')), /changed/);
});

test('unrelated upstream commits, local changes, private name collisions and invalid selections', t => {
  const { fail, ok, file, mirrors, approval } = fixture(t);
  write(file('skills/tdd/SKILL.md'), skill('tdd', 'personal'));
  fail(/个人技能/, 'add', 'matt/tdd', '-y');
  ok('add', 'matt/script', ...approval('add', 'matt/script'));
  write(join(mirrors, 'matt', 'other'), 'unrelated');
  commit(join(mirrors, 'matt'));
  assert.match(ok('sync'), /没有内容变化/);
  fail(/未找到/, 'add', 'matt/missing', '-y');
  write(file('skills/script/local'), 'user');
  fail(/本地改动/, 'sync', '-y');
  assert.match(read(file('skills/tdd/SKILL.md')), /personal/);
});

test('independent installation, shared Codex, Claude and Antigravity entries, update and uninstall', t => {
  const { prepare, home, ok, root, release, dev, source, mirrors, file } = fixture(t);
  prepare();
  const legacy = join(home, '.codex/skills/tdd');
  copyFixture(file('skills/tdd'), legacy);
  mkdir(join(home, '.claude'));
  mkdir(join(home, '.gemini/config'));
  ok('install', '--dry-run');
  assert.ok(exists(legacy) && !exists(release));
  ok('install');
  assert.ok(!exists(legacy));
  const target = join(release, 'skills/tdd');
  for (const directory of [root, join(home, '.claude/skills'), join(home, '.gemini/config/skills')]) {
    assert.equal(fs.realpathSync(join(directory, 'tdd')), fs.realpathSync(target));
  }
  assert.match(ok('status'), /Antigravity/);
  ok('install');
  write(join(source('matt', 'tdd'), 'SKILL.md'), skill('tdd', 'new version'));
  commit(join(mirrors, 'matt'));
  ok('sync');
  commit(dev);
  const liveFile = join(root, 'tdd/SKILL.md');
  assert.doesNotMatch(read(liveFile), /new version/);
  ok('update');
  assert.match(read(liveFile), /new version/);
  ok('uninstall');
  assert.ok(!exists(release) && !exists(join(root, 'tdd')));
  assert.doesNotMatch(read(join(legacy, 'SKILL.md')), /new version/);
});

test('different local skills, foreign links, local edits and failed updates preserve user data', t => {
  const { prepare, home, ok, fail, release, root } = fixture(t);
  prepare();
  const custom = join(home, '.codex/skills/tdd/SKILL.md');
  write(custom, 'custom');
  assert.match(ok('install'), /已跳过/);
  assert.ok(!exists(join(root, 'tdd')));
  assert.equal(read(custom), 'custom');
  remove(join(home, '.codex/skills/tdd'));
  ok('update');
  write(join(release, 'local.txt'), 'local edit');
  fail(/本地改动/, 'update', '-y');
  assert.ok(exists(join(root, 'tdd/SKILL.md')));
  remove(join(release, 'local.txt'));
  fs.unlinkSync(join(root, 'tdd'));
  write(join(root, 'tdd/custom'), 'mine');
  ok('uninstall');
  assert.equal(read(join(root, 'tdd/custom')), 'mine');
});

test('a late failure while connecting another tool rolls back the release and the migration', t => {
  const { prepare, home, ok, fail, file, release, root } = fixture(t);
  prepare();
  const old = join(home, '.codex/skills/tdd');
  copyFixture(file('skills/tdd'), old);
  write(join(home, '.claude/skills'), 'occupied');
  fail(/ENOTDIR|EEXIST|ENOENT/, 'install', '-y');
  assert.ok(exists(old) && !exists(release) && !exists(join(root, 'tdd')));
  remove(join(home, '.claude/skills'));
  ok('install');
  write(join(old, 'mine'), 'keep');
  fail(/未恢复/, 'uninstall', '--yes');
  assert.equal(read(join(old, 'mine')), 'keep');
});

test('Windows junction fallback never silently copies', () => {
  const calls = [];
  const denied = Object.assign(new Error('no permission'), { code: 'EPERM' });
  directoryLink('target', 'entry', 'win32', (_, __, kind) => {
    calls.push(kind);
    if (kind === 'dir') throw denied;
  });
  assert.deepEqual(calls, ['dir', 'junction']);
  assert.throws(() => directoryLink('target', 'entry', 'win32', () => { throw denied; }));
});

test('new candidates only, no duplicate reports on a second run', () => {
  const inventory = ['a/known', 'a/selected', 'a/new'].map(id => ({ id, description: 'summary', url: 'link' }));
  const lines = newCandidates(inventory, ['a/known'], { 'a/selected': {} }, '');
  assert.equal(lines.length, 1);
  assert.deepEqual(newCandidates(inventory, ['a/known'], { 'a/selected': {} }, lines[0]), []);
});

test('all uses reviewed inventory, permits explicit additions and tracks exclusions', t => {
  const { file, ok, fail, source, mirrors } = fixture(t);
  const settings = parse(read(file('atelier.yaml')));
  settings.sources.pstack = { repository: 'example/pstack', path: 'skills', mode: 'all', exclude: [] };
  write(file('atelier.yaml'), JSON.stringify(settings));
  fail(/catalog.json/, 'sync', '-y');
  write(file('catalog.json'), '["pstack/tdd"]');
  write(join(source('pstack', 'later'), 'SKILL.md'), skill('later'));
  commit(join(mirrors, 'pstack'));
  ok('sync');
  assert.ok(exists(file('skills/tdd')));
  assert.ok(!exists(file('skills/later')));
  ok('add', 'pstack/later');
  assert.deepEqual(json(file('catalog.json')), ['pstack/later', 'pstack/tdd']);
  ok('remove', 'pstack/tdd');
  assert.deepEqual(parse(read(file('atelier.yaml'))).sources.pstack.exclude, ['tdd']);
  assert.ok(!exists(file('skills/tdd')));
  assert.match(ok('sync'), /没有内容变化/);
  ok('add', 'pstack/tdd');
  assert.deepEqual(parse(read(file('atelier.yaml'))).sources.pstack.exclude, []);
});

function bundleFixture(t) {
  const context = fixture(t);
  const { file, home, mirrors } = context;
  const settings = parse(read(file('atelier.yaml')));
  settings.sources.pstack = { repository: 'cursor/plugins', path: 'pstack/skills', mode: 'all', exclude: [] };
  write(file('atelier.yaml'), JSON.stringify(settings));
  const names = ['poteto-mode', 'poteto-help', 'setup-pstack', 'no-comments'];
  write(file('catalog.json'), JSON.stringify(names.map(name => 'pstack/' + name)));
  const repo = join(mirrors, 'pstack');
  const pack = join(repo, 'pstack');
  for (const name of names) write(join(pack, 'skills', name, 'SKILL.md'), skill(name, '../../README.md'));
  for (const path of ['README.md', 'LICENSE', 'agents/poteto-agent.md', 'agents/comment-sicko.md',
    'docs/guide/README.md', 'docs/harness/claude-code.md', 'automations/benny/README.md', 'assets/logo.png']) {
    write(join(pack, path), 'fixture');
  }
  for (const path of ['plugin.json', '.cursor-plugin/plugin.json']) write(join(pack, path), '{"version":"1"}');
  commit(repo);
  for (const dir of ['adapters', 'agents']) copyFixture(dir, file(dir));
  for (const dir of ['.codex', '.gemini/config', '.claude']) mkdir(join(home, dir));
  return { ...context, pack, repo, names };
}

test('removed optional skills stay unavailable in help and playbooks until explicitly restored', t => {
  const { file, repo, pack, ok, fail } = bundleFixture(t);
  write(join(pack, 'skills/tdd/SKILL.md'), skill('tdd'));
  write(join(pack, 'skills/poteto-help/SKILL.md'), skill('poteto-help', '[`/tdd`](../tdd/SKILL.md)'));
  write(join(pack, 'skills/poteto-mode/playbooks/bug.md'), 'Use **tdd** skill. Run /tdd.');
  commit(repo);
  ok('add', 'pstack/tdd');
  const guide = file('skills/poteto-help/SKILL.md');
  const work = file('skills/poteto-mode/playbooks/bug.md');
  const before = [read(guide), read(work)];
  const preview = ok('remove', 'pstack/tdd', '--dry-run');
  assert.match(preview, /poteto-help.*目录.*pstack\/tdd/);
  assert.match(preview, /poteto-mode.*跳过.*playbooks\/bug.md/);
  assert.deepEqual([read(guide), read(work)], before);
  ok('remove', 'pstack/tdd');
  const removed = [read(guide), read(work)];
  assert.ok(removed[0].endsWith('⟦目录未收录 pstack/tdd⟧\n'));
  assert.doesNotMatch(removed[0], /\]\(\.\.\/tdd\/|`\/tdd`/);
  assert.match(removed[1], /未收录 pstack\/tdd.*跳过/);
  assert.doesNotMatch(removed[1], /Run \/tdd|\*\*tdd\*\*/);
  write(file('skills/tdd/SKILL.md'), skill('tdd', 'personal'));
  ok('remove', 'pstack/setup-pstack');
  ok('sync');
  assert.deepEqual([read(guide), read(work)], removed);
  fail(/个人技能/, 'add', 'pstack/tdd', '--yes');
  remove(file('skills/tdd'));
  ok('add', 'pstack/tdd');
  assert.deepEqual([read(guide), read(work)], before);
});

test('configuration-only preview names the changed selection and preserves the plugin version', async t => {
  const { dev, file, mirrors, ok } = fixture(t);
  const settings = parse(read(file('atelier.yaml')));
  settings.sources.pstack = { repository: 'example/pstack', path: 'skills', mode: 'all', exclude: [] };
  write(file('catalog.json'), '["pstack/tdd"]');
  write(file('atelier.yaml'), JSON.stringify(settings));
  ok('sync');
  const version = json(file('.claude-plugin/plugin.json')).version;
  settings.sources.pstack.exclude.push('tdd');
  const pending = JSON.stringify(settings);
  write(file('atelier.yaml'), pending);
  const preview = ok('add', 'pstack/tdd', '--dry-run');
  assert.match(preview, /atelier.yaml.*pstack.exclude.*移除.*tdd/);
  assert.doesNotMatch(preview, /没有内容变化/);
  await manage(dev, 'add', ['pstack/tdd'], { mirrors }, async () => false);
  assert.equal(read(file('atelier.yaml')), pending);
  assert.match(ok('add', 'pstack/tdd'), /atelier.yaml.*pstack.exclude/);
  assert.deepEqual(parse(read(file('atelier.yaml'))).sources.pstack.exclude, []);
  assert.equal(json(file('.claude-plugin/plugin.json')).version, version);
});

test('renamed mandatory calls still block offline removal and a full sync', t => {
  const { file, mirrors, repo, pack, source, ok, fail } = bundleFixture(t);
  write(join(pack, 'skills/poteto-mode/SKILL.md'), skill('poteto-mode', 'Use **unslop**.'));
  write(join(pack, 'skills/unslop/SKILL.md'), skill('unslop'));
  write(join(source('matt', 'unslop'), 'SKILL.md'), skill('unslop'));
  commit(repo);
  commit(join(mirrors, 'matt'));
  ok('add', 'pstack/unslop', 'matt/unslop');
  assert.match(read(file('skills/poteto-mode/SKILL.md')), /\*\*pstack-unslop\*\*/);
  const before = read(file('atelier.lock.json'));
  const missing = /poteto-mode 缺少必需项 pstack\/unslop/;
  fail(missing, 'remove', 'pstack/unslop', '--yes');
  const settings = parse(read(file('atelier.yaml')));
  settings.sources.pstack.exclude = ['unslop'];
  write(file('atelier.yaml'), JSON.stringify(settings));
  fail(missing, 'sync', '--yes');
  assert.equal(read(file('atelier.lock.json')), before);
});

test('shared and native role entries follow their owners across removal, rollback and restoration', async t => {
  const { dev, file, mirrors, ok, home } = bundleFixture(t);
  const active = file('agents/comment-sicko.md');
  const other = file('agents/poteto-agent.md');
  const personal = file('agents/mine.md');
  const shared = join(home, '.claude/agents/comment-sicko.md');
  const original = read(active);
  write(personal, 'my own agent');
  ok('sync');
  commit(dev);
  ok('install');
  assert.equal(read(shared), original);
  const args = ['remove', 'pstack/no-comments'];
  assert.match(ok(...args, '--dry-run'), /停用.*comment-sicko/);
  assert.equal(read(active), original);
  await assert.rejects(manage(dev, 'remove', args.slice(1), { mirrors }, async () => {
    write(active, original + '\n');
    return true;
  }), /预览后/);
  assert.equal(read(active), original + '\n');
  write(active, original);
  ok(...args);
  assert.ok(!exists(active) && exists(other));
  commit(dev);
  ok('update');
  assert.ok(!exists(shared));
  assert.ok(exists(join(home, '.claude/agents/poteto-agent.md')));
  ok('remove', 'pstack/poteto-mode');
  assert.ok(!exists(other));
  assert.equal(read(personal), 'my own agent');
  ok('add', 'pstack/no-comments', 'pstack/poteto-mode');
  commit(dev);
  ok('update');
  assert.equal(read(active), original);
  assert.equal(read(shared), original);
  assert.equal(read(personal), 'my own agent');
  ok('uninstall');
});

test('a lost inactive role stops reactivation before the associated skill is published', t => {
  const { file, ok, fail } = bundleFixture(t);
  ok('sync');
  ok('remove', 'pstack/no-comments');
  remove(file('adapters/inactive-roles/comment-sicko.md'));
  fail(/缺少.*comment-sicko/, 'add', 'pstack/no-comments', '--yes');
  assert.ok(!exists(file('skills/no-comments')));
});

test('unknown content in a plugin role destination is never moved or overwritten', t => {
  const { file, ok, fail } = bundleFixture(t);
  ok('sync');
  const role = file('agents/comment-sicko.md');
  write(role, 'mine');
  fail(/角色/, 'remove', 'pstack/no-comments', '--yes');
  assert.equal(read(role), 'mine');
  assert.ok(exists(file('skills/no-comments')));
});

test('official pstack resources follow selected capabilities in either selection mode', t => {
  const { file, names, ok, repo, pack } = bundleFixture(t);
  write(join(pack, 'skills/tdd/SKILL.md'), skill('tdd'));
  commit(repo);
  ok('sync');
  const lock = read(file('atelier.lock.json'));
  const resources = file('upstream/pstack.lock.json');
  const bundle = read(resources);
  const settings = parse(read(file('atelier.yaml')));
  settings.sources.pstack = { repository: 'cursor/plugins', path: 'pstack/skills', mode: 'select', include: names };
  write(file('atelier.yaml'), JSON.stringify(settings));
  assert.match(ok('sync'), /没有内容变化/);
  assert.equal(read(file('atelier.lock.json')), lock);
  assert.equal(read(resources), bundle);
  ok('add', 'pstack/tdd');
  ok('remove', ...names.map(name => 'pstack/' + name));
  assert.ok(exists(file('skills/tdd/SKILL.md')));
  assert.ok(!exists(resources) && !exists(file('upstream/pstack')));
  ok('add', 'pstack/poteto-mode');
  assert.equal(read(resources), bundle);
  assert.match(read(file('skills/poteto-mode/SKILL.md')), /adapters\/pstack.md/);
});

test('excluding all pstack skills offline retires the bundle until a dependent skill is selected', t => {
  const { ok, file, names, mirrors } = bundleFixture(t);
  ok('sync');
  const offline = mirrors + '-offline';
  fs.renameSync(mirrors, offline);
  ok('remove', ...names.map(name => 'pstack/' + name));
  assert.ok(!exists(file('upstream/pstack.lock.json')) && !exists(file('upstream/pstack')));
  fs.renameSync(offline, mirrors);
  assert.match(ok('sync'), /没有内容变化/);
  ok('add', 'pstack/poteto-help');
  assert.ok(exists(file('upstream/pstack/README.md')));
});

test('bundle gates companion changes, verifies releases and manages only its own role files', t => {
  const { file, home, repo, pack, dev, ok, fail, release, approval } = bundleFixture(t);
  const personal = join(home, '.claude/agents/comment-sicko.md');
  write(personal, 'mine');
  ok('sync');
  assert.match(read(file('skills/poteto-help/SKILL.md')), /upstream\/pstack\/README.md/);
  assert.ok(!exists(file('upstream/pstack/skills')));
  commit(dev);
  assert.match(ok('install'), /子代理入口已占用/);
  const paths = ['.codex/agents/poteto-agent.toml', '.claude/agents/poteto-agent.md',
    '.gemini/config/agents/poteto-agent.md'].map(path => join(home, path));
  for (const path of paths) assert.match(read(path), /poteto-agent/);
  write(join(pack, 'docs/helper.sh'), 'exit 1');
  commit(repo);
  fail(/明确确认/, 'sync', '-y');
  assert.ok(!exists(file('upstream/pstack/docs/helper.sh')));
  ok('sync', ...approval('sync'));
  commit(dev);
  ok('update');
  ok('update');
  ok('status');
  write(file('upstream/pstack/README.md'), 'changed');
  fail(/本地改动/, 'sync', '--yes');
  commit(dev);
  fail(/校验失败/, 'update', '--yes');
  assert.equal(read(join(release, 'upstream/pstack/README.md')), 'fixture');
  ok('uninstall');
  assert.equal(read(personal), 'mine');
  for (const path of paths) assert.ok(!exists(path));
});

test('files added during confirmation survive and a second writer cannot interfere', async t => {
  const { prepare, dev, mirrors, file } = fixture(t);
  prepare();
  const target = file('skills/tdd/my-notes.txt');
  const original = read(file('atelier.yaml'));
  let rejected = false;
  const confirm = async () => {
    const other = spawnSync(process.execPath, [cli, 'remove', 'matt/tdd', '--mirrors', mirrors, '--yes'],
      { cwd: dev, encoding: 'utf8', timeout: 10000 });
    rejected = other.status === 1 && other.stderr.includes('正在同步');
    write(target, 'keep me');
    return true;
  };
  await assert.rejects(manage(dev, 'remove', ['matt/tdd'], { mirrors }, confirm), /预览后/);
  assert.ok(rejected);
  assert.equal(read(target), 'keep me');
  assert.equal(read(file('atelier.yaml')), original);
});

test('a changed manifest or staged file invalidates the preview', async t => {
  const { prepare, dev, mirrors, file, ok } = fixture(t);
  prepare();
  const original = read(file('atelier.yaml'));
  await assert.rejects(manage(dev, 'remove', ['matt/tdd'], { mirrors }, async () => {
    write(file('atelier.yaml'), original + '\n');
    return true;
  }), /预览后/);
  assert.equal(read(file('atelier.yaml')), original + '\n');
  await assert.rejects(manage(dev, 'add', ['matt/reader'], { mirrors }, async () => {
    const stage = fs.readdirSync(dev).find(path => path.startsWith('.atelier-stage-'));
    write(file(stage + '/skills/reader/late.txt'), 'modified');
    return true;
  }), /预览后/);
  assert.ok(!exists(file('skills/reader')));
  ok('add', 'matt/reader');
});

test('adding, renaming and removing do not pull unrelated updates, even if upstream no longer exists', t => {
  const { ok, dev, file, mirrors, source } = fixture(t);
  ok('add', 'matt/tdd', 'matt/reader');
  const initial = json(file('atelier.lock.json'));
  write(join(source('matt', 'reader'), 'new.txt'), 'unreviewed');
  write(join(source('matt', 'tdd'), 'new.txt'), 'unreviewed');
  commit(join(mirrors, 'matt'));
  ok('add', 'pstack/tdd');
  assert.equal(json(file('atelier.lock.json'))['matt/tdd'].revision, initial['matt/tdd'].revision);
  assert.ok(!exists(file('skills/matt-tdd/new.txt')));
  assert.ok(!exists(file('skills/reader/new.txt')));
  assert.match(read(file('skills/reader/SKILL.md')), /\/matt-tdd/);
  fs.renameSync(mirrors, join(dev, 'offline'));
  ok('remove', 'pstack/tdd');
  assert.deepEqual(json(file('atelier.lock.json')), initial);
  fs.renameSync(join(dev, 'offline'), mirrors);
  ok('sync');
  assert.equal(read(file('skills/reader/new.txt')), 'unreviewed');
});

test('script approval covers a specific commit and payload, not a boolean or unrelated approval', t => {
  const { ok, fail, file, source, mirrors, approval } = fixture(t);
  const add = ['add', 'matt/script'];
  const first = approval(...add);
  fail(/approve-scripts/, ...add, '--approve-scripts', '--yes');
  write(join(mirrors, 'matt', 'new-note'), 'same payload, new revision');
  commit(join(mirrors, 'matt'));
  fail(/授权/, ...add, ...first, '--yes');
  const second = approval(...add);
  write(join(source('matt', 'script'), 'test.sh'), '# revised fixture');
  commit(join(mirrors, 'matt'));
  fail(/授权/, ...add, ...second, '--yes');
  assert.ok(!exists(file('skills/script')));
  ok(...add, ...approval(...add));
  assert.equal(read(file('skills/script/test.sh')), '# revised fixture');
  assert.ok(!exists(file('SHOULD_NEVER_RUN')));
});

test('a failed sync restores already replaced entries and keeps rollback material if a path was reclaimed', async t => {
  const { prepare, dev, mirrors, file } = fixture(t);
  prepare();
  const skill = file('skills/tdd');
  const original = fingerprint(skill);
  const rename = fs.renameSync;
  let occupied = false;
  fs.renameSync = (from, to) => {
    if (from === file('atelier.lock.json')) {
      if (occupied) write(join(skill, 'user.txt'), 'keep');
      throw new Error('simulated write failure');
    }
    return rename(from, to);
  };
  try {
    await assert.rejects(manage(dev, 'remove', ['matt/tdd'], { mirrors, yes: true }), /simulated write failure/);
    assert.equal(fingerprint(skill), original);
    occupied = true;
    await assert.rejects(manage(dev, 'remove', ['matt/tdd'], { mirrors, yes: true }), /保留恢复材料/);
    const backup = fs.readdirSync(dev).find(name => name.startsWith('.atelier-rollback-'));
    assert.equal(fingerprint(join(dev, backup, 'skills/tdd')), original);
    assert.equal(read(join(skill, 'user.txt')), 'keep');
    await assert.rejects(manage(dev, 'remove', ['matt/tdd'], { mirrors, yes: true }), /上次同步尚未恢复/);
  } finally {
    fs.renameSync = rename;
  }
});
