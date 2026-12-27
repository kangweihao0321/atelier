import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { createRequire } from 'node:module';
import { check, exists, files, git, read, remove, validName } from './common.mjs';

const required = {
  'pstack/teach': ['how', 'why'],
  'matt/grill-me': ['grilling'],
  'matt/grill-with-docs': ['grilling', 'domain-modeling'],
  'matt/implement': ['tdd', 'code-review'],
  'matt/improve-codebase-architecture': ['codebase-design', 'grilling'],
  'matt/triage': ['grilling'],
  'matt/wayfinder': ['grilling']
};

const external = {
  'pstack/poteto-mode': '依赖 poteto-agent、Cursor 配置和多项外部工作流，无法作为独立技能完整运行',
  'pstack/no-comments': '依赖未收录的 comment-sicko 子代理',
  'pstack/poteto-help': '依赖整套 pstack、上层 README 和指南',
  'pstack/setup-pstack': '依赖 Cursor 规则配置及整套工作流'
};

const riskNotes = {
  'pstack/poteto-mode': '工作流调用时检查工作树、读取 PR 和会话记录，可能联网并用 Bun 安装依赖。',
  'pstack/show-me-your-work': '运行 log.sh 时创建或追加决策记录文件。',
  'pstack/statechart': '验证模型和绘图时可能联网安装 Java、TLC 或 Lean，加载指定的 JavaScript 文件。',
  'matt/diagnosing-bugs': '人工协助复现问题时可复制并运行 Bash 模板，记录输入。',
  'matt/wizard': '手动运行生成的向导时，可打开网址、写入环境配置和 GitHub 密钥。',
  'matt/git-guardrails-claude-code': '配置为 Claude 钩子后会自动检查并拦截部分 Git 命令。',
  'matt/setup-ts-deep-modules': '项目启用依赖检查时加载 JavaScript 配置并检查导入规则。'
};

export function config(root) {
  const packageRoot = exists(join(root, 'node_modules/yaml')) ? join(root, 'package.json') : import.meta.url;
  const { parseDocument } = createRequire(packageRoot)('yaml');
  const document = parseDocument(read(join(root, 'shelf.yaml')));
  check(!document.errors.length, document.errors.join('\n'));
  const { sources } = document.toJS({ maxAliasCount: 0 }) ?? {};
  check(sources && !Array.isArray(sources) && Object.keys(sources).length, 'shelf.yaml 缺少 sources');
  const selected = new Set();
  for (const [source, entry] of Object.entries(sources)) {
    validName(source);
    check(/^[\w-]+\/[\w.-]+$/.test(entry?.repository) &&
      typeof entry.path === 'string' && entry.path.split('/').every(part => /^[\w-]+$/.test(part)),
      `请检查 ${source} 的 repository 和 path`);
    check(Array.isArray(entry.include), `${source}.include 必须是列表，可用 [] 留空`);
    for (const name of entry.include) {
      const id = source + '/' + validName(name);
      check(!selected.has(id), `清单重复 ${id}`);
      selected.add(id);
    }
  }
  return { sources, selected, document };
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

function inspect(origin, folder) {
  const paths = files(folder);
  const body = read(join(folder, 'SKILL.md'));
  const name = validName(body.match(/^name:\s*["']?([a-z0-9_-]+)["']?[ \t]*\r?$/m)?.[1]);
  const description = (body.match(/^description:[ \t]*(.+)$/m)?.[1] ?? name)
    .replace(/^["']|["']$/g, '').replace(/\p{Cc}/gu, '');
  const id = origin.source + '/' + name;
  const scripts = paths.filter(path => {
    const full = join(folder, path);
    if (/\.(sh|bash|zsh|py|js|ts|mjs|cjs|ps1|cmd|bat|rb|exe|dll|so|jar|java|lean|wasm)$/i.test(path)) return true;
    const data = fs.readFileSync(full);
    return (process.platform !== 'win32' && (fs.statSync(full).mode & 0o111) !== 0) ||
      data.subarray(0, 2).toString() === '#!' || /(^hooks:|(?:^|[ \t])!\x60[^\x60]+\x60|"(preinstall|postinstall)":)/m.test(data.toString());
  });
  const dependencies = new Set(required[id] ?? []);
  for (const match of body.matchAll(/\.\.\/([a-z0-9_-]+)\/SKILL\.md/g)) {
    if (match[1] !== name) dependencies.add(match[1]);
  }
  const optional = [];
  if (name !== 'setup-matt-pocock-skills' && body.includes('/setup-matt-pocock-skills')) {
    optional.push('setup-matt-pocock-skills（项目未配置时需要）');
  }
  return {
    ...origin, id, name, description, folder, paths, scripts,
    path: relative(origin.repo, folder).split('\\').join('/'),
    dependencies: [...dependencies].map(dep => origin.source + '/' + dep),
    optional, unsupported: external[id], risk: riskNotes[id] ?? '未知脚本或动态指令，请核对用途、触发时机、网络和写入权限。'
  };
}

export function withCatalog(settings, mirrors, action) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'skill-shelf-'));
  const catalog = new Map();
  const origins = [];
  try {
    for (const [source, entry] of Object.entries(settings.sources)) {
      console.error(`正在读取 ${entry.repository}…`);
      const origin = checkout(directory, source, entry, mirrors);
      origins.push(origin);
      for (const folder of discover(origin.skillRoot)) {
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
    '条件依赖 ' + (item.optional.join('、') || '未发现'),
    '专用能力 ' + (item.unsupported || '未发现'),
    '目录内容 ' + item.paths.join('、'),
    item.scripts.length ? `⚠ ${item.risk}\n${item.scripts.join('、')}` : '未发现附带脚本'
  ].join('\n');
}
