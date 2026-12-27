import { dirname, join } from 'node:path';
import { check, copyFiles, encode, exists, files, fingerprint, json, read, write } from './common.mjs';
import { scriptApproval, scriptFiles, scriptHashes } from './scripts.mjs';
import { adapterPath, adapters, bundleFiles, bundleLock, bundlePath, pluginRoles } from './pstack-rules.mjs';

export function stageRoles(root, staging, selected, paths, actions) {
  for (const { name, owner, active, inactive } of pluginRoles) {
    const enabled = selected.has(owner);
    const from = enabled ? inactive : active;
    const to = enabled ? active : inactive;
    if (!exists(join(root, from))) {
      if (enabled && exists(join(root, adapterPath))) {
        check(exists(join(root, active)), '缺少角色文件，请从 Git 恢复 ' + inactive + ' 或 ' + active);
      }
      continue;
    }
    check(!exists(join(root, to)), '角色文件已占用 ' + to);
    const text = read(join(root, from));
    check(text.split(/\r?\n/).includes('name: ' + name) && text.includes('upstream/pstack/' + active),
      '角色文件来源不明，保留现场 ' + from);
    write(join(staging, to), text);
    paths.add(from);
    paths.add(to);
    actions.push(`${enabled ? '启用' : '停用'}共享版和原生插件角色 ${name} · ${owner}`);
  }
}

export function verifiedBundle(root, include) {
  const record = json(join(root, bundleLock));
  const target = join(root, bundlePath);
  if (!record && !exists(target)) return null;
  check(record && exists(target) && fingerprint(target, include) === record.content,
    'pstack 配套文件校验失败，目录有本地改动或缺失，请先核对');
  return record;
}

export function stageBundle({ root, staging, origins, bundled, refresh }) {
  const old = verifiedBundle(root);
  if (!bundled) return old && { action: '移除 pstack 整包配套' };
  if (!refresh && old) return;
  const origin = origins.find(item => item.bundled);
  check(origin, '缺少 pstack 配套，请先使用 sync 核对配套资源');

  const source = dirname(origin.skillRoot);
  const dest = join(staging, bundlePath);
  const resources = files(source).filter(path => !path.startsWith('skills/'));
  for (const path of bundleFiles) check(resources.includes(path), 'pstack 缺少配套文件 ' + path);
  if (old) {
    const previous = files(join(root, bundlePath)).filter(path => path.endsWith('/SKILL.md'));
    const current = resources.filter(path => path.endsWith('/SKILL.md'));
    check(encode(previous) === encode(current), '整包附属技能清单变更，请单独核对 ' + current.join('、'));
  }
  copyFiles(source, dest, resources);
  const content = fingerprint(dest);
  const scripts = scriptHashes(dest, scriptFiles(source, resources));
  if (old?.content === content && encode(old.scripts) === encode(scripts)) return;
  const { repository, revision } = origin;
  const version = json(join(dest, 'plugin.json')).version;
  const record = { repository, revision, version, content, scripts };
  write(join(staging, bundleLock), encode(record));
  return {
    action: `更新 pstack 配套 v${version} · ${resources.length} 个文件 · ${revision.slice(0, 9)}`,
    approval: scriptApproval('pstack:resources', record, old,
      '⚠ pstack 配套目录发现新脚本或脚本变更，请人工核对用途、联网及写入行为')
  };
}

export function adaptEntry(item, folder) {
  if (!item.bundled || item.record || !Object.hasOwn(adapters, item.name)) return;
  const file = join(folder, 'SKILL.md');
  const original = read(file);
  const header = original.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  check(header, '无法识别技能头部 ' + item.id);
  const note = [
    '',
    `> Skill Shelf: On Codex, Claude Code or Antigravity, first read [the client adapter](../../${adapterPath}) relative to this real file (resolve directory links). In a shared installation that file is ~/.skill-shelf/${adapterPath}. Apply its tool, path and permission mappings to the upstream instructions below.`,
    ''
  ].join('\n');
  const body = original.slice(header[0].length)
    .replaceAll('../../docs/', `../../${bundlePath}/docs/`)
    .replaceAll('../../README.md', `../../${bundlePath}/README.md`);
  write(file, header[0] + note + body);
}
