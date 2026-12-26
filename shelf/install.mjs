import fs from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ask, check, clone, encode, exists, fingerprint, git, json, mkdir, official, read, remove, validName, write } from './common.mjs';
import { discoverAgents } from './agents.mjs';

const windows = process.platform === 'win32';

function layout(options) {
  const home = options.home ? resolve(options.home) : homedir();
  const root = join(home, '.skill-shelf');
  const stateDir = join(home, '.local/state/skill-shelf');
  const stateFile = join(stateDir, 'install.json');
  const launcher = join(home, '.local/bin', windows ? 'skill-shelf.cmd' : 'skill-shelf');
  const entry = join(root, 'bin/skill-shelf.mjs');
  const state = json(stateFile, { links: [], backups: [] });
  const agents = discoverAgents(home, !!options.home);
  return { home, root, stateDir, stateFile, launcher, entry, state, agents };
}

function linkTarget(path) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isSymbolicLink()) return null;
  return resolve(dirname(path), fs.readlinkSync(path));
}

function linked(path, target) {
  return linkTarget(path) === resolve(target);
}

export function directoryLink(target, path, platform = process.platform, symlink = fs.symlinkSync) {
  try {
    symlink(target, path, 'dir');
  } catch (error) {
    if (platform !== 'win32' || !['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) throw error;
    symlink(target, path, 'junction');
  }
}

function skillNames(root) {
  const skills = join(root, 'skills');
  const names = exists(skills) ? fs.readdirSync(skills).filter(name => !name.startsWith('.')) : [];
  for (const name of names) {
    validName(name);
    const folder = join(skills, name);
    const file = join(folder, 'SKILL.md');
    check(!linkTarget(folder) && exists(file) && !linkTarget(file), '无效技能目录 ' + name);
    const declared = read(file).match(/^name:\s*["']?([a-z0-9_-]+)["']?[ \t]*\r?$/m)?.[1];
    check(name === declared, `技能名称与目录不一致 ${name}`);
  }
  for (const item of Object.values(json(join(root, 'shelf.lock.json'), {}))) {
    check(names.includes(item.name) && fingerprint(join(skills, item.name)) === item.content,
      '技能内容与记录不一致 ' + item.name);
  }
  return names;
}

function shellLauncher(entry) {
  return `@echo off\r\nnode "${entry.replaceAll('%', '%%')}" %*\r\n`;
}

function launcherOwned({ launcher, entry }) {
  if (!windows) return linked(launcher, entry);
  return exists(launcher) && fs.lstatSync(launcher).isFile() && read(launcher) === shellLauncher(entry);
}

function sameFolder(existing, incoming) {
  try {
    return fs.lstatSync(existing).isDirectory() && fingerprint(existing) === fingerprint(incoming);
  } catch {
    return false;
  }
}

function planInstall(layout, release) {
  const { root, stateDir, state, agents } = layout;
  check(!agents.plugins.length, `已启用原生插件（${agents.plugins.join('、')}），请勿重复接入共享版。`);
  check(!exists(layout.launcher) || launcherOwned(layout), '命令入口已被占用 ' + layout.launcher);
  const backups = [...state.backups];
  const moves = [];
  const links = [];
  const conflicts = [];
  const active = new Map(state.links.map(link => [link.path, link.target]));
  for (const name of skillNames(release)) {
    const incoming = join(release, 'skills', name);
    const target = join(root, 'skills', name);
    const migrate = [];
    const blocked = [];
    for (const directory of new Set([...agents.roots, ...agents.legacy])) {
      const path = join(directory, name);
      if (!exists(path) || (active.get(path) === target && linked(path, target))) continue;
      if (sameFolder(path, incoming)) migrate.push({ path, backup: join(stateDir, 'backups', randomUUID(), name) });
      else blocked.push(path);
    }
    if (blocked.length) {
      conflicts.push(`${name} 已跳过，存在不同内容或其他链接 ${blocked.join('、')}`);
      continue;
    }
    moves.push(...migrate);
    for (const directory of agents.roots) links.push({ path: join(directory, name), target });
  }
  return { moves, links, conflicts, backups: [...backups, ...moves] };
}

function status(layout) {
  const { agents, state, root } = layout;
  console.log(agents.detected.join('\n') || '没有检测到专用客户端，使用通用入口');
  if (agents.plugins.length) console.log('发现原生插件 ' + agents.plugins.join('、'));
  if (!state.revision) return console.log('尚未安装共享版');
  console.log(`正式版 ${state.revision}  ${root}`);
  const broken = state.links.filter(({ path, target }) => {
    const ok = linked(path, target) && exists(join(path, 'SKILL.md'));
    console.log(ok ? '正常' : '异常', path, '→', target);
    return !ok;
  });
  for (const item of state.backups) console.log('备份', item.path, '→', item.backup);
  for (const conflict of state.conflicts ?? []) console.log('⚠', conflict);
  check(!broken.length && launcherOwned(layout), '部分入口已失效，请执行 update 修复。');
  check(!git(root, 'status', '--porcelain'), '正式版存在本地改动');
  return skillNames(root);
}

function transaction(work) {
  const undo = [];
  function move(from, to) {
    check(!exists(to), '目标已存在 ' + to);
    mkdir(dirname(to));
    fs.renameSync(from, to);
    undo.push(() => fs.renameSync(to, from));
  }
  function create(path, action) {
    mkdir(dirname(path));
    action();
    undo.push(() => fs.unlinkSync(path));
  }
  try {
    work({ move, create });
  } catch (error) {
    const failures = [];
    for (const step of undo.reverse()) {
      try { step(); } catch (problem) { failures.push(problem.message); }
    }
    if (failures.length) throw new Error(error.message + '\n回退时遇到问题 ' + failures.join('\n'));
    throw error;
  }
}

function verifyExisting(layout) {
  const { root, state } = layout;
  check(!linkTarget(root), '安装根目录已被其他链接占用 ' + root);
  if (!exists(root)) {
    check(!state.revision, '正式版丢失，请检查备份和安装记录');
    return;
  }
  check(state.revision && exists(join(root, '.git')), '保留未受管理的目录 ' + root);
  check(git(root, 'rev-parse', 'HEAD') === state.revision &&
    !git(root, 'status', '--porcelain', '--ignored', '--untracked-files=all'),
    '正式版有本地改动，已停止，原内容保留。');
}

function applyRelease(layout, plan, staging, revision, uninstall) {
  const { root, state, stateFile, entry, launcher } = layout;
  const retired = root + '.previous-' + randomUUID();
  const discarded = [];
  const pending = [];
  transaction(({ move, create }) => {
    function retire(path) {
      const saved = path + '.shelf-old-' + randomUUID();
      move(path, saved);
      discarded.push(saved);
    }
    for (const { path, target } of state.links) {
      if (!plan.links.some(item => item.path === path) && linked(path, target)) retire(path);
    }
    for (const item of plan.moves) move(item.path, item.backup);
    if (exists(root)) move(root, retired);
    if (!uninstall) {
      move(staging, root);
      for (const { path, target } of plan.links) {
        if (!linked(path, target)) create(path, () => directoryLink(target, path));
        check(exists(join(path, 'SKILL.md')), '无法通过链接读取 ' + path);
      }
      if (!launcherOwned(layout)) {
        create(launcher, () => {
          if (windows) fs.writeFileSync(launcher, shellLauncher(entry), { flag: 'wx' });
          else fs.symlinkSync(entry, launcher);
        });
      }
    } else {
      if (launcherOwned(layout)) retire(launcher);
      for (const item of state.backups) {
        if (exists(item.path) || !exists(item.backup)) {
          console.log('未恢复，请核对原位置和备份', item.path, item.backup);
          pending.push(item);
        } else move(item.backup, item.path);
      }
    }
    if (exists(stateFile)) retire(stateFile);
    const record = uninstall ? { links: [], backups: pending } :
      { revision, links: plan.links, backups: plan.backups, conflicts: plan.conflicts };
    if (!uninstall || pending.length) create(stateFile, () => write(stateFile, encode(record)));
  });
  for (const path of discarded) fs.unlinkSync(path);
  if (exists(retired)) remove(retired);
}

export async function install(command, options) {
  const paths = layout(options);
  if (command === 'status') return status(paths);
  const { root, home, state, agents } = paths;
  const uninstall = command === 'uninstall';
  if (uninstall && !state.revision && !state.backups.length) return console.log('尚未安装共享版');
  if (command === 'update') check(state.revision, '请先安装共享版');
  mkdir(home);
  const staging = join(home, '.shelf-download-' + randomUUID());
  const guard = join(home, '.skill-shelf.installing');
  fs.mkdirSync(guard);
  try {
    verifyExisting(paths);
    const revision = uninstall ? null : clone(options.from || official, staging);
    if (!uninstall) {
      check(exists(join(staging, 'bin/skill-shelf.mjs')), '缺少管理命令');
      git(staging, 'remote', 'set-url', 'origin', official);
    }
    const plan = uninstall ? { links: [], moves: [] } : planInstall(paths, staging);
    if (uninstall) {
      console.log(`卸载 ${root} · ${state.links.length} 个托管入口 · 可恢复 ${state.backups.length} 个原目录`);
    } else {
      console.log(`版本 ${revision} → ${root}`);
      console.log(agents.detected.join('\n'));
      for (const item of plan.moves) console.log('备份迁移', item.path, '→', item.backup);
      for (const message of plan.conflicts) console.log('⚠', message);
      for (const item of plan.links) console.log(linked(item.path, item.target) ? '复用' : '创建', item.path);
      for (const item of state.links) {
        if (!plan.links.some(next => next.path === item.path)) console.log('移除旧入口', item.path);
      }
    }
    if (options.dryRun) return;
    if (!options.yes && !await ask(uninstall ? '确认卸载并恢复备份吗？' : '确认应用本机变更吗？')) {
      return console.log('已取消，原内容保留');
    }
    verifyExisting(paths);
    for (const item of plan.moves) {
      check(sameFolder(item.path, join(staging, 'skills', basename(item.path))), '预览后原文件发生变化，已停止');
    }
    applyRelease(paths, plan, staging, revision, uninstall);
    console.log(uninstall ? '卸载完成' : `共享版已就绪 ${paths.launcher}\n请刷新客户端或打开新会话。`);
  } finally {
    if (exists(staging)) remove(staging);
    fs.rmdirSync(guard);
  }
}

