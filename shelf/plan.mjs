import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { check, digest, encode, exists, fingerprint, json, mkdir, read, validName, write } from './common.mjs';
import { recordSelection } from './catalog.mjs';
import { adaptEntry, bundleLock, scriptHashes, stageBundle } from './pstack.mjs';
import { lockFile, manifests } from './workspace.mjs';
import { checkDependencies, rewriteReferences } from './references.mjs';

function planNames(items, personal) {
  const names = new Map();
  const reserved = new Set(personal.map(name => name.toLowerCase()));
  const used = new Set(reserved);
  const counts = new Map();
  for (const { name } of items) counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const item of items) {
    check(!reserved.has(item.name),
      `个人技能与上游重名 ${item.name}，请先为个人技能改名`);
    const name = counts.get(item.name) > 1 ? item.source + '-' + item.name : item.name;
    check(!used.has(name), `名称冲突 ${name}，请先处理重名`);
    used.add(name);
    names.set(item.id, validName(name));
  }
  return names;
}

function copySkill(item, target, names, notes, previousNames) {
  // Publish only the regular files inspected by the catalog.
  for (const relative of item.paths) {
    const destination = join(target, relative);
    mkdir(dirname(destination));
    fs.copyFileSync(join(item.folder, relative), destination, fs.constants.COPYFILE_EXCL);
  }
  if (item.bundled && !item.record) adaptEntry(item, target);
  rewriteReferences(item, target, names, notes, item.record ? previousNames : undefined);
}

function approval(id, record, message) {
  const token = digest(encode({ id, record }));
  return { token, message: message + '\n来源提交 ' + record.revision + '\n--approve-scripts ' + token };
}

export function preparePlan({ root, settings, selected, catalog, origins, previous, refresh }, staging) {
  const previousNames = new Map(Object.entries(previous).map(([id, old]) => [id, old.name]));
  const oldNames = new Set();
  for (const [id, record] of Object.entries(previous)) {
    const dir = join(root, 'skills', validName(record.name));
    check(exists(dir) && fingerprint(dir) === record.content, `${id} 有本地改动或缺失，保留现场，请先检查 git diff`);
    oldNames.add(record.name);
  }
  const skills = join(root, 'skills');
  const personal = (exists(skills) ? fs.readdirSync(skills) : []).filter(name => !oldNames.has(name));
  const items = [...selected].sort().map(id => {
    check(catalog.has(id), `上游未找到 ${id}，可能已移动、改名或删除。请核对清单。`);
    return catalog.get(id);
  });
  const names = planNames(items, personal);
  const next = {};
  const actions = [];
  const notes = new Set();
  const risks = [];
  const paths = new Set();
  const origin = settings.bundled ? origins.find(item => item.source === 'pstack') : null;
  if (refresh || !exists(join(root, bundleLock))) {
    const warnings = [];
    stageBundle({ root, staging, origin, paths, actions, risks: warnings });
    for (const message of warnings) {
      risks.push(approval('pstack:resources', json(join(staging, bundleLock)), message));
    }
  } else {
    check(settings.bundled, '整包模式已变化，请先使用 sync 核对配套资源');
    check(fingerprint(join(root, 'upstream/pstack')) === json(join(root, bundleLock)).content,
      'pstack 配套目录有本地改动或缺失，请先核对');
  }
  for (const [id, old] of Object.entries(previous)) {
    if (catalog.get(id)?.missingUpstream) {
      notes.add(`上游缺失 ${id}，${selected.has(id) ? '保留本地已审核版本' : '按选择移除本地版本'}`);
    }
    if (!selected.has(id)) {
      actions.push(`− 移除 ${id}（${old.name}）`);
      paths.add('skills/' + old.name);
    }
  }
  for (const item of items) {
    const { id, revision, repository, path } = item;
    const old = previous[id];
    const name = names.get(id);
    const target = join(staging, 'skills', name);
    copySkill(item, target, names, notes, previousNames);
    const content = fingerprint(target);
    const upstream = item.record?.upstream ?? fingerprint(item.folder);
    const scripts = item.record?.scripts ?? scriptHashes(item.folder, item.scripts);
    const changed = !old || old.content !== content || old.upstream !== upstream ||
      old.path !== path || old.repository !== repository || old.name !== name || encode(scripts) !== encode(old.scripts);
    if (!changed) {
      next[id] = old;
      continue;
    }
    next[id] = { name, repository, path, revision, upstream, content, scripts };
    if (old) paths.add('skills/' + old.name);
    paths.add('skills/' + name);
    const change = !old ? '+ 新增' : old.name === name ? '↑ 更新' : '↔ 改名 ' + old.name + ' →';
    actions.push(`${change} ${name} · ${id} ${old ? old.revision.slice(0, 9) + ' → ' : ''}${revision.slice(0, 9)}`);
    if (old && old.path !== path) notes.add(`上游路径变化 ${old.path} → ${path}`);
    const changedScripts = Object.keys(scripts).filter(path => scripts[path] !== old?.scripts[path]);
    if (changedScripts.length) {
      const files = changedScripts.map(path => path + '  ' + scripts[path]);
      risks.push(approval(id, next[id], `⚠ ${id} · ${item.risk}\n${files.join('\n')}`));
    }
  }
  for (const origin of origins) {
    const file = 'licenses/' + origin.source + '.txt';
    const needed = items.some(item => item.source === origin.source && (refresh || !item.record));
    if (!needed && !(refresh && settings.bundled && origin.source === 'pstack')) continue;
    const license = read(origin.license);
    const existing = exists(join(root, file)) ? read(join(root, file)) : null;
    if (existing !== license) {
      check(refresh || existing === null, '上游许可已变化，请先运行 sync 审核 ' + origin.source);
      write(join(staging, file), license);
      actions.push('更新许可 ' + origin.source);
      paths.add(file);
    }
  }
  if (actions.length) {
    paths.add(lockFile);
    write(join(staging, lockFile), encode(next));
    if (Object.keys(previous).length) {
      for (const file of manifests) {
        const manifest = json(join(root, file));
        manifest.version = manifest.version.replace(/\d+$/, number => String(Number(number) + 1));
        write(join(staging, file), encode(manifest));
        paths.add(file);
      }
    }
  }
  const { yaml, catalog: baseline } = recordSelection(settings, selected);
  if (yaml) {
    paths.add('shelf.yaml');
    write(join(staging, 'shelf.yaml'), yaml);
  }
  if (baseline) {
    paths.add('catalog.json');
    write(join(staging, 'catalog.json'), encode(baseline));
  }
  checkDependencies(items, selected, notes, previous);
  return { paths, actions, notes, risks };
}
