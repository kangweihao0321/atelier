import fs from 'node:fs';
import { join } from 'node:path';
import { check, copyFiles, encode, exists, fingerprint, json, read, validName, write } from './common.mjs';
import { recordSelection } from './catalog.mjs';
import { adaptEntry, stageBundle, stageRoles } from './pstack.mjs';
import { bundleLock, bundlePath, needsBundle } from './pstack-rules.mjs';
import { scriptApproval, scriptHashes } from './scripts.mjs';
import { lockFile, manifests } from './workspace.mjs';
import { checkDependencies, referenceEdits } from './references.mjs';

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
  checkDependencies(items, selected, notes, previous);
  stageRoles(root, staging, selected, paths, actions);
  const bundled = needsBundle(settings.sources, selected);
  const bundle = stageBundle({ root, staging, origins, bundled, refresh });
  if (bundle) {
    actions.push(bundle.action);
    paths.add(bundlePath);
    paths.add(bundleLock);
    if (bundle.approval) risks.push(bundle.approval);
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
    const omitted = item.optional.filter(dep => !selected.has(dep) &&
      (item.bundled || previous[dep] || old?.omitted?.includes(dep))).sort();
    const selectionChanged = encode(omitted) !== encode(old?.omitted ?? []);
    let scripts = item.record?.scripts;
    if (!item.record) {
      copyFiles(item.folder, target, item.paths);
      scripts = scriptHashes(target, item.scripts);
      adaptEntry(item, target);
    }
    const edits = referenceEdits(item, item.record ? item.folder : target, names, notes,
      item.record ? previousNames : undefined, omitted);
    if (item.record) {
      if (!edits.size && !selectionChanged && old.name === name) {
        next[id] = old;
        continue;
      }
      copyFiles(item.folder, target, item.paths);
    }
    for (const [file, text] of edits) write(join(target, file), text);
    const content = fingerprint(target);
    const upstream = item.record?.upstream ?? fingerprint(item.folder);
    const changed = !old || old.content !== content || old.upstream !== upstream ||
      old.path !== path || old.repository !== repository || old.name !== name ||
      selectionChanged || encode(scripts) !== encode(old.scripts);
    if (!changed) {
      next[id] = old;
      continue;
    }
    next[id] = { name, repository, path, revision, upstream, content, scripts };
    if (omitted.length) next[id].omitted = omitted;
    if (old) paths.add('skills/' + old.name);
    paths.add('skills/' + name);
    const change = !old ? '+ 新增' : old.name === name ? '↑ 更新' : '↔ 改名 ' + old.name + ' →';
    actions.push(`${change} ${name} · ${id} ${old ? old.revision.slice(0, 9) + ' → ' : ''}${revision.slice(0, 9)}`);
    if (old && old.path !== path) notes.add(`上游路径变化 ${old.path} → ${path}`);
    const approval = scriptApproval(id, next[id], old, `⚠ ${id} · ${item.risk}`);
    if (approval) risks.push(approval);
  }
  for (const origin of origins) {
    const file = 'licenses/' + origin.source + '.txt';
    const needed = items.some(item => item.source === origin.source && (refresh || !item.record));
    if (!needed) continue;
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
  const { yaml, catalog: baseline, changes } = recordSelection(settings, selected);
  if (yaml) {
    actions.unshift(...changes);
    paths.add('atelier.yaml');
    write(join(staging, 'atelier.yaml'), yaml);
  }
  if (baseline) {
    actions.unshift('catalog.json · 登记 ' + baseline.filter(id => !settings.baseline.includes(id)).join('、'));
    paths.add('catalog.json');
    write(join(staging, 'catalog.json'), encode(baseline));
  }
  return { paths, actions, notes, risks };
}
