import { json } from './common.mjs';

export const defaultLayout = json(new URL('./install-layout.json', import.meta.url));
export const { roles } = defaultLayout;
export const pluginRoles = Object.entries(roles).map(([name, owner]) => ({
  name, owner: 'pstack/' + owner,
  active: 'agents/' + name + '.md',
  inactive: 'adapters/inactive-roles/' + name + '.md'
}));
export const rolePaths = pluginRoles.flatMap(role => [role.active, role.inactive]);
export const bundlePath = 'upstream/pstack';
export const bundleLock = bundlePath + '.lock.json';
export const adapterPath = 'adapters/pstack.md';

export const bundleFiles = [
  'README.md', 'LICENSE', 'plugin.json', '.cursor-plugin/plugin.json',
  ...Object.keys(roles).map(name => 'agents/' + name + '.md'),
  'docs/guide/README.md', 'docs/harness/claude-code.md',
  'automations/benny/README.md', 'assets/logo.png'
];

export const isOfficialPstack = source =>
  source?.repository === 'cursor/plugins' && source.path === 'pstack/skills';

const bundleOnly = {
  'poteto-mode': '依赖 poteto-agent、角色配置与整套工作流',
  'no-comments': '依赖 comment-sicko 子代理',
  'poteto-help': '依赖整套 pstack、上层 README 和指南',
  'setup-pstack': '依赖客户端模型配置及整套工作流'
};

export const adapters = {
  'arena': '并行委派与多模型评判',
  'automate-me': '会话历史',
  'create-verification-skill': '客户端验证工具',
  'figure-it-out': '任务计划与委派',
  'how': '调查子代理',
  'ketchup': '当前会话历史',
  'maintain-verification-skill': '客户端验证工具',
  'no-comments': '审查子代理',
  'no-prose': '审查子代理',
  'poteto-help': '本地配套指南',
  'poteto-mode': '工作流、模型与子代理',
  'principle-build-the-lever': '客户端工具',
  'principle-guard-the-context-window': '子代理委派',
  'recall': '会话历史',
  'reflect': '会话历史与技能目录',
  'setup-pstack': '客户端支持的模型与规则文件',
  'show-me-your-work': '决策记录与会话历史',
  'swarm': '多工作区委派'
};

export function needsBundle(sources, selected) {
  return isOfficialPstack(sources.pstack) &&
    Object.keys(adapters).some(name => selected.has('pstack/' + name));
}

const workflowRules = {
  'poteto-mode': { requiredIfReferenced: ['unslop'], titlePrefix: 'principle-' },
  'poteto-help': { directory: true },
  teach: { required: ['how', 'why'] },
  'typescript-best-practices': { required: ['principle-type-system-discipline'] }
};

const scriptNotes = {
  'poteto-mode': '工作流调用时检查工作树、读取 PR 和会话记录，可能联网并用 Bun 安装依赖。',
  'show-me-your-work': '运行 log.sh 时创建或追加决策记录文件。',
  'statechart': '验证模型和绘图时可能联网安装 Java、TLC 或 Lean，加载指定的 JavaScript 文件。'
};

export function pstackRules(name, bundled) {
  const capabilities = [];
  if (Object.hasOwn(adapters, name)) capabilities.push(adapters[name]);
  for (const [role, owner] of Object.entries(roles)) {
    if (owner === name) capabilities.push('子代理 ' + role);
  }
  return {
    ...Object.hasOwn(workflowRules, name) && workflowRules[name],
    capabilities,
    unsupported: !bundled && Object.hasOwn(bundleOnly, name) ? bundleOnly[name] : null,
    risk: Object.hasOwn(scriptNotes, name) ? scriptNotes[name] : null
  };
}
