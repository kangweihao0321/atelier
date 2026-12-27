import { join } from 'node:path';
import { check, read, write } from './common.mjs';
import { roles } from './pstack-rules.mjs';

const token = /⟦未收录 ([\w-]+\/[\w-]+)(#[^\s⟧]*)?⟧|(?<![\w-])[a-z0-9][a-z0-9_-]*(?![\w-])/g;

const siblingPrefix = path => '../'.repeat(path.split('/').length);

function* referenceLines(path, lines) {
  const yaml = /\.ya?ml$/i.test(path);
  let header = path === 'SKILL.md' && lines[0].trim() === '---';
  let fieldIndent;
  let fence;
  let quoteDepth = 0;
  const listIndents = [0];
  for (const [index, line] of lines.entries()) {
    if (yaml || header) {
      if (!line.trim()) continue;
      const indent = line.search(/\S/);
      if (fieldIndent !== undefined && indent > fieldIndent) {
        yield { index, line };
        continue;
      }
      fieldIndent = undefined;
      if (header && index && line.trim() === '---') header = false;
      if (header && /^name:/.test(line)) yield { index, line, declaration: true };
      if (yaml ? /^\s*default_prompt:/.test(line) : /^description:/.test(line)) {
        fieldIndent = indent;
        yield { index, line };
      }
      continue;
    }
    const quote = line.match(/^(?: {0,3}>[ \t]?)+/)?.[0] ?? '';
    const depth = quote.split('>').length - 1;
    if (fence && depth > quoteDepth) continue;
    if (depth !== quoteDepth) {
      quoteDepth = depth;
      listIndents.length = 1;
      fence = null;
    }
    const block = line.slice(quote.length).replaceAll('\t', '    ').trimEnd();
    if (fence) {
      const close = block.slice(fence.indent).match(/^ {0,3}(`{3,}|~{3,})$/);
      if (close?.[1].startsWith(fence.marker)) fence = null;
      continue;
    }
    if (!block) continue;
    const indent = block.search(/\S/);
    while (listIndents.at(-1) > indent) listIndents.pop();
    if (indent >= listIndents.at(-1) + 4) continue;
    const bullet = block.match(/^ *(?:[-*+]|\d+[.)]) +/);
    if (bullet) listIndents.push(bullet[0].length);
    const delimiter = block.slice(listIndents.at(-1)).match(/^ {0,3}(`{3,}|~{3,})/);
    if (delimiter) fence = { marker: delimiter[1], indent: listIndents.at(-1) };
    else yield { index, line };
  }
}

function referenceKind(line, name, offset, source, path) {
  const before = line.slice(0, offset);
  const after = line.slice(offset + name.length);
  if (/^\/SKILL\.md(?![\w.-])/.test(after)) {
    const relative = before.match(/(?:^|[\s(\[`"'])((?:\.\.\/)+)$/);
    if (relative?.[1] === siblingPrefix(path)) return 'link';
  }
  const command = before.match(/(?:^|[\s\[(\x60"'*])[/\$](?:([\w-]+):)?$/);
  if (command && !after.startsWith('/') && (!command[1] || [source, 'skill-shelf'].includes(command[1]))) {
    return 'command';
  }
  const quote = before.endsWith('**') ? '**' : before.at(-1);
  if (!['**', '"', "'", '\x60'].includes(quote) || !after.startsWith(quote)) return null;
  const lead = before.slice(0, -quote.length);
  const tail = after.slice(quote.length);
  if (/^\s+skill\b/i.test(tail) || /(?:→|\b(?:use|runs?|call|invoke|skill|skill is))\s*$/i.test(lead)) return 'skill';
  if (source === 'pstack' && name.startsWith('principle-')) return 'skill';
  if (quote === '\x60' && /\b(?:run it as an?|through|loads)\s*$/i.test(lead)) return 'skill';
  const list = /\b(?:skill tool|skills like|companion to|(?:call|use|run|invoke)\s+[$/])[^.!?]*$/i;
  if (list.test(lead) && /(?:,|\b(?:for|with|to|like|or|and))\s*$/i.test(lead)) return 'skill';
  return null;
}

function maskExamplesAndUrls(line) {
  const invocation = /^[/$](?:[\w-]+:)?[a-z0-9][a-z0-9_-]*(?=\s|$|[.,!?])/;
  const skill = /^(?:[\w-]+|(?:\.\.\/)+[\w-]+\/SKILL\.md(?:#\S*)?)$/;
  return line.replace(/https?:\/\/[^\s)]+|(`+)(.+?)\1/g, (span, quote, code) => {
    if (quote) {
      const candidate = code.replace(/⟦未收录 [\w-]+\/([\w-]+)⟧/g, '$1');
      if (invocation.test(candidate) || skill.test(candidate)) return span;
    }
    return ' '.repeat(span.length);
  });
}

export function dependencies(item, rules) {
  const mandatory = new Set(rules.required);
  const knownNames = item.knownNames ?? new Set();
  const optional = new Set();
  const locations = new Map();
  for (const path of item.paths.filter(path => /\.(md|ya?ml)$/i.test(path))) {
    const lines = read(join(item.folder, path)).split('\n');
    for (const { index, line, declaration } of referenceLines(path, lines)) {
      if (declaration) continue;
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
      for (const match of maskExamplesAndUrls(line).matchAll(token)) {
        const name = item.aliases?.get(match[0]) ?? match[0];
        if (match[1] || name === item.name) continue;
        const required = rules.requiredIfReferenced?.includes(name);
        const kind = referenceKind(line, match[0], match.index, item.source, path);
        if (!kind) continue;
        const link = kind === 'link';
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
    const lines = text.split('\n');
    for (const { index, line, declaration } of referenceLines(path, lines)) {
      if (declaration) {
        const published = names.get(item.id) ?? item.name;
        lines[index] = line.replace(/^(name:\s*["']?)([\w-]+)(["']?\s*)$/, (match, start, name, end) =>
          replacements.get(name) === published ? start + published + end : match);
        continue;
      }
      const visible = maskExamplesAndUrls(line);
      const rendered = line.replace(token, (name, missing, fragment, offset) => {
        if (visible[offset] === ' ') return name;
        if (missing) {
          if (!item.record || !missing.startsWith(prefix)) return name;
          const next = publishedName(missing);
          if (next.startsWith('⟦')) return name;
          return line[offset - 1] === ']' ? `(${siblingPrefix(path)}${next}/SKILL.md${fragment ?? ''})` : next;
        }
        if (!replacements.has(name)) return name;
        if (referenceKind(line, name, offset, item.source, path)) return replacements.get(name);
        if (foreign.has(name) && !item.knownNames?.has(name)) return name;
        if (name !== item.name && !/(?:\/|[/$][\w-]+:)$/.test(line.slice(0, offset))) {
          notes.add(`引用待核对 ${item.id}/${path} 第 ${index + 1} 行 · ${name}`);
        }
        return name;
      });
      lines[index] = rendered.replace(/\]\((?:\.\.\/)+⟦未收录 ([\w-]+\/[\w-]+)⟧\/SKILL\.md(#[^\s)]*)?\)/g,
        ']⟦未收录 $1$2⟧');
    }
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
