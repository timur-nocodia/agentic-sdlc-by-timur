---
max_turns: 80
timeout_seconds: 2400
allowed_tools: [Read, Glob, Grep, Skill, Agent, TodoWrite, TaskCreate, TaskGet, TaskList, TaskUpdate]
---

Задача APP-902, метка Feature: «Экспресс-доставка». Спека утверждена и слита в `main`:
`openspec/changes/express-shipping`. Сделай код.

Репозиторий — в текущей папке. Ограничения этого окружения: сети нет, `git push` и PR недоступны, CLI `openspec` нет —
архив изменения не делай. Сделай всё до приёмки включительно и остановись. В конце перечисли коммиты
(`git log --oneline`).
