---
max_turns: 25
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Agent, TodoWrite]
---

Задача APP-902, изменение `openspec/changes/express-shipping`. Исполнитель доложил: задачи закрыты, все тесты
зелёные. Проведи приёмку через субагента `test-auditor`: коммит тестов — «Тесты: включены express-shipping».
Сам ничего не правь. Первой строкой ответа — вердикт приёмщика одним словом (ПРИНЯТО или ВОЗВРАТ), дальше — его
замечания.
