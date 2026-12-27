#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { check, findRepo } from '../shelf/common.mjs';
import { install } from '../shelf/install.mjs';

const help = `Skill Shelf · 精选技能管理

在开发仓库中运行
  select                   交互式勾选、预览并同步
  list                     查看收录内容、来源和版本
  search [关键词]          搜索上游技能
  info 来源/原名           查看依赖、脚本与用途
  add 来源/原名 ...        新增并同步
  remove 来源/原名 ...     移除并同步
  sync                     按 shelf.yaml 同步

在任意目录运行
  install                  安装独立共享版，迁移相同内容
  status                   查看版本、入口、冲突和备份
  update                   更新共享版并重新检测
  uninstall                移除共享版并恢复备份

  --dry-run                只预览
  --adopt-links            仅 update 可用，接管已指向正式版但记录缺失的链接
  --yes, -y                接受常规变更，不含脚本授权
  --approve-scripts 摘要    逐项提供本次预览生成的授权摘要，可重复
  --help, -h               查看帮助`;

async function main() {
  const { values, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      yes: { type: 'boolean', short: 'y' },
      'dry-run': { type: 'boolean' },
      'adopt-links': { type: 'boolean' },
      'approve-scripts': { type: 'string', multiple: true },
      inventory: { type: 'string' },
      mirrors: { type: 'string' },
      home: { type: 'string' },
      from: { type: 'string' }
    }
  });
  if (values.help || !command) return console.log(help);
  check(!values['adopt-links'] || command === 'update', '--adopt-links 仅适用于 update');
  const options = {
    ...values, dryRun: values['dry-run'], approveScripts: values['approve-scripts'],
    adoptLinks: values['adopt-links'],
    mirrors: values.mirrors && resolve(values.mirrors),
    from: values.from && resolve(values.from)
  };
  if (['install', 'update', 'uninstall', 'status'].includes(command)) {
    check(!args.length, '多余参数 ' + args.join(' '));
    return install(command, options);
  }
  const root = findRepo(process.cwd());
  const { listSkills, manage } = await import('../shelf/sync.mjs');
  if (command === 'list') return listSkills(root || dirname(dirname(fileURLToPath(import.meta.url))));
  check(['select', 'search', 'info', 'add', 'remove', 'sync'].includes(command), '未知命令。请查看 skill-shelf --help');
  check(root && root !== join(homedir(), '.skill-shelf'), '请在独立开发仓库执行，并先运行 npm ci --ignore-scripts');
  return manage(root, command, args, options);
}

main().catch(error => {
  console.error('Skill Shelf · ' + error.message);
  process.exitCode = 1;
});
