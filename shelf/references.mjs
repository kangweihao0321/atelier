import { join } from 'node:path';
import { check, read, write } from './common.mjs';
import { roles } from './pstack-rules.mjs';

const token = /⟦未收录 ([\w-]+\/[\w-]+)⟧|(?<![\w-])[a-z0-9][a-z0-9_-]*(?![\w-])/g;

function referenceKind(line, name, offset, source) {
  const before = line.slice(0, offset);
  const after = line.slice(offset + name.length);
  if (before.endsWith('../') && after.startsWith('/')) return 'link';
  if (before.endsWith('**') && after.startsWith('**')) return 'bold';
  const quote = before.at(-1);
  if (['"', "'", '\x60'].includes(quote) && after.startsWith(quote)) return 'literal';
  const command = before.match(/(?:^|[\s\[(\x60"'*])[/\$](?:([\w-]+):)?$/);
  if (command && !after.startsWith('/') && (!command[1] || [source, 'skill-shelf'].includes(command[1]))) {
    return 'command';
  }
  return null;
}

export function dependencies(item, rules) {
  const mandatory = new Set(rules.required);
  const knownNames = item.knownNames ?? new Set();
  const optional = new Set();
  const locations = new Map();
  for (const path of item.paths.filter(path => path.endsWith('.md'))) {
    const lines = read(join(item.folder, path)).split('\n');
    for (const [index, line] of lines.entries()) {
      if (rules.titlePrefix && path === 'SKILL.md') {
        const title = line.match(/^- \*\*([^*]+)\.\*\*/)?.[1];
        if (title) {
          const name = rules.titlePrefix + title.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ +/g, '-');
          if (knownNames.has(name)) {
            optional.add(name);
            locations.set(name, path + '#' + (index + 1));
          }
        }
      }
      for (const match of line.matchAll(token)) {
        const name = match[0];
        if (match[1] || name === item.name) continue;
        const required = rules.requiredIfReferenced?.includes(name);
        const kind = referenceKind(line, name, match.index, item.source);
        if (!kind) continue;
        const link = kind === 'link' && line.startsWith('/SKILL.md', match.index + name.length);
        if (kind === 'link' && !link) continue;
        if (required || (link && path === 'SKILL.md' && !rules.directory)) mandatory.add(name);
        else if (link || knownNames.has(name)) optional.add(name);
        else continue;
        if (!locations.has(name)) locations.set(name, path + '#' + (index + 1));
      }
    }
  }
  const qualify = name => item.source + '/' + name;
  return {
    dependencies: [...mandatory].map(qualify),
    optional: [...optional].filter(name => !mandatory.has(name)).map(qualify),
    references: new Map([...locations].map(([name, path]) => [qualify(name), path]))
  };
}

export function rewriteReferences(item, target, names, notes, previousNames = new Map()) {
  const replacements = new Map();
  const foreign = new Set();
  const prefix = item.source + '/';
  const ids = new Set(previousNames.keys());
  for (const [id, name] of names) {
    if (id.startsWith(prefix)) ids.add(id);
    else {
      foreign.add(name);
      ids.add(prefix + name);
    }
  }
  function publishedName(id) {
    const original = id.slice(prefix.length);
    return names.get(id) ?? (foreign.has(original) ? `⟦未收录 ${id}⟧` : original);
  }
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    const current = previousNames.get(id) ?? id.slice(prefix.length);
    const next = publishedName(id);
    if (current !== next) replacements.set(current, next);
  }
  if (!replacements.size && !item.record) return;
  for (const path of item.paths.filter(file => /\.(md|ya?ml)$/i.test(file))) {
    const file = join(target, path);
    const text = read(file);
    const lines = text.split('\n').map((line, index) => {
      if (path === 'SKILL.md' && /^name:/.test(line) && names.has(item.id)) {
        return line.replace(/^(name:\s*["']?)([\w-]+)(["']?\s*)$/, (match, start, name, end) =>
          replacements.get(name) === names.get(item.id) ? start + names.get(item.id) + end : match);
      }
      const rendered = line.replace(token, (name, missing, offset) => {
        if (missing) {
          if (!item.record || !missing.startsWith(prefix)) return name;
          const next = publishedName(missing);
          return line[offset - 1] === ']' && next !== name ? `(../${next}/SKILL.md)` : next;
        }
        if (!replacements.has(name)) return name;
        if (referenceKind(line, name, offset, item.source)) return replacements.get(name);
        if (foreign.has(name) && !item.knownNames?.has(name)) return name;
        if (name !== item.name && !line.slice(0, offset).endsWith('/')) {
          notes.add(`引用待核对 ${item.id}/${path} 第 ${index + 1} 行 · ${name}`);
        }
        return name;
      });
      return rendered.replace(/\]\(\.\.\/(⟦未收录 [\w-]+\/[\w-]+⟧)\/SKILL\.md\)/g, ']$1');
    });
    const next = lines.join('\n');
    if (next !== text) write(file, next);
  }
}

export function checkDependencies(items, selected, notes, previous = {}) {
  const problems = [];
  for (const item of items) {
    if (item.unsupported) problems.push(item.id + ' · ' + item.unsupported);
    const missing = item.dependencies.filter(id => !selected.has(id));
    if (missing.length) problems.push(`${item.id} 缺少必需项 ${missing.join('、')}，请一并勾选`);
    if (!previous[item.id]) {
      for (const dep of item.dependencies) notes.add(`${item.id} 依赖 ${dep}`);
      for (const capability of item.capabilities ?? []) notes.add(`${item.id} 客户端能力 · ${capability}`);
    }
    for (const dep of item.optional) {
      if (selected.has(dep) || (previous[item.id] && !previous[dep])) continue;
      const location = item.references?.get(dep);
      notes.add(`${item.id} 可选引用 ${dep} 未收录${location ? ' · ' + location : ''}`);
    }
  }
  for (const [role, name] of Object.entries(roles)) {
    const id = 'pstack/' + name;
    if (previous[id] && !selected.has(id)) notes.add(`移除 ${id} 将停用共享版角色 ${role}`);
  }
  check(!problems.length, problems.join('\n'));
}
