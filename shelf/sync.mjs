import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { ask, check, encode, exists, fingerprint, json, mkdir, read, remove, replaceAll, validName, write } from './common.mjs';
import { config, details, recordSelection, withCatalog } from './catalog.mjs';
import { adaptEntry, scriptHashes, stageBundle } from './pstack.mjs';
import { matches, select } from './select.mjs';

export const lockFile = 'shelf.lock.json';
const manifests = ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json'];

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

function copySkill(item, target, names, notes) {
  // Publish only the regular files inspected by the catalog.
  for (const relative of item.paths) {
    const destination = join(target, relative);
    mkdir(dirname(destination));
    fs.copyFileSync(join(item.folder, relative), destination, fs.constants.COPYFILE_EXCL);
  }
  if (item.bundled) adaptEntry(item, target);
  const aliases = [...names].filter(([id, alias]) =>
    id.startsWith(item.source + '/') && id !== item.source + '/' + alias);
  if (!aliases.length) return;
  for (const path of item.paths.filter(file => /\.(md|ya?ml)$/i.test(file))) {
    const dest = join(target, path);
    let contents = read(dest);
    for (const [id, alias] of aliases) {
      const original = id.split('/')[1];
      if (id === item.id && path === 'SKILL.md') {
        contents = contents.replace(/^name:[^\r\n]*/m, 'name: ' + alias);
      }
      // Qualified invocations, relative skill links and literal Skill tool arguments.
      const reference = new RegExp('(^|[\\s(\\x60"\\x27]|\\.\\./)([/$]?)' +
        original + '(?=$|[\\s)\\x60"\\x27.,!?/:])', 'gm');
      contents = contents.replace(reference, (match, before, prefix, offset, full) => {
        if (prefix || before === '../' || /[\x60"']/.test(before)) return before + prefix + alias;
        if (id !== item.id) notes.add(`引用待核对 ${item.id}/${path} 第 ${full.slice(0, offset).split('\n').length} 行 · ${original}`);
        return match;
      });
    }
    write(dest, contents);
  }
}

function checkDependencies(items, selected) {
  const problems = [];
  for (const item of items) {
    if (item.unsupported) problems.push(item.id + ' · ' + item.unsupported);
    const missing = item.dependencies.filter(id => !selected.has(id));
    if (missing.length) problems.push(`${item.id} 缺少必需项 ${missing.join('、')}，请一并勾选`);
  }
  check(!problems.length, problems.join('\n'));
}

function preview(root, staging, settings, selected, catalog, origins) {
  const previous = json(join(root, lockFile), {});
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
  stageBundle({ root, staging, origin, paths, actions, risks });
  for (const [id, old] of Object.entries(previous)) {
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
    copySkill(item, target, names, notes);
    const content = fingerprint(target);
    const upstream = fingerprint(item.folder);
    const scripts = scriptHashes(item.folder, item.scripts);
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
    for (const dep of item.dependencies) notes.add(`${id} 依赖 ${dep}`);
    for (const dep of item.optional) {
      if (!selected.has(dep)) notes.add(`${id} 可选引用 ${dep}`);
    }
    const changedScripts = item.scripts.filter(path => scripts[path] !== old?.scripts[path]);
    if (changedScripts.length) {
      risks.push(`⚠ ${id} · ${item.risk}\n${changedScripts.join('、')}`);
    }
  }
  for (const origin of origins) {
    const file = 'licenses/' + origin.source + '.txt';
    const license = read(origin.license);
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
  console.log([...actions, ...notes, ...risks].join('\n') || '没有内容变化');
  checkDependencies(items, selected);
  return { paths, risks };
}

async function synchronize(root, settings, selected, catalog, origins, options) {
  const staging = fs.mkdtempSync(join(root, '.shelf-stage-'));
  try {
    const { paths, risks } = preview(root, staging, settings, selected, catalog, origins);
    if (options.dryRun || !paths.size) return;
    if (risks.length && !options.approveScripts) {
      for (const risk of risks) {
        check(await ask(risk.split('\n')[0] + ' 已核对并允许收录此项吗？'), '脚本等待明确确认，未写入。');
      }
    }
    if (!options.yes && !await ask('确认将以上变更写入开发仓库吗？')) {
      console.log('已取消，未写入');
      return;
    }
    replaceAll(root, staging, paths);
    console.log('已同步到开发仓库。请审核 git diff 和新增文件。');
  } finally {
    remove(staging);
  }
}

export async function manage(root, command, args, options) {
  const settings = config(root);
  return withCatalog(settings, options.mirrors, async (catalog, origins) => {
    if (options.inventory) {
      const inventory = [...catalog.values()].map(({ id, description, repository, path, scripts }) =>
        ({ id, description, url: `https://github.com/${repository}/tree/main/${path}`, scripts: Boolean(scripts.length) }));
      write(options.inventory, encode(inventory));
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
    let selected = new Set(settings.selected);
    if (command === 'select') {
      selected = await select(catalog, selected);
      if (!selected) return console.log('已取消，未写入');
    }
    if (command === 'add' || command === 'remove') {
      check(args.length, '请指定 来源/原名');
      for (const id of args) {
        if (command === 'add') selected.add(id);
        else check(selected.delete(id), '清单里未找到 ' + id);
      }
    }
    await synchronize(root, settings, selected, catalog, origins, options);
  });
}
