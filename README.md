# Skill Shelf

挑选自己常用的技能，审核上游变化，让同一台电脑上的智能体共用一个稳定版本。支持 macOS、Windows 和 Linux。

首批收录 **grilling、to-spec、setup-matt-pocock-skills、reframe、sharpen**。内容来自 [Matt Pocock Skills](https://github.com/mattpocock/skills/tree/main/skills) 和 [Cursor pstack](https://github.com/cursor/plugins/tree/main/pstack)。完整需求见 [SPEC.md](SPEC.md)。

## 选一种安装方式

### 在本机共享一份正式版

需要 Git 和 Node.js 20.12 或更高版本，建议 Node.js 22。打开终端，运行下面的命令。Windows 请使用 PowerShell。

```sh
npx --yes --ignore-scripts github:kangweihao0321/skill-shelf install
```

也可以用 Git 获取启动工具，便于安装前审阅。已在开发仓库中时只需最后一条命令。

```sh
git clone https://github.com/kangweihao0321/skill-shelf.git
cd skill-shelf
node bin/skill-shelf.mjs install
```

安装前会列出检测结果、链接目标、要迁移和要跳过的目录。确认后，从 GitHub 主分支独立安装到用户主目录的 `.skill-shelf`。移动启动工具或切换开发分支都不会更改正式版。安装后在新会话中试试 `grilling`。

| 本机位置 | 用途 |
| --- | --- |
| `~/.skill-shelf/skills` | 正式技能。避免直接改动这里的文件 |
| `~/.agents/skills` | Codex、Cursor、Gemini CLI、OpenCode、Copilot 等支持的通用入口 |
| `~/.claude/skills` | Claude Code 的独立入口 |
| `~/.gemini/config/skills` | Antigravity 应用、CLI 和 IDE 的共享入口。旧安装会兼顾 `~/.gemini/antigravity/skills` |
| `~/.local/state/skill-shelf` | 安装记录和迁移前的备份 |
| `~/.local/bin` | 管理命令。Windows 下为 `skill-shelf.cmd` |

`~` 表示用户主目录。工具按命令、配置目录和应用痕迹识别，多个客户端可能共用同一入口。Antigravity 的本地应用和命令行也读取通用入口。若专用入口有其他同名内容，工具会报告冲突。远端会话另行管理。

Windows 优先创建目录软链接，权限受限时尝试目录联接。若终端找不到命令，将用户主目录下的 `.local/bin` 加进 PATH，或直接调用管理入口。

```sh
node "$HOME/.skill-shelf/bin/skill-shelf.mjs" status
```

### 通过原生插件市场安装

同一个客户端选择一种方式，避免重复。插件市场可能建立自己的缓存。两套插件清单使用仓库中同一个 `skills` 目录。

**Codex CLI**

```sh
codex plugin marketplace add kangweihao0321/skill-shelf
codex plugin add skill-shelf@skill-shelf
```

**Claude Code**

```sh
claude plugin marketplace add kangweihao0321/skill-shelf
claude plugin install skill-shelf@skill-shelf
```

原生插件按客户端机制更新或移除。插件模式可能显示命令前缀，例如 Claude Code 中的 `/skill-shelf:grilling`。共享安装使用独立技能名。

## 日常使用

```sh
skill-shelf list
skill-shelf status
skill-shelf update --dry-run
skill-shelf update
skill-shelf uninstall
```

- `list` 在开发仓库中列出工作区内容。在其他目录使用已安装的命令则列出正式版。
- `status` 显示当前版本、工具检测依据、链接、冲突与备份。链接检查通过后，请在相应客户端刷新或新建会话验证实际调用。
- `update` 拉取已合并到主分支的正式版，再检测新装的智能体。若本机正式版有修改，会停止更新并保留现场。
- `uninstall` 只移除仍由工具管理的入口并恢复原目录。如原位置已有其他内容，会保留备份并显示位置。个人开发仓库不会被删除。

## 维护自己的精选列表

在开发仓库安装清单编辑器所需依赖。维护操作写入当前开发仓库，经过 Git 审核后再发布。

```sh
npm ci --ignore-scripts
skill-shelf select
```

还没安装管理命令时，以下示例中的 `skill-shelf` 都可以换成 `node bin/skill-shelf.mjs`。

### 方式一 · 交互选择

按上下键移动，空格勾选或取消，`i` 查看详情，`/` 进入搜索。输入关键词后按回车保留筛选，再按回车预览。`q` 取消。跨来源选中同名项时，预览会显示自动生成的前缀。只保留一项时恢复短名。

### 方式二 · 编辑 [shelf.yaml](shelf.yaml)

在对应来源的 `include` 中加入或移除原名。例如在 `matt` 的列表里新增一行 `- tdd`。清空列表用 `include: []`。手写清单和选择器共用来源、选择和依赖检查。

```sh
skill-shelf sync --dry-run
skill-shelf sync
```

### 直接用命令增删

```sh
skill-shelf search tdd
skill-shelf info matt/tdd
skill-shelf add matt/tdd pstack/tdd
skill-shelf remove pstack/tdd
git status --short
git diff
```

每次操作都会从上游主分支读取快照，完整收录技能及其附件。`shelf.lock.json` 记录来源、原始路径、提交、内容摘要和最终名称。某项上游版本没有变化时，保留上次记录。收录内容变化时自动更新两套插件版本。

- 缺少已知必需依赖时，将相关技能一起选中。依赖识别结合已知规则和相对引用，无法穷尽自然语言里的调用关系。请检查预览和 Git 差异，特别是跨技能调用和改名。
- 发现脚本时先展示用途和相关文件。`--yes` 只接受一般变更，已单独核对本次脚本后才使用 `--approve-scripts`。同步工具不运行所选脚本。文档同样可能要求智能体执行命令。
- 完整 pstack 的部分技能依赖专属子代理和外部工作流，无法独立收录的项目会说明原因。
- 自己的技能放到 `skills/<独立名称>/SKILL.md`，名称与目录保持一致，避免与任何已选来源同名。同步保留这些目录。单独发布个人技能时也要更新两份插件清单中的版本。只提交愿意公开的文件。

## GitHub 审核

每天 UTC 02:23 检查，也可以在 Actions 中手动运行 **Review upstream skills**。仓库需要启用 Issues，并在 Settings → Actions → General 允许 GitHub Actions 创建 PR。工作流只创建或更新待审 PR，合并由维护者决定。

- 已收录内容变化会进入 PR。上游新增项按 `catalog.json` 中的初始名单排重，汇总在候选 Issue。
- 新脚本、依赖缺失或上游异常会暂停本次内容更新，在 Issue 报告检查结果。请在开发仓库手动审核后提交。
- 审核时查看 Files changed。合并后每台电脑分别运行 `skill-shelf update`。长时间不活跃的公开仓库可能需要手动恢复定时任务。

## 检查与许可

```sh
npm ci --ignore-scripts
npm test
```

测试使用临时用户目录和模拟上游。GitHub Actions 在三套系统中运行同一套测试。上游许可分别见 [Matt Pocock](licenses/matt.txt) 和 [Lauren Tan](licenses/pstack.txt)。
