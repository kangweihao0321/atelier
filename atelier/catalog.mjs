import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, dirname, relative } from 'node:path';
import { createRequire } from 'node:module';
import { check, exists, files, git, json, read, remove, validName } from './common.mjs';
import { isOfficialPstack, needsBundle, pstackRules } from './pstack-rules.mjs';
import { dependencies } from './references.mjs';
import { scriptFiles } from './scripts.mjs';

const required = {
  'matt/grill-me': ['grilling'],
  'matt/grill-with-docs': ['grilling', 'domain-modeling'],
  'matt/implement': ['tdd', 'code-review'],
  'matt/improve-codebase-architecture': ['codebase-design', 'grilling'],
  'matt/triage': ['grilling'],
  'matt/wayfinder': ['grilling']
};

const riskNotes = {
  'matt/diagnosing-bugs': '人工协助复现问题时可复制并运行 Bash 模板，记录输入。',
  'matt/wizard': '手动运行生成的向导时，可打开网址、写入环境配置和 GitHub 密钥。',
  'matt/git-guardrails-claude-code': '配置为 Claude 钩子后会自动检查并拦截部分 Git 命令。',
  'matt/setup-ts-deep-modules': '项目启用依赖检查时加载 JavaScript 配置并检查导入规则。'
};

export function config(root) {
  const packageRoot = exists(join(root, 'node_modules/yaml')) ? join(root, 'package.json') : import.meta.url;
  const { parseDocument } = createRequire(packageRoot)('yaml');
  const document = parseDocument(read(join(root, 'atelier.yaml')));
  check(!document.errors.length, document.errors.join('\n'));
  const { sources } = document.toJS({ maxAliasCount: 0 }) ?? {};
  check(sources && !Array.isArray(sources) && Object.keys(sources).length, 'atelier.yaml 缺少 sources');
  const selected = new Set();
  const baseline = json(join(root, 'catalog.json'), []);
  for (const [source, entry] of Object.entries(sources)) {
    validName(source);
    check(/^[\w-]+\/[\w.-]+$/.test(entry?.repository) &&
      typeof entry.path === 'string' && entry.path.split('/').every(part => /^[\w-]+$/.test(part)),
      `请检查 ${source} 的 repository 和 path`);
    const mode = entry.mode ?? 'select';
    check(['all', 'select'].includes(mode), `未知模式 ${mode}`);
    const all = mode === 'all';
    const field = all ? 'exclude' : 'include';
    check(!all || !('include' in entry),
      `${source} 全量模式仅使用 exclude`);
    check(all || !('exclude' in entry), `${source} 精选模式仅使用 include`);
    check(Array.isArray(entry[field]), `${source}.${field} 必须是列表，可用 [] 留空`);
    const listed = new Set();
    for (const name of entry[field]) {
      const id = source + '/' + validName(name);
      check(!listed.has(id), '清单重复 ' + id);
      listed.add(id);
    }
    if (all) {
      const known = baseline.filter(id => id.startsWith(source + '/'));
      check(known.length, `catalog.json 中没有已审核的 ${source} 技能`);
      for (const id of listed) check(known.includes(id), '排除项未登记 ' + id);
      for (const id of known) {
        validName(id.slice(source.length + 1));
        if (!listed.has(id)) selected.add(id);
      }
    } else {
      for (const id of listed) selected.add(id);
    }
  }
  return { sources, selected, document, baseline, bundled: needsBundle(sources, selected) };
}

export function recordSelection(settings, selected) {
  const { sources, baseline } = settings;
  const document = settings.document.clone();
  const updated = new Set(baseline);
  const changes = [];
  for (const [source, entry] of Object.entries(sources)) {
    const belongs = id => id.startsWith(source + '/');
    const all = entry.mode === 'all';
    const field = all ? 'exclude' : 'include';
    const chosen = [...selected].filter(belongs);
    if (all) {
      for (const id of chosen) updated.add(id);
    }
    const ids = all ? [...updated].filter(id => belongs(id) && !selected.has(id)) : chosen;
    const names = ids.map(id => id.split('/')[1]);
    const added = names.filter(name => !entry[field].includes(name));
    const removed = entry[field].filter(name => !names.includes(name));
    if (!added.length && !removed.length) continue;
    document.setIn(['sources', source, field], names);
    if (added.length) changes.push(`atelier.yaml · ${source}.${field} 增加 ${added.join('、')}`);
    if (removed.length) changes.push(`atelier.yaml · ${source}.${field} 移除 ${removed.join('、')}`);
  }
  return {
    changes,
    yaml: changes.length ? String(document) : null,
    catalog: updated.size === baseline.length ? null : [...updated].sort()
  };
}

