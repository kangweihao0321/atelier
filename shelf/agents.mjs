import { delimiter, dirname, join, resolve } from 'node:path';
import { exists, read } from './common.mjs';

export function discoverAgents(home, isolated = false) {
  const detected = [];
  const shared = join(home, '.agents', 'skills');
  const roots = new Set([shared]);
  const legacy = new Set();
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
    roles.push({ directory: join(codex, 'agents'), format: 'toml' });
  }
  legacy.add(join(codex, 'skills'));
  if (detect('Claude Code 兼容入口', 'claude', [claude, ...app('Claude')], join(claude, 'skills'))) {
    roles.push({ directory: join(claude, 'agents'), format: 'md' });
  }
  detect('Cursor', 'cursor-agent', ['.cursor', ...app('Cursor')]);
  detect('Gemini CLI', 'gemini', ['.gemini/settings.json']);
  detect('OpenCode', 'opencode', ['.config/opencode']);
  detect('GitHub Copilot', 'copilot', ['.copilot']);
  detect('VS Code（按所用智能体加载）', 'code', ['.vscode', ...app('Visual Studio Code')]);
  detect('Cline', 'cline', ['.cline']);
  detect('Amp', 'amp', ['.config/amp']);
  detect('Pi', 'pi', ['.pi/agent']);
  detect('Windsurf', 'windsurf', ['.codeium/windsurf'], join(home, '.codeium/windsurf/skills'));
  if (detect('Antigravity App / CLI', 'agy', ['.gemini/antigravity-cli', '.gemini/config'])) {
    roles.push({ directory: join(home, '.gemini/config/agents'), format: 'md' });
  }
  const modern = join(home, '.gemini/config/skills');
  const old = join(home, '.gemini/antigravity/skills');
  const preferred = exists(join(home, '.gemini/config/.migrated')) || !exists(dirname(old)) ? modern : old;
  detect('Antigravity IDE 兼容入口', 'antigravity',
    ['.gemini/config', '.gemini/antigravity', '.gemini/antigravity-cli', ...app('Antigravity')], preferred);
  for (const path of [old, modern, join(home, '.gemini/antigravity-cli/skills'),
    join(home, '.gemini/skills'), join(home, '.cursor/skills'), join(home, '.copilot/skills'),
    join(home, '.config/opencode/skills')]) {
    if (exists(path) && !roots.has(path)) legacy.add(path);
  }
  // Inspect only our plugin identifier. Never print the contents of client settings.
  const plugins = [];
  const toml = join(codex, 'config.toml');
  if (exists(toml) && /\[plugins\.["']skill-shelf@skill-shelf["']\][^\[]*enabled\s*=\s*true/.test(read(toml))) plugins.push('Codex');
  const preferences = join(claude, 'settings.json');
  if (exists(preferences) && /"skill-shelf@skill-shelf"\s*:\s*true/.test(read(preferences))) plugins.push('Claude Code');
  return { roots: [...roots], legacy: [...legacy], detected, plugins, roles };
}
