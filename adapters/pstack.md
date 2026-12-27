# pstack in Skill Shelf

Use the host's instructions, user permissions and actual tool schema throughout.
The upstream skill uses Cursor names. Apply the mappings below before following it.
A request for help, setup advice, or a preview grants no permission to execute a workflow.

## Find local files

Resolve the real path of the invoked SKILL.md first. The shelf root is two directories above its containing skill directory.
For a shared installation use `~/.skill-shelf`. In a plugin use that installed plugin's root.
Use these paths even when the upstream text names a Cursor installation.

- Resolve a sibling skill to `<root>/skills/<name>/SKILL.md`. Use the final name in `<root>/shelf.lock.json` under `pstack/<name>` if renamed. If absent, report the missing skill and stop that step.
- Resolve the pstack README, docs, agents, assets and automations under `<root>/upstream/pstack/`. Links to skills from those files refer to the shared skills directory above.
- For a worker, pass the real skill path, the root, and `<root>/skills/poteto-mode/worker.md`. Use the two registered roles only for an explicitly authorized delegation. Read the relevant role file if a registered role is unavailable. Do only work permitted to the current session. Label a serial self-check as such, and report unavailable independent checks.
- Never infer permission to run bundled code from installation. Check runtime, network and write requirements first. Run scripts that install dependencies from an isolated working copy of the script directory outside the managed checkout. For shared installs, keep runtime copies, generated files and logs under `~/.local/state/skill-shelf/runtime/`. Keep credentials and transcripts out of generated reports.

## Codex

Use a supported question tool or ask in chat, the host plan tool or a written checklist, and read-only file search for Grep/Glob. The two custom agent roles use TOML. Use only tools, models and effort settings offered in this session. If a role is not exposed, use the instructions above. For setup, read and propose choices in `~/.config/skill-shelf/codex-models.md` only. Load the file when running a playbook that needs model choices. Do not edit Codex settings or global AGENTS.md.

## Claude Code

Use [the upstream adapter](../upstream/pstack/docs/harness/claude-code.md) for tool and model mappings. In shared mode use unprefixed commands and roles. For a marketplace install, substitute the actual plugin name `skill-shelf` for the upstream namespace `pstack`. Resolve paths using the shelf layout above. Read a sibling file directly if model invocation is disabled. Only explicit setup can propose a change to `~/.claude/rules/pstack-models.md`.

## Antigravity

Use slash commands where available, the host's question UI or chat, task list or checklist, and local file/search tools. Use a registered custom agent only if the session supports it. For setup, read and propose choices in `~/.config/skill-shelf/antigravity-models.md`. Load this file before choosing models in a playbook. Never write a Cursor rule on this client.

## Platform limits

For setup, show the proposed file and obtain permission before writing. Inherit the current model if no compatible override is available. Never pass an unsupported model slug or invent a model comparison. Do not request elevated permissions to emulate missing tools. Skip and report unavailable Cursor cloud agents, Automations, Bugbot and transcript APIs. Never activate the Benny templates implicitly. When a skipped step is required for correctness, stop that workflow and explain what is missing. Respect explicit user approval boundaries on publishing, merges, deletion and any external action.