// A checkout is only a read-only input. Never install its packages or run its tools.
function checkout(directory, source, entry, mirrors) {
  const repo = join(mirrors ?? directory, source);
  const parent = dirname(entry.path);
  if (mirrors) {
    check(!git(repo, 'status', '--porcelain'), `本地上游快照有未提交的变化 ${source}`);
  } else {
    git(directory, 'clone', '--quiet', '--no-tags', '--depth=1', '--single-branch',
      '--branch=main', '--no-checkout', '--filter=blob:none', '--',
      `https://github.com/${entry.repository}.git`, repo);
    git(repo, 'sparse-checkout', 'set', '--cone', parent === '.' ? entry.path : parent);
    git(repo, '-c', 'core.autocrlf=false', 'checkout', '--quiet', 'main');
  }
  const revision = git(repo, 'rev-parse', 'HEAD');
  const skillRoot = join(repo, entry.path);
  const license = [join(repo, parent, 'LICENSE'), join(repo, 'LICENSE')].find(exists);
  check(license && fs.lstatSync(license).isFile(), `${source} 缺少许可声明，请先核对上游`);
  check(fs.realpathSync(skillRoot) === join(fs.realpathSync(repo), entry.path), `${source} 扫描路径含链接`);
  return { repo, revision, skillRoot, license, source, repository: entry.repository };
}

function discover(folder) {
  const children = fs.readdirSync(folder, { withFileTypes: true });
  if (children.some(file => file.name === 'SKILL.md' && file.isFile())) return [folder];
  return children.filter(child => child.isDirectory() && !child.name.startsWith('.'))
    .flatMap(child => discover(join(folder, child.name)));
}

export function inspect(origin, folder, originalName) {
  const { source, repo, bundled, knownNames, record } = origin;
  const { repository, revision } = record ?? origin;
  const paths = files(folder);
  const body = read(join(folder, 'SKILL.md'));
  const name = validName(originalName ?? body.match(/^name:\s*["']?([a-z0-9_-]+)["']?[ \t]*\r?$/m)?.[1]);
  const description = (body.match(/^description:[ \t]*(.+)$/m)?.[1] ?? name)
    .replace(/^["']|["']$/g, '').replace(/\p{Cc}/gu, '');
  const id = source + '/' + name;
  const item = {
    id, source, name, description, folder, paths,
    scripts: record ? Object.keys(record.scripts) : scriptFiles(folder, paths),
    repo, repository, revision, bundled, knownNames, record, aliases: origin.aliases,
    path: record ? record.path : relative(repo, folder).split('\\').join('/')
  };
  const rules = source === 'pstack' ? pstackRules(name, bundled) : { required: required[id] };
  const { capabilities = [], unsupported, risk = riskNotes[id] } = rules;
  return {
    ...item, ...dependencies(item, rules), directory: rules.directory, titlePrefix: rules.titlePrefix,
    capabilities, unsupported, support: capabilities.join('、'),
    risk: risk ?? '未知脚本或动态指令，请核对用途、触发时机、网络和写入权限。'
  };
}

export function reviewedSkills(root, settings, previous) {
  const bySource = new Map();
  for (const id of [...settings.baseline, ...Object.keys(previous)]) {
    const [source, name] = id.split('/');
    if (!bySource.has(source)) bySource.set(source, { knownNames: new Set(), aliases: new Map() });
    const { knownNames, aliases } = bySource.get(source);
    knownNames.add(name);
    if (previous[id]) aliases.set(previous[id].name, name);
  }
  const reviewed = new Map();
  for (const [id, record] of Object.entries(previous)) {
    const [source, original] = id.split('/');
    const folder = join(root, 'skills', validName(record.name));
    check(exists(join(folder, 'SKILL.md')), id + ' 有本地改动或缺失');
    reviewed.set(id, inspect({
      source, repo: root, record, ...bySource.get(source),
      bundled: source === 'pstack' && isOfficialPstack(settings.sources.pstack)
    }, folder, original));
  }
  return reviewed;
}

export function withCatalog(settings, mirrors, action) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'atelier-'));
  const catalog = new Map();
  const origins = [];
  try {
    for (const [source, entry] of Object.entries(settings.sources)) {
      console.error(`正在读取 ${entry.repository}…`);
      const origin = checkout(directory, source, entry, mirrors);
      origins.push(origin);
      const folders = discover(origin.skillRoot);
      origin.knownNames = new Set(folders.map(folder => basename(folder)));
      for (const [id, record] of Object.entries(settings.previous ?? {})) {
        if (!id.startsWith(source + '/')) continue;
        origin.knownNames.add(id.split('/')[1]);
        for (const dep of record.omitted ?? []) origin.knownNames.add(dep.split('/')[1]);
      }
      origin.bundled = source === 'pstack' && isOfficialPstack(entry);
      for (const folder of folders) {
        const item = inspect(origin, folder);
        check(!catalog.has(item.id), `上游内部重名 ${item.id}`);
        catalog.set(item.id, item);
      }
    }
    return Promise.resolve(action(catalog, origins)).finally(() => remove(directory));
  } catch (error) {
    remove(directory);
    throw error;
  }
}

export function details(item) {
  return [
    item.id + '  ' + item.description,
    `https://github.com/${item.repository}/tree/${item.revision}/${item.path}`,
    '必需技能 ' + (item.dependencies.join('、') || '未发现'),
    (item.directory ? '帮助目录 ' : '条件依赖 ') + (item.optional.join('、') || '未发现'),
    '专用能力 ' + (item.unsupported || item.support || '未发现'),
    '目录内容 ' + item.paths.join('、'),
    item.scripts.length ? `⚠ ${item.risk}\n${item.scripts.join('、')}` : '未发现附带脚本'
  ].join('\n');
}
