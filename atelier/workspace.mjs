import fs from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, digest, encode, exists, mkdir, remove } from './common.mjs';
import { bundleLock, bundlePath, rolePaths } from './pstack-rules.mjs';

export const manifests = ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json'];
export const lockFile = 'atelier.lock.json';

function outsideWorkspace(root, path) {
  const location = relative(root, path);
  return isAbsolute(location) || location.startsWith('..' + sep);
}

export function exportInventory(root, path, inventory) {
  const message = '清单只能导出到开发仓库以外的新文件 ' + path;
  check(outsideWorkspace(root, path) && !path.endsWith('/') && !path.endsWith(sep), message);
  let parent = dirname(path);
  let suffix = basename(path);
  while (!exists(parent)) {
    check(dirname(parent) !== parent && basename(parent) !== '..', message);
    suffix = join(basename(parent), suffix);
    parent = dirname(parent);
  }
  const output = join(fs.realpathSync.native(parent), suffix);
  check(outsideWorkspace(fs.realpathSync.native(root), output) && !exists(output), message);
  mkdir(dirname(output));
  fs.writeFileSync(output, encode(inventory), { flag: 'wx' });
}

function releaseLock(lock, token) {
  if (token) fs.unlinkSync(join(lock, token));
  try {
    fs.rmdirSync(lock);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  }
}

export async function withWriter(root, action) {
  const lock = join(root, '.atelier-sync-lock');
  const claim = fs.mkdtempSync(join(root, '.atelier-claim-'));
  const token = process.pid + '-' + randomUUID();
  try {
    fs.writeFileSync(join(claim, token), '');
    if (exists(lock)) {
      check(fs.lstatSync(lock).isDirectory(), '无法识别同步锁 ' + lock);
      const owners = fs.readdirSync(lock);
      if (owners.length) {
        const pid = Number(owners[0].split('-')[0]);
        check(owners.length === 1 && /^\d+-[a-f0-9-]+$/.test(owners[0]) &&
          Number.isSafeInteger(pid) && pid > 0, '无法识别同步锁 ' + lock);
        try {
          process.kill(pid, 0);
          throw new Error('其他进程正在同步，请稍后重试');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      releaseLock(lock, owners[0]);
    }
    fs.renameSync(claim, lock);
  } finally {
    if (exists(claim)) remove(claim);
  }
  try {
    const pending = fs.readdirSync(root).find(name => name.startsWith('.atelier-rollback-'));
    check(!pending, '上次同步尚未恢复，请核对备份 ' + pending);
    return await action();
  } finally {
    releaseLock(lock, token);
  }
}

// Include empty directories and permission changes in the preview boundary.
function stamp(path) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isFile()) return stat.mode + ':' + digest(fs.readFileSync(path));
  check(stat.isDirectory(), '无法核对链接或特殊文件 ' + path);
  const children = fs.readdirSync(path).sort().map(name => [name, stamp(join(path, name))]);
  return stat.mode + ':' + digest(encode(children));
}

export function snapshot(root) {
  const paths = ['atelier.yaml', 'catalog.json', lockFile, ...manifests, bundlePath, bundleLock, ...rolePaths];
  for (const dir of ['agents', 'adapters', 'adapters/inactive-roles']) {
    const folder = join(root, dir);
    if (exists(folder)) check(fs.lstatSync(folder).isDirectory(), '角色路径需要真实目录 ' + dir);
  }
  for (const dir of ['skills', 'licenses']) {
    const folder = join(root, dir);
    if (!exists(folder)) continue;
    check(fs.lstatSync(folder).isDirectory(), '需要真实目录 ' + dir);
    for (const name of fs.readdirSync(folder).sort()) paths.push(dir + '/' + name);
  }
  return new Map(paths.map(path => [path, stamp(join(root, path))]));
}

function verify(path, expected) {
  check(stamp(path) === (expected ?? null), '预览后内容变化，已停止同步 ' + path);
}

function move(from, to) {
  check(!exists(to), '目标已被占用 ' + to);
  mkdir(dirname(to));
  fs.renameSync(from, to);
}

export function applyPreview(root, staging, paths, before, prepared) {
  check(encode([...snapshot(root)]) === encode([...before]), '预览后本地内容变化，请重新检查');
  check(encode([...snapshot(staging)]) === encode([...prepared]), '预览后待写入内容变化，请重新检查');
  const backup = fs.mkdtempSync(join(root, '.atelier-rollback-'));
  const undo = [];
  try {
    for (const path of paths) {
      const dest = join(root, path);
      const saved = join(backup, path);
      const next = join(staging, path);
      if (exists(dest)) {
        move(dest, saved);
        undo.push(() => move(saved, dest));
      }
      verify(saved, before.get(path));
      if (exists(next)) {
        move(next, dest);
        undo.push(() => {
          const incoming = join(backup, 'incoming', path);
          move(dest, incoming);
          verify(incoming, prepared.get(path));
        });
      }
      verify(dest, prepared.get(path));
    }
    for (const path of paths) {
      verify(join(backup, path), before.get(path));
      verify(join(root, path), prepared.get(path));
    }
  } catch (error) {
    const failures = [];
    for (const restore of undo.reverse()) {
      try { restore(); } catch (failure) { failures.push(failure.message); }
    }
    if (failures.length) {
      throw new Error([error.message, '保留恢复材料 ' + backup, ...failures].join('\n'));
    }
    remove(backup);
    throw error;
  }
  remove(backup);
}
