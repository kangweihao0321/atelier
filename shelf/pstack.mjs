import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { check, digest, encode, exists, files, fingerprint, json, mkdir, read, write } from './common.mjs';
import { scriptFiles } from './catalog.mjs';

export const bundlePath = 'upstream/pstack';
export const bundleLock = 'upstream/pstack.lock.json';

const required = [
  'README.md', 'LICENSE', 'plugin.json', '.cursor-plugin/plugin.json',
  'agents/poteto-agent.md', 'agents/comment-sicko.md',
  'docs/guide/README.md', 'docs/harness/claude-code.md',
  'automations/benny/README.md', 'assets/logo.png'
];

// Keep the skill tree at the common plugin root. Only non-skill files live here.
export function stageBundle({ root, staging, origin, paths, actions, risks }) {
  const target = join(root, bundlePath);
  const old = json(join(root, bundleLock));
  if (old || exists(target)) {
    check(old && exists(target) && fingerprint(target) === old.content,
      'pstack 配套目录有本地改动或缺失，请先核对');
  }
  if (!origin) {
    if (old) {
      paths.add(bundlePath);
      paths.add(bundleLock);
      actions.push('移除 pstack 整包配套');
    }
    return;
  }
  const source = dirname(origin.skillRoot);
  const dest = join(staging, bundlePath);
  const resources = files(source).filter(path => !path.startsWith('skills/'));
  for (const path of required) check(resources.includes(path), 'pstack 缺少配套文件 ' + path);
  if (old) {
    const previous = files(target).filter(path => path.endsWith('/SKILL.md'));
    const current = resources.filter(path => path.endsWith('/SKILL.md'));
    check(encode(previous) === encode(current), '整包附属技能清单变更，请单独核对 ' + current.join('、'));
  }
  for (const path of resources) {
    const file = join(dest, path);
    mkdir(dirname(file));
    fs.copyFileSync(join(source, path), file, fs.constants.COPYFILE_EXCL);
  }
  const content = fingerprint(dest);
  const scripts = scriptHashes(source, scriptFiles(source, resources));
  if (old?.content === content && encode(old.scripts) === encode(scripts)) return;
  const changed = Object.keys(scripts).filter(name => old?.scripts[name] !== scripts[name]);
  if (changed.length) {
    risks.push('⚠ pstack 配套目录发现新脚本或脚本变更，请人工核对用途、联网及写入行为\n' + changed.join('、'));
  }
  const { repository, revision } = origin;
  const version = json(join(dest, 'plugin.json')).version;
  write(join(staging, bundleLock), encode({ repository, revision, version, content, scripts }));
  actions.push(`更新 pstack 配套 v${version} · ${resources.length} 个文件 · ${revision.slice(0, 9)}`);
  paths.add(bundlePath);
  paths.add(bundleLock);
}

export function scriptHashes(folder, paths) {
  return Object.fromEntries(paths.map(path => [path, digest(fs.readFileSync(join(folder, path)))]));
}

export function adaptEntry(item, folder) {
  const file = join(folder, 'SKILL.md');
  const original = read(file);
  if (!item.support && !/cursor\/|\bTask\b|[Cc]ursor |subagent/.test(original)) return;
  const header = original.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  check(header, '无法识别技能头部 ' + item.id);
  const note = [
    '',
    '> Skill Shelf: On Codex, Claude Code or Antigravity, first read [the client adapter](../../adapters/pstack.md) relative to this real file (resolve directory links). In a shared installation that file is ~/.skill-shelf/adapters/pstack.md. Apply its tool, path and permission mappings to the upstream instructions below.',
    ''
  ].join('\n');
  const body = original.slice(header[0].length)
    .replaceAll('../../docs/', '../../upstream/pstack/docs/')
    .replaceAll('../../README.md', '../../upstream/pstack/README.md');
  write(file, header[0] + note + body);
}
