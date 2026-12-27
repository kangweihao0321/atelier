import fs from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { check, exists, read, validName } from './common.mjs';

// Resolve the existing prefix even when the installer will create the last directories.
function physical(path, seen = new Set()) {
  if (fs.existsSync(path)) return fs.realpathSync(path);
  if (seen.has(path) || dirname(path) === path) return null;
  seen.add(path);
  if (exists(path)) return physical(resolve(dirname(path), fs.readlinkSync(path)), seen);
  const parent = physical(dirname(path), seen);
  return parent && join(parent, basename(path));
}

export function discoverAgents(home, isolated, clients, recordedDirectories = new Set()) {
  const detected = [];
  const shared = join(home, '.agents', 'skills');
  const roots = new Set([shared]);
  const legacy = new Map();
  const roles = [];
  const env = isolated ? {} : process.env;
  const codex = env.CODEX_HOME || join(home, '.codex');
  const claude = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const binaries = (env.PATH || '').split(delimiter).filter(Boolean);
  const app = name => !isolated && process.platform === 'darwin'
    ? ['/Applications/' + name + '.app', 'Applications/' + name + '.app'] : [];
  function detect(label, binary, directories, target = shared) {
    const candidates = directories.map(dir => resolve(home, dir));
    const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    const proof = candidates.find(exists) ?? binaries.flatMap(bin =>
      extensions.map(ext => join(bin, binary + ext))).find(exists);
    if (!proof) return false;
    detected.push(`${label}（${proof}）→ ${target}`);
    roots.add(target);
    return true;
  }
  if (detect('Codex', 'codex', [codex])) {
    roles.push({ directory: join(codex, 'agents'), format: 'toml', skills: shared });
  }
  legacy.set(join(codex, 'skills'), shared);
  if (detect('Claude Code 兼容入口', 'claude', [claude, ...app('Claude')], join(claude, 'skills'))) {
    roles.push({ directory: join(claude, 'agents'), format: 'md', skills: join(claude, 'skills') });
  }
  detect('Cursor', 'cursor-agent', ['.cursor', ...app('Cursor')]);
  detect('Gemini CLI', 'gemini', ['.gemini/settings.json']);
  detect('OpenCode', 'opencode', ['.config/opencode']);
  detect('GitHub Copilot', 'copilot', ['.copilot']);
  detect('VS Code（按所用智能体加载）', 'code', ['.vscode', ...app('Visual Studio Code')]);
  detect('Cline', 'cline', ['.cline']);
  detect('Amp', 'amp', ['.config/amp']);
  detect('Pi', 'pi', ['.pi/agent']);
  check(Array.isArray(clients), '客户端安装规则应为列表');
  for (const { name, binary, directory } of clients) {
    check(typeof name === 'string' && /^[\w .-]+$/.test(name) &&
      typeof directory === 'string' && /^\.[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/.test(directory),
      '无效的客户端名称或目录');
    detect(name, validName(binary), [directory], join(home, directory, 'skills'));
  }
  const antigravity = detect('Antigravity App / CLI', 'agy', ['.gemini/antigravity-cli', '.gemini/config']);
  const modern = join(home, '.gemini/config/skills');
  const old = join(home, '.gemini/antigravity/skills');
  const preferred = exists(join(home, '.gemini/config/.migrated')) || !exists(dirname(old)) ? modern : old;
  detect('Antigravity IDE 兼容入口', 'antigravity',
    ['.gemini/config', '.gemini/antigravity', '.gemini/antigravity-cli', ...app('Antigravity')], preferred);
  if (antigravity) {
    roles.push({ directory: join(home, '.gemini/config/agents'), format: 'md', skills: preferred });
  }
  for (const path of [old, modern, join(home, '.gemini/antigravity-cli/skills'),
    join(home, '.gemini/skills'), join(home, '.cursor/skills'), join(home, '.copilot/skills'),
    join(home, '.config/opencode/skills')]) {
    if (exists(path) && !roots.has(path)) {
      legacy.set(path, [old, modern, join(home, '.gemini/antigravity-cli/skills')].includes(path) ? preferred : shared);
    }
  }
  // Inspect only our plugin identifier. Never print the contents of client settings.
  const plugins = [];
  const toml = join(codex, 'config.toml');
  if (exists(toml) && /\[plugins\.["'](?:atelier@atelier|skill-shelf@skill-shelf)["']\][^\[]*enabled\s*=\s*true/.test(read(toml))) plugins.push('Codex');
  const preferences = join(claude, 'settings.json');
  if (exists(preferences) && /"(?:atelier@atelier|skill-shelf@skill-shelf)"\s*:\s*true/.test(read(preferences))) plugins.push('Claude Code');
  const locations = new Map();
  const dangling = new Set();
  for (const path of [...roots, ...legacy.keys()]) {
    if (exists(path) && !fs.existsSync(path)) dangling.add(path);
  }
  for (const path of roots) {
    if (dangling.has(path)) continue;
    const key = physical(path);
    if (!key) continue;
    // A previously dangling alias can now resolve before the directory used at install time.
    const current = locations.get(key);
    if (!current || (recordedDirectories.has(path) && !recordedDirectories.has(current.directory))) {
      locations.set(key, { directory: path, legacy: [] });
    }
  }
  for (const path of dangling) {
    if (!locations.has(physical(path))) detected.push('跳过失效的客户端目录链接 ' + path);
  }
  for (const [path, owner] of legacy) {
    if (!dangling.has(path) && !locations.has(physical(path))) locations.get(physical(owner))?.legacy.push(path);
  }
  for (const role of roles) role.skills = locations.get(physical(role.skills))?.directory;
  return { groups: [...locations.values()], detected, plugins, roles };
}
