# Atelier

挑选自己常用的技能，审核上游变化，让同一台电脑上的智能体共用一个稳定版本。支持 macOS、Windows 和 Linux。

第一阶段收录 [Cursor pstack](https://github.com/cursor/plugins/tree/main/pstack) 0.15.51 的 **60 个技能** 和 [Matt Pocock](https://github.com/mattpocock/skills/tree/main/skills) 的 **grilling、to-spec、setup-matt-pocock-skills**。完整需求见 [SPEC.md](SPEC.md)。

## 第一次试用

已安装 Atelier 时，运行 `atelier update`。首次安装见下方的[安装方式](#选一种安装方式)。

从 `skill-shelf` 共享版升级时，先关闭旧版更新任务，用新版启动器执行一次迁移。也可以在新版开发仓库执行 `node bin/atelier.mjs update`。加上 `--dry-run` 可先检查安装计划。

```sh
npx --yes --ignore-scripts github:kangweihao0321/atelier#main update
```

确认后，技能和角色入口会切换到 `~/.atelier`。备份和报告保留在 `~/.local/state/atelier`，已有的模型配置移到 `~/.config/atelier`。使用 `atelier status` 查看结果。若早期备份没有摘要，请先核对内容，首次升级只能记录当前内容。

如果用的是原生插件，请先在相应客户端卸载旧插件并移除旧市场，再按下方说明安装 `atelier@atelier`。

更新后打开新会话。

1. 先试 `in-your-own-words`，请它复述一个你想解决的问题。Codex 用 `$in-your-own-words`，Claude Code 或 Antigravity 可在命令菜单找 `/in-your-own-words`。
2. 再用 `poteto-help` 问“怎样看懂一个陌生项目？只解释，不执行”。配套的 [pstack 指南](upstream/pstack/docs/guide/README.md) 随正式版提供。
3. 需要完整工作流时明确调用 `poteto-mode`，先从只读调查开始。默认沿用客户端可用的模型。如需自行配置，单独调用 `setup-pstack` 并审阅拟写入的规则。
4. 用 Matt 的 `grilling` 逐题讨论，再用 `to-spec` 整理规格。

## 整包内容与限制

- 63 个共享技能只放在 [skills](skills/)。[upstream/pstack](upstream/pstack/) 保留其余上游文件，包含两个角色原文和 Benny 的三个专用技能。Benny 不出现在全局技能目录，也不启用自动化。上游 README 和指南中指向 `skills/` 的链接请从仓库根目录查找。
- [客户端适配说明](adapters/pstack.md) 由本仓库维护。同步时给涉及客户端工具的入口加入适配说明链接，并调整帮助页的配套路径。`atelier.lock.json` 分别记录上游原始内容和发布内容的摘要，`upstream/pstack.lock.json` 记录配套内容。
- 共享安装接入 [Codex 角色](https://developers.openai.com/codex/subagents/)、[Claude Code 角色](https://code.claude.com/docs/en/sub-agents)和 [Antigravity 角色](https://antigravity.google/docs/subagents/)。两个角色为 `poteto-agent` 和 `comment-sicko`。文件入口分别位于 `~/.codex/agents`、`~/.claude/agents` 和 `~/.gemini/config/agents`。已有同名文件会保留并提示。Windows 的角色文件用同卷硬链接，技能目录仍用软链接或目录联接。
- 客户端的模型、并发、历史访问和工具支持不同。不具备独立复核能力时须说明限制。Cursor 的云端自动化、Bugbot 和云代理不会由本项目提供。部分技能只能手动调用，菜单数量也可能受客户端限制。
- 本版审核了三组脚本。安装、同步和测试不运行它们。调用 `poteto-mode` 的辅助工具可能读取工作树、PR 和会话，用 Bun 下载依赖。`show-me-your-work` 可向指定路径写入日志。`statechart` 可运行模型和脚本、写入缓存、下载验证工具。确认执行前先检查输入、路径和网络需求。有依赖安装需求时，在正式目录之外使用隔离的脚本工作副本，避免本机更新被生成的文件阻止。

## 选一种安装方式

### 在本机共享一份正式版

需要 Git 和 Node.js 20.12 或更高版本，建议 Node.js 22。打开终端，运行下面的命令。Windows 请使用 PowerShell。

```sh
npx --yes --ignore-scripts github:kangweihao0321/atelier install
```

也可以用 Git 获取启动工具，便于安装前审阅。已在开发仓库中时只需最后一条命令。

```sh
git clone https://github.com/kangweihao0321/atelier.git
cd atelier
node bin/atelier.mjs install
```

安装前会列出检测结果、链接目标、要迁移和要跳过的目录。确认后，从 GitHub 主分支独立安装到用户主目录的 `.atelier`。移动启动工具或切换开发分支都不会更改正式版。安装后在新会话中试试 `grilling`。

| 本机位置 | 用途 |
| --- | --- |
| `~/.atelier/skills` | 正式技能。避免直接改动这里的文件 |
| `~/.agents/skills` | Codex、Cursor、Gemini CLI、OpenCode、Copilot 等支持的通用入口 |
| `~/.claude/skills` | Claude Code 的独立入口 |
| `~/.gemini/config/skills` | Antigravity 应用、CLI 和 IDE 的共享入口。旧安装会兼顾 `~/.gemini/antigravity/skills` |
| `~/.local/state/atelier` | 安装记录和迁移前的备份 |
| `~/.local/bin` | 管理命令。Windows 下为 `atelier.cmd` |

`~` 表示用户主目录。工具按命令、配置目录和应用痕迹识别，多个客户端可能共用同一入口。Antigravity 的本地应用和命令行也读取通用入口。若专用入口有其他同名内容，工具会报告冲突。远端会话另行管理。

Windows 优先创建目录软链接，权限受限时尝试目录联接。若终端找不到命令，将用户主目录下的 `.local/bin` 加进 PATH，或直接调用管理入口。

```sh
node "$HOME/.atelier/bin/atelier.mjs" status
```

### 通过原生插件市场安装

同一个客户端选择一种方式，避免重复。插件市场可能建立自己的缓存。两套插件清单使用仓库中同一个 `skills` 目录。

**Codex CLI**

```sh
codex plugin marketplace add kangweihao0321/atelier
codex plugin add atelier@atelier
```

**Claude Code**

```sh
claude plugin marketplace add kangweihao0321/atelier
claude plugin install atelier@atelier
```

原生插件按客户端机制更新或移除。插件模式可能显示命令前缀，例如 Claude Code 中的 `/atelier:grilling`。共享安装使用独立技能名。

## 日常使用

```sh
atelier list
atelier status
atelier update --dry-run
atelier update
atelier uninstall
```

- `list` 在开发仓库中列出工作区内容。在其他目录使用已安装的命令则列出正式版。
- `status` 按正式版规则重算应有入口，检查版本、链接、冲突和备份。一个客户端有同名内容时，只跳过受影响的入口，共用该目录的客户端一起受影响。链接检查通过后，请在相应客户端刷新或新建会话验证实际调用。
- `update` 拉取已合并到主分支的正式版，再检测新装的智能体。同版本且入口完整时保留原目录和安装记录。新增客户端或入口缺失时只调整相关入口和记录。若正式版或备份有异常，停止更新并保留现场。系统生成的 `.DS_Store`、`Thumbs.db` 和 `desktop.ini` 可忽略，个人日志和其他额外文件会阻止替换。运行缓存请放到 `~/.local/state/atelier/runtime/`。
- `uninstall` 只移除仍由工具管理的入口并恢复原目录。如原位置被占用、备份缺失或内容与摘要不符，命令会报告待恢复项目，保留受影响的备份和管理入口，并以非零状态退出。先用 `atelier status` 核对路径，妥善保留个人内容并恢复原备份后，重新运行 `atelier uninstall`。个人开发仓库不会被删除。

若状态检查提示某个链接已指向正式目录，但安装记录缺失，先运行 `atelier update --adopt-links --dry-run`。确认愿意交给共享版管理后，执行 `atelier update --adopt-links`。以后卸载会删除这些托管入口。指向其他位置的链接和个人目录不适用此操作。

如果安装意外中断，等原进程退出后重试原命令。若命令入口已无法启动，从最新开发仓库执行 `node bin/atelier.mjs update`，首次安装中断则改用 `install`。工具会根据安装记录恢复文件，再开始新任务。遇到路径被占用时，按提示核对原件与备份，保留 `~/.atelier.installing/` 中的恢复记录。

## 维护自己的精选列表

在开发仓库安装清单编辑器所需依赖。维护操作写入当前开发仓库，经过 Git 审核后再发布。

```sh
npm ci --ignore-scripts
atelier select
```

还没安装管理命令时，以下示例中的 `atelier` 都可以换成 `node bin/atelier.mjs`。

### 方式一 · 交互选择

按上下键移动，空格勾选或取消，`i` 查看详情，`/` 进入搜索。输入关键词后按回车保留筛选，再按回车预览。`q` 取消。跨来源选中同名项时，预览会显示自动生成的前缀。只保留一项时恢复短名。原来源的依赖缺失时会显示未收录提示，不会把调用交给另一来源的同名技能。已选技能若从上游消失，列表和预览会标出“上游缺失”，你可以保留本地已审核版或明确移除。完整同步会要求先处理缺失项。

### 方式二 · 编辑 [atelier.yaml](atelier.yaml)

`mode: all` 读取 [catalog.json](catalog.json) 里该来源已审核的名称，从中减去 `exclude`。要移除 pstack 某一项，在 `exclude` 里写它的原名，或用 `atelier remove pstack/ketchup-video`。选择器和 `add` 也能显式接受新候选。只发现新项目时不会自动收录。

`mode: select` 在对应来源的 `include` 中加入或移除原名。例如在 `matt` 的列表里新增一行 `- tdd`。清空列表用 `include: []`。手写清单和选择器共用来源、选择和依赖检查。

```sh
atelier sync --dry-run
atelier sync
```

### 直接用命令增删

```sh
atelier search tdd
atelier info matt/tdd
atelier add matt/tdd pstack/tdd
atelier remove pstack/tdd
git status --short
git diff
```

`add`、`remove` 和 `select` 只调整收录范围，保留项继续使用已审核的版本。单纯移除可以离线完成。想跟进上游主分支时，单独运行 `atelier sync --dry-run` 预览，再运行 `atelier sync`。同一开发目录一次只允许一项写入，预览期间若文件变化会停止。若提示回退时保留了恢复材料，先核对提示中的 `.atelier-rollback-*` 目录。其中 `incoming/` 保存替换后发生变化的内容。将整个恢复目录移到独立位置，确认新笔记和原文件都在，再重新预览。

`--dry-run` 在系统临时目录准备预览，不改写开发仓库。确认时只应用展示过的变更。预览以后如果有文件变动，重新运行预览核对差异。

`atelier.lock.json` 记录来源、原始路径、提交、内容摘要和最终名称。某项上游版本没有变化时，保留上次记录。收录内容变化时自动更新两套插件版本。

- 缺少必需依赖时，将相关技能一起选中。改名时会同步调整明确的同来源命令和技能链接。代码块和普通正文保留原文。看到“引用待核对”时，按文件名和行号检查对应内容。自然语言中的调用仍需要人工判断。
- 移除时会列出受影响的工作流和角色。帮助目录标明未收录的技能，相关工作流提示跳过缺失步骤。重新收录后引用恢复。重名项加来源前缀，冲突解除后恢复短名。配套指南保留原文，调用时按锁文件查找对应名称。
- 只改选择时，预览会列出 `atelier.yaml` 的字段和增删项，登记新候选时还会显示 `catalog.json` 的变化。配置单独变化不会提升插件版本。
- 新脚本或脚本变化需逐项审核。预览会列出用途、来源提交、文件和摘要。交互终端中逐项回答。`--yes` 只接受常规变更。非交互执行时，先用同一命令加 `--dry-run`，核对后去掉 `--dry-run`，为每个批准项附上预览生成的 `--approve-scripts <摘要>`。来源提交或内容变化后须重新核对。不要自动复制批准参数。收录和安装都不执行上游脚本。
- 官方 pstack 可以用 `all` 加排除项，也可以用 `select` 逐项收录。只要选中需要[客户端适配](atelier/pstack-rules.mjs)的技能，就随附配套资源。最后一个需要适配的技能移除后，配套目录和对应锁文件也会撤下。
- `poteto-mode` 对应 `poteto-agent`，`no-comments` 对应 `comment-sicko`。停用时，角色说明从 `agents/` 移至 `adapters/inactive-roles/`，重新收录时移回。提交前检查两处变化。共享安装和原生插件更新后再刷新会话。
- 自己的技能放到 `skills/<独立名称>/SKILL.md`，名称与目录保持一致，避免与任何已选来源同名。同步保留这些目录。单独发布个人技能时也要更新两份插件清单中的版本。只提交愿意公开的文件。

## GitHub 审核

每天 UTC 02:23 检查，也可以在 Actions 中手动运行 **Review upstream skills**。仓库需要启用 Issues，并在 Settings → Actions → General 允许 GitHub Actions 创建 PR。工作流只创建或更新待审 PR，合并由维护者决定。

- 已收录内容变化会进入 PR。推送后建单失败时，下次任务会核实远端分支并补建。上游撤回时关闭失效的自动 PR。若发现人工提交、说明被手改或旧版 PR 缺少可验证的正文摘要，任务会保留现场，等待维护者审核。上游新增项按 `catalog.json` 中的初始名单排重，汇总在候选 Issue。
- 新脚本、依赖缺失或上游异常会暂停本次内容更新，在 Issue 报告检查结果。请在开发仓库手动审核后提交。
- 审核时查看 Files changed。合并后每台电脑分别运行 `atelier update`。长时间不活跃的公开仓库可能需要手动恢复定时任务。

## 检查与许可

```sh
npm ci --ignore-scripts
npm test
```

测试使用临时用户目录和模拟上游。GitHub Actions 在三套系统中运行同一套测试。上游许可分别见 [Matt Pocock](licenses/matt.txt) 和 [Lauren Tan](licenses/pstack.txt)。
