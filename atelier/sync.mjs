import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ask, check, exists, json, remove } from './common.mjs';
import { config, details, reviewedSkills, withCatalog } from './catalog.mjs';
import { preparePlan } from './plan.mjs';
import { matches, select } from './select.mjs';
import { applyPreview, exportInventory, lockFile, snapshot, withWriter } from './workspace.mjs';

export function listSkills(root) {
  const records = json(join(root, lockFile), {});
  const byName = new Map(Object.entries(records).map(([id, record]) =>
    [record.name, id + ' @ ' + record.revision.slice(0, 10)]));
  const skills = join(root, 'skills');
  if (!exists(skills)) return;
  for (const name of fs.readdirSync(skills).sort()) {
    if (!exists(join(skills, name, 'SKILL.md'))) continue;
    console.log(name, byName.get(name) ?? '个人技能');
  }
}

function selectionCatalog(upstream, reviewed, origins) {
  const checked = new Set(origins.map(origin => origin.source));
  const choices = new Map(upstream);
  for (const [id, skill] of reviewed) {
    const missingUpstream = checked.has(skill.source) && !upstream.has(id);
    choices.set(id, { ...skill, missingUpstream });
  }
  return choices;
}

async function reviewPlan({ paths, actions, notes, risks }, options, confirm) {
  console.log([...actions, ...notes, ...risks.map(risk => risk.message)].join('\n') || '没有内容变化');
  if (options.dryRun) return false;
  const approved = new Set(options.approveScripts ?? []);
  for (const token of approved) {
    check(risks.some(risk => risk.token === token), '脚本授权与当前提交或内容不符，重新预览后再确认');
  }
  if (!paths.size) return false;
  for (const risk of risks) {
    if (approved.has(risk.token)) continue;
    check(await confirm(risk.message.split('\n')[0] + ' 已核对并允许收录此项吗？'), '脚本等待明确确认，未写入。');
  }
  if (options.yes || await confirm('确认将以上变更写入开发仓库吗？')) return true;
  console.log('已取消，未写入');
  return false;
}

function withSelection(root, command, args, options, prepare) {
  const query = command === 'search' || command === 'info';
  const before = query ? null : snapshot(root);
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
  return withCatalog({ ...settings, sources, previous }, options.mirrors, async (upstream, origins) => {
    const catalog = selecting
      ? selectionCatalog(upstream, reviewedSkills(root, settings, previous), origins)
      : upstream;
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
    return prepare({ root, settings, selected, catalog, origins, previous, refresh }, before);
  });
}

export async function manage(root, command, args, options, confirm = ask) {
  const writing = !options.dryRun && !['search', 'info'].includes(command);
  const run = () => withSelection(root, command, args, options, async (selection, before) => {
    const staging = fs.mkdtempSync(join(options.dryRun ? tmpdir() : root, '.atelier-stage-'));
    try {
      const plan = preparePlan(selection, staging);
      const prepared = !options.dryRun && plan.paths.size ? snapshot(staging) : null;
      if (await reviewPlan(plan, options, confirm)) {
        applyPreview(root, staging, plan.paths, before, prepared);
        console.log('已同步到开发仓库。请审核 git diff 和新增文件。');
      }
    } finally {
      remove(staging);
    }
  });
  return writing ? withWriter(root, run) : run();
}
