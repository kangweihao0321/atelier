import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { ask, check, digest, encode, exists, fingerprint, json, mkdir, read, remove, validName, write } from './common.mjs';
import { config, details, inspect, recordSelection, withCatalog } from './catalog.mjs';
import { adaptEntry, bundleLock, scriptHashes, stageBundle } from './pstack.mjs';
import { matches, select } from './select.mjs';
import { applyPreview, exportInventory, lockFile, manifests, snapshot, withWriter } from './workspace.mjs';
import { checkDependencies, rewriteReferences } from './references.mjs';

export function listSkills(root) {
  const records = json(join(root, lockFile), {});
  const skills = join(root, 'skills');
  if (!exists(skills)) return;
  for (const name of fs.readdirSync(skills).sort()) {
    if (!exists(join(skills, name, 'SKILL.md'))) continue;
    const record = Object.entries(records).find(([, value]) => value.name === name);
    console.log(name, record ? record[0] + ' @ ' + record[1].revision.slice(0, 10) : '个人技能');
  }
}

function planNames(items, personal) {
  const names = new Map();
  const used = new Set(personal.map(name => name.toLowerCase()));
  for (const item of items) {
    check(!personal.some(name => name.toLowerCase() === item.name),
      `个人技能与上游重名 ${item.name}，请先为个人技能改名`);
    const duplicates = items.filter(other => other.name === item.name);
    const name = duplicates.length > 1 ? item.source + '-' + item.name : item.name;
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
  if (item.bundled && !item.locked) adaptEntry(item, target);
  rewriteReferences(item, target, names, notes, item.locked ? previousNames : undefined);
}

// A selection edits the installed set, never the upstream revision of a retained skill.
// Its current published files already contain the previous aliases and adapters.
function retainVersions(root, settings, previous, catalog, origins) {
  const checked = new Set(origins.map(origin => origin.source));
  const ids = new Map(Object.entries(previous).map(([id, record]) =>
    [id.split('/')[0] + '/' + record.name, id]));
  const known = new Map();
  for (const id of [...settings.baseline, ...ids.keys(), ...Object.keys(previous)]) {
    const [source, name] = id.split('/');
    if (!known.has(source)) known.set(source, new Set());
    known.get(source).add(name);
  }
  for (const [id, old] of Object.entries(previous)) {
    const [source, original] = id.split('/');
    const folder = join(root, 'skills', validName(old.name));
    check(exists(join(folder, 'SKILL.md')), id + ' 有本地改动或缺失');
    const item = inspect({
      source, repo: root, repository: old.repository, revision: old.revision, knownNames: known.get(source),
      bundled: settings.bundled && source === 'pstack', locked: true
    }, folder, original);
    item.path = old.path;
    item.missingUpstream = checked.has(source) && !catalog.has(id);
    for (const key of ['dependencies', 'optional']) {
      item[key] = item[key].map(dep => ids.get(dep) ?? dep);
    }
    item.references = new Map([...item.references].map(([dep, path]) => [ids.get(dep) ?? dep, path]));
    catalog.set(id, item);
  }
}

function approval(id, record, message) {
  const token = digest(encode({ id, record }));
  return { token, message: message + '\n来源提交 ' + record.revision + '\n--approve-scripts ' + token };
}

function preview(root, staging, settings, selected, catalog, origins, previous, refresh) {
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
    const upstream = item.locked ? old.upstream : fingerprint(item.folder);
    const scripts = item.locked ? old.scripts : scriptHashes(item.folder, item.scripts);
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
    const needed = items.some(item => item.source === origin.source && (refresh || !item.locked));
    if (!needed && !(refresh && settings.bundled && origin.source === 'pstack')) continue;
    const license = read(origin.license);
    if (!refresh && exists(join(root, file))) {
      check(read(join(root, file)) === license, '上游许可已变化，请先运行 sync 审核 ' + origin.source);
    }
    if (!exists(join(root, file)) || read(join(root, file)) !== license) {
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
  console.log([...actions, ...notes, ...risks.map(risk => risk.message)].join('\n') || '没有内容变化');
  return { paths, risks };
}

async function synchronize(plan, options, confirm) {
  const { root, settings, selected, catalog, origins, previous, refresh, before } = plan;
  const staging = fs.mkdtempSync(join(root, '.shelf-stage-'));
  try {
    const { paths, risks } = preview(root, staging, settings, selected, catalog, origins, previous, refresh);
    if (options.dryRun) return;
    const approved = new Set(options.approveScripts ?? []);
    for (const token of approved) {
      check(risks.some(risk => risk.token === token), '脚本授权与当前提交或内容不符，重新预览后再确认');
    }
    if (!paths.size) return;
    const prepared = snapshot(staging);
    for (const risk of risks) {
      if (approved.has(risk.token)) continue;
      check(await confirm(risk.message.split('\n')[0] + ' 已核对并允许收录此项吗？'), '脚本等待明确确认，未写入。');
    }
    if (!options.yes && !await confirm('确认将以上变更写入开发仓库吗？')) {
      console.log('已取消，未写入');
      return;
    }
    applyPreview(root, staging, paths, before, prepared);
    console.log('已同步到开发仓库。请审核 git diff 和新增文件。');
  } finally {
    remove(staging);
  }
}

export async function manage(root, command, args, options, confirm = ask) {
  const writing = !options.dryRun && !['search', 'info'].includes(command);
  const run = () => planChanges(root, command, args, options, confirm);
  return writing ? withWriter(root, run) : run();
}

async function planChanges(root, command, args, options, confirm) {
  const before = snapshot(root);
  const settings = config(root);
  const previous = json(join(root, lockFile), {});
  const refresh = command === 'sync';
  const selecting = ['select', 'add', 'remove'].includes(command);
  let selected = new Set(settings.selected);
  if (command === 'add' || command === 'remove') {
    check(args.length, '请指定 来源/原名');
    for (const id of args) {
      if (command === 'add') selected.add(id);
      else check(selected.delete(id), '清单里未找到 ' + id);
    }
  }
  const requested = new Set([...selected].filter(id => !previous[id]).map(id => id.split('/')[0]));
  const sources = selecting && command !== 'select'
    ? Object.fromEntries(Object.entries(settings.sources).filter(([key]) => requested.has(key)))
    : settings.sources;
  return withCatalog({ ...settings, sources }, options.mirrors, async (catalog, origins) => {
    if (selecting) retainVersions(root, settings, previous, catalog, origins);
    if (options.inventory) {
      const inventory = [...catalog.values()].map(({ id, description, repository, path, scripts }) =>
        ({ id, description, url: `https://github.com/${repository}/tree/main/${path}`, scripts: Boolean(scripts.length) }));
      exportInventory(root, options.inventory, inventory);
    }
    if (command === 'search') {
      for (const item of catalog.values()) {
        if (matches(item, args.join(' '))) {
          console.log(settings.selected.has(item.id) ? '[x]' : '[ ]', item.id,
            item.scripts.length ? '⚠ 脚本' : '', item.description);
        }
      }
      return;
    }
    if (command === 'info') {
      check(catalog.has(args[0]), '未找到该技能，请使用 来源/原名');
      console.log(details(catalog.get(args[0])));
      return;
    }
    if (command === 'select') {
      selected = await select(catalog, selected);
      if (!selected) return console.log('已取消，未写入');
    }
    await synchronize({ root, settings, selected, catalog, origins, previous, refresh, before }, options, confirm);
  });
}
