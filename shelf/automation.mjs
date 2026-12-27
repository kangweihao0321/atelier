import { execFileSync } from 'node:child_process';
import { exists, git, json, read } from './common.mjs';
import { pathToFileURL } from 'node:url';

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
    issue('Skill Shelf · 新增候选技能', body =>
      newCandidates(json(inventory), json('catalog.json'), json('shelf.lock.json'), body));
  }
  if (outcome !== 'success') {
    issue('Skill Shelf · 上游同步需要检查', body =>
      body.includes(summary) ? [] : ['同步已停止，请核对脚本、依赖及上游状态。', summary]);
    process.exitCode = 1;
    return;
  }
  const cwd = process.cwd();
  git(cwd, 'add', '-A', '--', 'skills', 'licenses', ':(glob)upstream/**', 'shelf.lock.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json');
  if (!git(cwd, 'diff', '--cached', '--name-only')) return;
  const tree = git(cwd, 'write-tree');
  const branch = 'automation/skill-updates';
  const existing = JSON.parse(gh('pr', 'list', '--state', 'all', '--head', branch, '--limit', '50',
    '--json', 'number,body,state,headRefOid,isCrossRepository,author'))
    .filter(pr => !pr.isCrossRepository && byActions(pr));
  const marker = `<!-- shelf-tree ${tree} -->`;
  if (existing.some(pr => pr.body.includes(marker))) return;
  const current = existing.find(pr => pr.state === 'OPEN');
  const remote = git(cwd, 'ls-remote', '--heads', 'origin', branch).split(/\s/)[0];
  if (remote && !existing.some(pr => pr.headRefOid === remote)) throw new Error('更新分支存在人工改动，请先审核。');
  git(cwd, '-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit', '-m', '同步已收录技能的上游变更');
  git(cwd, 'push', `--force-with-lease=refs/heads/${branch}:${remote}`, 'origin', 'HEAD:refs/heads/' + branch);
  const body = `请核对 Files changed，合并后可在本机运行 \x60skill-shelf update\x60。\n\n${summary}\n\n${marker}`;
  if (current) gh('pr', 'edit', String(current.number), '--body', body);
  else gh('pr', 'create', '--head', branch, '--base', 'main', '--title', '更新已收录的上游技能', '--body', body);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) publish();
