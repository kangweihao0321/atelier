import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, exists, mkdir, read, remove } from './common.mjs';

function active(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

function claim(guard, token) {
  if (exists(guard)) {
    check(fs.lstatSync(guard).isDirectory(), '无法确认安装锁，请检查 ' + guard);
    const owners = fs.readdirSync(guard).filter(file => /^\d+\.[a-f0-9-]+\.lock$/.test(file));
    check(owners.length === 1, '安装锁缺少进程信息，请确认没有旧版安装任务后检查 ' + guard);
    const pid = Number(owners[0].split('.')[0]);
    check(!active(pid), `安装任务正在运行，进程 ${pid}`);
    // Only one contender can move the exact stale owner's unique token.
    fs.renameSync(join(guard, owners[0]), join(guard, token));
    return;
  }
  const pending = guard + '-' + randomUUID();
  fs.mkdirSync(pending, { mode: 0o700 });
  try {
    fs.writeFileSync(join(pending, token), '');
    fs.renameSync(pending, guard);
  } finally {
    if (exists(pending)) remove(pending);
  }
}

function identity(path) {
  const stat = fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && `${stat.dev}/${stat.ino}`;
}

// A complete newline records intent before a rename. A truncated tail precedes
// an operation that cannot have started yet.
function settle(home, journal, verifyCheckout, dryRun = false) {
  if (!exists(journal)) return;
  const lines = read(journal).split('\n').slice(0, -1).map(line => JSON.parse(line));
  const started = lines.shift();
  if (started) {
    check(/^\.atelier-download-[a-f0-9-]+$/.test(started.download), '无效的暂存目录 ' + journal);
    check(!dryRun || lines.length === 0, '上次安装在切换期间中断，请使用新版命令正常运行以恢复 ' + journal);
    const committed = lines.at(-1)?.committed;
    if (committed) lines.pop();
    else {
      for (const { from, to, id, created } of [...lines].reverse()) {
        if (identity(from) === id) continue;
        if (created && !exists(from) && identity(to) !== id) continue;
        check(!exists(from) && identity(to) === id, '恢复时路径已被修改，请核对 ' + from + ' 和 ' + to);
        fs.renameSync(to, from);
      }
    }
    for (const move of lines) {
      const path = committed ? move.discard && move.to : move.created && move.from;
      if (!path || !exists(path)) continue;
      check(identity(path) === move.id, '临时路径已被修改，保留 ' + path);
      if (move.checkout) {
        try {
          verifyCheckout(path, move.checkout);
        } catch (error) {
          console.warn('待清理版本可能有本地改动，保留', path, error.message);
          continue;
        }
        remove(path);
      } else fs.unlinkSync(path);
    }
    const download = join(home, started.download);
    if (!lines.some(move => move.from === download)) remove(download);
  }
  fs.unlinkSync(journal);
}

export async function withInstallation(home, dryRun, verifyCheckout, work) {
  mkdir(home);
  const guard = join(home, '.atelier.installing');
  const token = process.pid + '.' + randomUUID() + '.lock';
  const journal = join(guard, 'journal.jsonl');
  claim(guard, token);
  const download = '.atelier-download-' + randomUUID();
  function record(entry) {
    fs.appendFileSync(journal, JSON.stringify(entry) + '\n', { flush: true });
  }
  function move(from, to, flags) {
    check(!exists(to), '目标已存在 ' + to);
    const id = identity(from);
    check(id, '原路径不存在 ' + from);
    mkdir(dirname(to));
    record({ from, to, id, ...flags });
    fs.renameSync(from, to);
  }
  function create(path, action) {
    check(!exists(path), '目标已存在 ' + path);
    mkdir(dirname(path));
    const pending = path + '.atelier-new-' + randomUUID();
    action(pending);
    move(pending, path, { created: true });
  }
  try {
    if (exists(journal)) {
      settle(home, journal, verifyCheckout, dryRun);
      console.log('已恢复中断的安装任务');
    }
    record({ download, startedAt: new Date().toISOString() });
    try {
      const message = await work(join(home, download), { move, create });
      record({ committed: true });
      return message;
    } finally {
      settle(home, journal, verifyCheckout);
    }
  } finally {
    if (!exists(journal)) {
      const completed = guard + '-' + token;
      fs.renameSync(guard, completed);
      remove(completed);
    }
  }
}
