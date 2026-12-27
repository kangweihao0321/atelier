import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ask, check, clone, encode, exists, fingerprint, git, json, mkdir, official, read, validName, write } from './common.mjs';
import { withInstallation } from './install-transaction.mjs';
import { discoverAgents } from './agents.mjs';
import { adapterPath, defaultLayout } from './pstack-rules.mjs';
import { verifiedBundle } from './pstack.mjs';

const windows = process.platform === 'win32';

function layout(options, name = 'atelier') {
  const home = options.home ? resolve(options.home) : homedir();
  const root = join(home, '.' + name);
  const stateDir = join(home, '.local/state', name);
  const config = join(home, '.config', name);
  const stateFile = join(stateDir, 'install.json');
  const launcher = join(home, '.local/bin', windows ? name + '.cmd' : name);
  const entry = join(root, 'bin', name + '.mjs');
  const state = json(stateFile, { links: [], backups: [] });
  check(state.schemaVersion === undefined || state.schemaVersion === defaultLayout.schemaVersion,
    '无法识别安装记录，请使用最新版本的启动器 ' + stateFile);
  return { home, root, stateDir, config, stateFile, launcher, entry, state, managed: state.links, isolated: !!options.home,
    moduleName: name === 'atelier' ? name : 'shelf' };
}

function linkTarget(path) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isSymbolicLink()) return null;
  return resolve(dirname(path), fs.readlinkSync(path));
}

function linked(path, target) {
  return linkTarget(path) === resolve(target);
}

// Windows can link regular files without developer-mode symlink privileges.
// A hard link must be replaced on every release switch, before retiring the old tree.
function owned(link) {
  if (linked(link.path, link.target)) return true;
  if (!windows || !link.role) return false;
  const file = fs.lstatSync(link.path, { throwIfNoEntry: false, bigint: true });
  const target = fs.lstatSync(link.target, { throwIfNoEntry: false, bigint: true });
  return file?.isFile() && target?.isFile() && file.dev === target.dev && file.ino === target.ino;
}

function validLink(link) {
  return owned(link) && (link.role ? exists(link.target) : exists(join(link.path, 'SKILL.md')));
}

function connect(link) {
  if (!link.role) return directoryLink(link.target, link.path);
  if (windows) return fs.linkSync(link.target, link.path);
  fs.symlinkSync(link.target, link.path, 'file');
}

