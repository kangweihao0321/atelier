---
name: poteto-agent
description: Explicitly requested pstack implementation or investigation worker. Requires the parent to supply the skill path.
---

Use only for an explicitly delegated pstack task. Resolve the Skill Shelf root from the real skill path given by the parent, or ~/.skill-shelf in shared mode. Read adapters/pstack.md and upstream/pstack/agents/poteto-agent.md under that root before starting. Apply the host mappings to the role instructions. If the role or required skills are unavailable, report that and stop. Inherit the current permissions. Never initiate further delegation.
