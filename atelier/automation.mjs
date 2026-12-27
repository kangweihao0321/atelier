import { execFileSync } from 'node:child_process';
import { digest, exists, git, json, read } from './common.mjs';
import { pathToFileURL } from 'node:url';
import { rolePaths } from './pstack-rules.mjs';

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', timeout: 90000 }).trim();
}

export function newCandidates(inventory, initial, records, body) {
  const known = new Set([...initial, ...Object.keys(records)]);
  return inventory.filter(item => !known.has(item.id) && !body.includes('\x60' + item.id + '\x60'))
    .map(item => {
      const summary = item.description.replace(/[<>\x60@\r\n]/g, ' ').slice(0, 220);
      return `- [${'\x60' + item.id + '\x60'}](${item.url})${item.scripts ? ' ⚠ 含脚本' : ''} · ${summary}`;
    });
}

function byActions(item) {
  return ['app/github-actions', 'github-actions[bot]'].includes(item.author?.login);
}

function issue(title, additions) {
  const results = JSON.parse(gh('issue', 'list', '--state', 'all', '--search', title + ' in:title',
    '--json', 'number,title,body,author,state'));
  const match = results.find(item => item.title === title && byActions(item));
  const extra = additions(match?.body ?? '');
  if (!extra.length) return;
  if (match) {
    if (match.state === 'CLOSED') gh('issue', 'reopen', String(match.number));
    gh('issue', 'edit', String(match.number), '--body', match.body + '\n\n' + extra.join('\n'));
  } else {
    gh('issue', 'create', '--title', title, '--body', extra.join('\n'));
  }
}

function publish() {
  const [inventory, report, outcome] = process.argv.slice(2);
  const summary = read(report).replaceAll('@', '＠').slice(0, 12000);
  if (exists(inventory)) {
    issue('Atelier · 新增候选技能', body =>
      newCandidates(json(inventory), json('catalog.json'), json('atelier.lock.json'), body));
  }
  if (outcome !== 'success') {
    issue('Atelier · 上游同步需要检查', body =>
      body.includes(summary) ? [] : ['同步已停止，请核对脚本、依赖及上游状态。', summary]);
    process.exitCode = 1;
    return;
  }
  review(process.cwd(), summary);
}

const branch = 'automation/skill-updates';
const ref = 'refs/heads/' + branch;
const bot = 'github-actions[bot]';
const email = '41898282+github-actions[bot]@users.noreply.github.com';
const subject = '同步已收录技能的上游变更';

function changeKey(cwd, base, tree) {
  // Match only the changed paths, modes and blob IDs, even if unrelated files on main moved.
  const changes = git(cwd, 'diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, tree, '--');
  return changes && digest(changes);
}

function message(key) {
  return subject + '\n\nAtelier-Update: ' + key;
}

function inspectBranch(cwd, remote, reviews, proposed) {
  git(cwd, 'fetch', '--no-tags', '--quiet', '--depth=2', 'origin', ref);
  const format = '%H%x00%P%x00%T%x00%an%x00%ae%x00%cn%x00%ce%x00%B';
  const [sha, parent, tree, author, address, committer, contact, body] =
    git(cwd, 'show', '-s', '--format=' + format, 'FETCH_HEAD').split('\0');
  if (sha !== remote || !parent || parent.includes(' ') ||
    author !== bot || committer !== bot || address !== email || contact !== email) {
    throw new Error('更新分支已变化或存在人工改动，请先审核。');
  }
  const key = changeKey(cwd, parent, tree);
  const legacy = body === subject && (key === proposed || reviews.some(pr =>
    pr.headRefOid === remote && pr.body.includes(`<!-- atelier-tree ${tree} -->`)));
  if (!key || (!legacy && body !== message(key))) throw new Error('无法核实更新分支内容，保留远端提交。');
  return key;
}

function markedBody(text) {
  return text + '\n<!-- atelier-body ' + digest(text) + ' -->';
}

function managedText(pr) {
  const body = pr.body.replaceAll('\r\n', '\n').trimEnd();
  const text = body.slice(0, body.lastIndexOf('\n'));
  if (markedBody(text) === body) return text;
  throw new Error('PR 描述有人工修改或缺少可核实的正文摘要。请先人工审核，已保留分支和说明。');
}

function review(cwd, summary) {
  const roles = git(cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...rolePaths);
  git(cwd, 'add', '-A', '--', 'skills', 'licenses', ':(glob)upstream/**', 'atelier.lock.json',
    '.claude-plugin/plugin.json', '.codex-plugin/plugin.json', ...roles.split('\0').filter(Boolean));
  const tree = git(cwd, 'write-tree');
  const key = changeKey(cwd, 'HEAD', tree);
  const prs = JSON.parse(gh('pr', 'list', '--state', 'all', '--head', branch, '--limit', '50',
    '--json', 'number,body,state,baseRefName,headRefOid,isCrossRepository,author'))
    .filter(pr => !pr.isCrossRepository);
  const reviews = prs.filter(pr => byActions(pr) && pr.baseRefName === 'main');
  const current = reviews.find(pr => pr.state === 'OPEN');
  if (!key && !current) return;
  if (prs.some(pr => pr.state === 'OPEN' && pr !== current)) {
    throw new Error('更新分支正在用于其他 PR，请先审核。');
  }

  const remote = git(cwd, 'ls-remote', '--heads', 'origin', ref).split(/\s/)[0];
  if (current && (!remote || current.headRefOid !== remote)) throw new Error('PR 与远端分支不一致，请稍后重试。');
  const published = remote && inspectBranch(cwd, remote, reviews, key);
  const marker = `<!-- atelier-change ${key} -->`;
  const matches = pr => pr.body.includes(marker) || pr.body.includes(`<!-- atelier-tree ${tree} -->`);
  if (key && (current ? published === key && matches(current) : reviews.some(matches))) return;
  const previous = current && managedText(current);
  if (!key) {
    // A withdrawal should not count as a maintainer declining this change.
    const withdrawn = previous.replace(/<!-- atelier-(tree|change) [a-f0-9]+ -->$/, '<!-- atelier-withdrawn -->');
    if (withdrawn !== previous) gh('pr', 'edit', String(current.number), '--body', markedBody(withdrawn));
    gh('pr', 'close', String(current.number), '--comment', '上游与主分支已无差异，关闭本次自动审核。');
    return;
  }
  if (published !== key) {
    git(cwd, '-c', 'user.name=' + bot, '-c', 'user.email=' + email, 'commit', '-m', message(key));
    git(cwd, 'push', `--force-with-lease=${ref}:${remote}`, 'origin', 'HEAD:' + ref);
  }
  const body = markedBody(`请核对 Files changed，合并后可在本机运行 \`atelier update\`。\n\n${summary}\n\n${marker}`);
  if (current) gh('pr', 'edit', String(current.number), '--body', body);
  else gh('pr', 'create', '--head', branch, '--base', 'main', '--title', '更新已收录的上游技能', '--body', body);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) publish();