export function directoryLink(target, path, platform = process.platform, symlink = fs.symlinkSync) {
  try {
    symlink(target, path, 'dir');
  } catch (error) {
    if (platform !== 'win32' || !['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) throw error;
    symlink(target, path, 'junction');
  }
}

const metadata = name => ['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(basename(name));
const managedFile = name => !metadata(name);

function inspectRelease(root, installed, records) {
  const include = installed ? managedFile : undefined;
  const skills = join(root, 'skills');
  const names = exists(skills) ? fs.readdirSync(skills).filter(name => !name.startsWith('.') && !metadata(name)) : [];
  for (const name of names) {
    validName(name);
    const folder = join(skills, name);
    const file = join(folder, 'SKILL.md');
    check(!linkTarget(folder) && exists(file) && !linkTarget(file), '无效技能目录 ' + name);
    const declared = read(file).match(/^name:\s*["']?([a-z0-9_-]+)["']?[ \t]*\r?$/m)?.[1];
    check(name === declared, `技能名称与目录不一致 ${name}`);
  }
  for (const item of Object.values(records)) {
    check(names.includes(item.name) && fingerprint(join(skills, item.name), include) === item.content,
      '技能内容与记录不一致 ' + item.name);
  }
  const bundle = verifiedBundle(root, include);
  if (bundle) check(exists(join(root, adapterPath)), '缺少客户端适配说明');
  return { names, bundle };
}

function shellLauncher(entry) {
  return `@echo off\r\nnode "${entry.replaceAll('%', '%%')}" %*\r\n`;
}

function launcherOwned({ launcher, entry }) {
  if (!windows) return linked(launcher, entry);
  return exists(launcher) && fs.lstatSync(launcher).isFile() && read(launcher) === shellLauncher(entry);
}

function matchingDigest(existing, incoming) {
  try {
    if (!fs.lstatSync(existing).isDirectory()) return null;
    const digest = fingerprint(existing, managedFile);
    return digest === fingerprint(incoming, managedFile) ? digest : null;
  } catch {
    return null;
  }
}

function inspectBackup({ backup, digest }) {
  try {
    if (!exists(backup)) return { problem: '备份缺失' };
    if (!fs.lstatSync(backup).isDirectory() || !fs.lstatSync(join(backup, 'SKILL.md')).isFile()) {
      return { problem: '备份不是普通技能目录' };
    }
    const actual = fingerprint(backup, managedFile);
    if (digest !== undefined && actual !== digest) return { problem: '备份内容已更改' };
    return { digest: actual };
  } catch (error) {
    return { problem: '备份无法核验 ' + error.message };
  }
}

function verifiedBackups(backups) {
  const failures = [];
  const verified = backups.map(item => {
    const { digest, problem } = inspectBackup(item);
    if (problem) failures.push(`${problem} ${item.path} → ${item.backup}`);
    else if (item.digest === undefined) {
      console.log('旧备份没有摘要，确认更新后以当前内容建立基线，无法核验此前的改动', item.backup);
    }
    return { ...item, digest };
  });
  check(!failures.length, failures.join('\n'));
  return verified;
}

function installationRules(layout, release) {
  const rules = json(join(release, layout.moduleName, 'install-layout.json'), defaultLayout);
  const records = json(join(release, layout.moduleName + '.lock.json'));
  check(rules.schemaVersion === defaultLayout.schemaVersion && rules.roles &&
    typeof rules.roles === 'object' && !Array.isArray(rules.roles),
    '无法识别安装规则，请使用最新版启动器升级');
  const directories = new Set(layout.managed.filter(link => !link.role).map(link => dirname(link.path)));
  const agents = discoverAgents(layout.home, layout.isolated, rules.clients ?? defaultLayout.clients, directories);
  const entries = [];
  const { names, bundle } = inspectRelease(release, release === layout.root, records ?? {});
  for (const name of names) {
    const incoming = join(release, 'skills', name);
    const target = join(layout.root, 'skills', name);
    for (const { directory, legacy } of agents.groups) {
      const link = { path: join(directory, name), target };
      entries.push({ link, incoming, legacy: legacy.map(dir => join(dir, name)) });
    }
  }
  if (bundle) {
    check(records, '缺少技能锁文件 ' + release);
    for (const [name, skill] of Object.entries(rules.roles)) {
      validName(name);
      const item = records['pstack/' + validName(skill)];
      if (!item) continue;
      for (const { directory, format, skills } of agents.roles) {
        if (!skills) continue;
        const file = name + '.' + format;
        const source = join(format === 'toml' ? 'adapters/codex' : 'agents', file);
        check(fs.lstatSync(join(release, source)).isFile(), '缺少子代理适配 ' + source);
        const link = { path: join(directory, file), target: join(layout.root, source), role: true };
        entries.push({ link, requires: join(skills, item.name) });
      }
    }
  }
  return { agents, entries, schemaVersion: rules.schemaVersion };
}

function checkRecordedLinks(state, { entries }, adoptLinks = false) {
  const recorded = new Map(state.links.map(link => [link.path, link]));
  const missing = [];
  for (const { link } of entries) {
    const previous = recorded.get(link.path);
    if (previous?.target === link.target || !validLink(link)) continue;
    check(!previous, '入口目标与安装记录不符，请核对 ' + link.path);
    missing.push(link);
  }
  if (!missing.length) return state.links;
  const paths = missing.map(link => link.path + ' → ' + link.target).join('\n');
  check(adoptLinks, '入口缺少安装记录，请核对后执行 update --adopt-links 接管\n' + paths);
  console.log('接管已有入口\n' + paths);
  return [...state.links, ...missing];
}

function planInstall(layout, { agents, entries, schemaVersion }, revision = layout.state.revision) {
  const { stateDir, state } = layout;
  check(!agents.plugins.length, `已启用原生插件（${agents.plugins.join('、')}），请勿重复接入共享版。`);
  check(!exists(layout.launcher) || launcherOwned(layout), '命令入口已被占用 ' + layout.launcher);
  const backups = verifiedBackups(state.backups);
  const moves = [];
  const links = [];
  const reuse = new Set();
  const conflicts = [];
  const active = new Map(layout.managed.map(link => [link.path, link]));
  for (const { link, incoming, legacy = [], requires } of entries) {
    if (link.role && !links.some(item => item.path === requires)) continue;
    const migrate = [];
    const blocked = [];
    let connected = false;
    for (const path of [link.path, ...legacy]) {
      if (!exists(path)) continue;
      const previous = active.get(path);
      if (previous && (layout.legacy || previous.target === link.target) && owned(previous)) {
        if (!layout.legacy && path === link.path) connected = true;
        continue;
      }
      const digest = incoming && matchingDigest(path, incoming);
      if (digest) migrate.push({ path, backup: join(stateDir, 'backups', randomUUID(), basename(path)), digest });
      else blocked.push(path);
    }
    if (blocked.length) {
      conflicts.push(link.role ? '子代理入口已占用，保留原文件 ' + link.path :
        `${link.path} 已跳过，存在不同内容或其他链接 ${blocked.join('、')}`);
      continue;
    }
    if (connected && !(windows && link.role && revision !== state.revision)) reuse.add(link.path);
    moves.push(...migrate);
    links.push(link);
  }
  return { schemaVersion, moves, links, conflicts, backups, reuse };
}

function status(layout) {
  const { state, root } = layout;
  verifyExisting(layout);
  if (state.pending || (!state.revision && state.backups.length)) {
    for (const item of state.backups) console.log('待恢复', item.path, '←', item.backup, inspectBackup(item).problem ?? '');
    throw new Error('请核对原位置和备份后重试 uninstall');
  }
  const target = installationRules(layout, root);
  const { agents } = target;
  console.log(agents.detected.join('\n') || '没有检测到专用客户端，使用通用入口');
  if (agents.plugins.length) console.log('发现原生插件 ' + agents.plugins.join('、'));
  if (!state.revision) return console.log('尚未安装共享版');
  console.log(`正式版 ${state.revision}  ${root}`);
  checkRecordedLinks(state, target);
  const expected = planInstall(layout, target);
  for (const item of state.backups) console.log('备份', item.path, '→', item.backup);
  for (const conflict of expected.conflicts) console.log('⚠', conflict);
  const recorded = new Map(state.links.map(link => [link.path, link]));
  let valid = expected.conflicts.every(message => state.conflicts?.includes(message));
  for (const link of expected.links) {
    const actual = recorded.get(link.path);
    const ok = actual?.target === link.target && validLink(link);
    console.log(ok ? '正常' : '缺失', link.path, '→', link.target);
    if (!ok) valid = false;
    recorded.delete(link.path);
  }
  for (const obsolete of recorded.keys()) {
    valid = false;
    console.log('异常入口', obsolete);
  }
  // Older ledgers have no schema number. Account for every expected entry
  // above, and write the current schema only on a successful update.
  check(valid && launcherOwned(layout),
    '安装记录或入口不完整，请使用最新版本执行 update 修复。');
}

function verifyExisting(layout) {
  const { root, state } = layout;
  check(!linkTarget(root), '安装根目录已被其他链接占用 ' + root);
  if (!exists(root)) {
    check(!state.revision, '正式版丢失，请检查备份和安装记录');
    return;
  }
  check(state.revision && exists(join(root, '.git')), '保留未受管理的目录 ' + root);
  verifyCheckout(root, state.revision);
}

function verifyCheckout(root, revision) {
  check(git(root, 'rev-parse', 'HEAD') === revision, '正式版有本地改动，版本与记录不符');
  const changes = git(root, 'status', '--porcelain', '-z', '--ignored', '--untracked-files=all');
  for (const row of changes.split('\0').filter(Boolean)) {
    const path = row.slice(3);
    if (/^(\?\?|!!) /.test(row) && metadata(path) && fs.lstatSync(join(root, path)).isFile()) continue;
    throw new Error('正式版有本地改动，原内容保留。请核对 ' + row);
  }
}

function prepareRelease(source, staging, { root, state, legacy }) {
  if (state.revision && !legacy) {
    const head = git(root, 'ls-remote', '--exit-code', '--heads', '--', source, 'refs/heads/main');
    if (head === state.revision + '\trefs/heads/main') {
      return { directory: root, revision: state.revision };
    }
  }
  const revision = clone(source, staging);
  check(exists(join(staging, 'bin/atelier.mjs')), '缺少管理命令');
  git(staging, 'remote', 'set-url', 'origin', official);
  return { directory: staging, revision };
}

function verifyMigration({ legacy, managed, root, launcher, stateDir, config }) {
  check(legacy.state.revision && !legacy.state.pending, '请先用旧版处理待恢复的备份');
  check(fs.lstatSync(legacy.stateDir).isDirectory() && fs.lstatSync(legacy.stateFile).isFile() &&
    launcherOwned(legacy), '请先核对旧版记录和命令入口 ' + legacy.stateFile);
  for (const path of [root, stateDir, launcher]) check(!exists(path), '迁移目标已占用 ' + path);
  if (exists(legacy.config)) {
    check(fs.lstatSync(legacy.config).isDirectory() && !exists(config), '请先核对配置目录 ' + config);
  }
  for (const link of managed) {
    check(link.target.startsWith(legacy.root + sep) && owned(link), '旧入口已改变，请核对 ' + link.path);
  }
  for (const { backup } of legacy.state.backups) {
    check(resolve(backup).startsWith(join(legacy.stateDir, 'backups') + sep), '旧备份路径异常 ' + backup);
  }
}

function applyRelease(layout, plan, staging, revision, uninstall, { move, create }) {
  const { root, state, stateFile, stateDir, entry, launcher, legacy } = layout;
  const retired = root + '.previous-' + randomUUID();
  const pending = [];
  function retire(path) {
    const saved = path + '.atelier-old-' + randomUUID();
    move(path, saved, { discard: true });
  }
  for (const link of layout.managed) {
    if (!plan.reuse.has(link.path) && owned(link)) retire(link.path);
  }
  if (legacy) {
    retire(legacy.launcher);
    if (exists(legacy.config)) move(legacy.config, layout.config);
    move(legacy.stateDir, stateDir);
    plan.backups = verifiedBackups(plan.backups.map(item => ({
      ...item, backup: join(stateDir, relative(legacy.stateDir, item.backup))
    })));
  }
  for (const item of plan.moves) move(item.path, item.backup);
  if (!uninstall) {
    if (legacy || revision !== state.revision) {
      const current = legacy?.root ?? root;
      if (exists(current)) move(current, retired, { discard: true, checkout: state.revision });
      move(staging, root, { created: true, checkout: revision });
    }
    for (const link of plan.links) {
      if (!plan.reuse.has(link.path)) create(link.path, path => connect({ ...link, path }));
      check(validLink(link), '无法通过链接读取 ' + link.path);
    }
    if (!launcherOwned(layout)) {
      create(launcher, path => {
        if (windows) fs.writeFileSync(path, shellLauncher(entry), { flag: 'wx' });
        else fs.symlinkSync(entry, path);
      });
    }
  } else {
    for (const item of state.backups) {
      const { problem } = inspectBackup(item);
      if (problem || exists(item.path)) {
        console.log('未恢复', problem || '原位置已占用', item.path, '←', item.backup);
        pending.push(item);
      } else move(item.backup, item.path);
    }
    if (!pending.length) {
      if (launcherOwned(layout)) retire(launcher);
      if (exists(root)) move(root, retired, { discard: true, checkout: state.revision });
    }
  }
  const record = uninstall ? { ...state, links: [], backups: pending, pending: true } : {
    schemaVersion: plan.schemaVersion, revision, links: plan.links,
    backups: [...plan.backups, ...plan.moves], conflicts: plan.conflicts
  };
  if (uninstall && !pending.length) retire(stateFile);
  else if (!isDeepStrictEqual(record, state)) {
    if (exists(stateFile)) retire(stateFile);
    create(stateFile, path => write(path, encode(record)));
  }
  return pending;
}

export async function install(command, options) {
  const home = options.home ? resolve(options.home) : homedir();
  const legacyGuard = join(home, '.skill-shelf.installing');
  check(!exists(legacyGuard), '请先完成旧版安装任务 ' + legacyGuard);
  if (command === 'status') {
    check(!exists(join(home, '.atelier.installing')), '安装正在进行或未完成，请在任务结束后运行 update');
    if (exists(layout(options, 'skill-shelf').stateFile)) return console.log('已检测到旧共享版，使用新版 update 迁移');
    return status(layout(options));
  }
  const message = await withInstallation(home, options.dryRun, verifyCheckout, async (staging, transaction) => {
    const paths = layout(options);
    const uninstall = command === 'uninstall';
    const legacy = layout(options, 'skill-shelf');
    if (exists(legacy.stateFile)) {
      check(!uninstall, '请用旧版卸载，或先使用新版 update 迁移');
      paths.legacy = legacy;
      paths.state = legacy.state;
      paths.managed = legacy.managed;
      verifyMigration(paths);
      console.log('迁移共享版', legacy.root, '→', paths.root);
      console.log('迁移备份和报告', legacy.stateDir, '→', paths.stateDir);
      if (exists(legacy.config)) console.log('迁移配置', legacy.config, '→', paths.config);
    }
    const current = paths.legacy ?? paths;
    const { root, state } = paths;
    if (uninstall && !state.revision && !state.backups.length) return console.log('尚未安装共享版');
    if (command === 'update') check(state.revision, '请先安装共享版');
    check(uninstall || !state.pending, '仍有待恢复的备份，请先执行 uninstall');
    if (uninstall && state.backups.some(item => item.digest === undefined)) {
      verifiedBackups(state.backups);
      throw new Error('旧备份缺少摘要，请先核对备份并执行 ' + (state.revision ? 'update' : 'install') + ' 建立基线');
    }
    verifyExisting(current);
    if (state.revision && !state.pending) {
      paths.managed = checkRecordedLinks(state, installationRules(current, current.root), command === 'update' && options.adoptLinks);
    }
    const release = uninstall ? null : prepareRelease(options.from || official, staging, paths);
    const revision = release?.revision;
    const target = uninstall ? null : installationRules(paths, release.directory);
    const plan = uninstall ? { reuse: new Set(), moves: [] } : planInstall(paths, target, revision);
    if (paths.legacy) check(!plan.conflicts.length, plan.conflicts.join('\n'));
    if (uninstall) {
      console.log(`卸载 ${root} · ${state.links.length} 个托管入口 · 可恢复 ${state.backups.length} 个原目录`);
    } else {
      console.log(`版本 ${revision} → ${root}`);
      console.log(target.agents.detected.join('\n'));
      for (const item of plan.moves) console.log('备份迁移', item.path, '→', item.backup);
      for (const message of plan.conflicts) console.log('⚠', message);
      for (const item of plan.links) console.log(plan.reuse.has(item.path) ? '复用' : '创建', item.path);
      for (const item of paths.managed) {
        if (!plan.links.some(next => next.path === item.path)) console.log('移除旧入口', item.path);
      }
    }
    if (options.dryRun) return;
    if (!options.yes && !await ask(uninstall ? '确认卸载并恢复备份吗？' : '确认应用本机变更吗？')) {
      return console.log('已取消，原内容保留');
    }
    verifyExisting(current);
    if (paths.legacy) {
      check(!exists(legacyGuard), '旧版安装任务正在运行 ' + legacyGuard);
      verifyMigration(paths);
    }
    for (const item of plan.moves) {
      check(matchingDigest(item.path, join(release.directory, 'skills', basename(item.path))) === item.digest,
        '预览后原文件发生变化，已停止 ' + item.path);
    }
    if (!uninstall) {
      if (release.directory === staging) verifyCheckout(staging, revision);
      verifiedBackups(plan.backups);
      if (!paths.legacy) mkdir(join(paths.stateDir, 'runtime'));
    }
    const pending = applyRelease(paths, plan, staging, revision, uninstall, transaction);
    if (pending.length) return { pending };
    return uninstall ? '卸载完成' : `共享版已就绪 ${paths.launcher}\n请刷新客户端或打开新会话。`;
  });
  check(!message?.pending, '仍有备份未恢复，已保留管理命令。请核对路径后重试 uninstall');
  if (message) console.log(message);
}
