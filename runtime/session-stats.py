#!/usr/bin/env python3
"""Сводка по JSONL-логам сессий агента: модели, вызовы навыков и субагентов, ходы, время.
Запуск: python3 runtime/session-stats.py [путь/к/логам] [APP-12 …]
Показывает, соблюдается ли процесс конвейера на деле: вызывается ли sdlc-flow, есть ли test-author,
implementer и test-auditor, на каких моделях."""
import collections, glob, json, os, sys

root = os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else "~/.cyrus/logs")
only = set(sys.argv[2:])
print("| Задача | Сессия | Начало | Ходов | Мин | Модели (ответов) | Навыки | Субагенты |")
print("|---|---|---|---|---|---|---|---|")
for f in sorted(glob.glob(f"{root}/*/session-[0-9a-f]*.jsonl"), key=os.path.getmtime):
    issue = os.path.basename(os.path.dirname(f))
    if only and issue not in only:
        continue
    models, skills, agents = collections.Counter(), collections.Counter(), collections.Counter()
    result, started = {}, ""
    for line in open(f, encoding="utf8"):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        m = e.get("message")
        if e.get("type") == "session-metadata":
            started = e.get("startedAt", "")[:16]
        if not isinstance(m, dict):
            continue
        if m.get("type") == "result":
            result = m
        body = m.get("message")
        if isinstance(body, dict):
            if body.get("model") and m.get("type") == "assistant":
                models[body["model"].replace("claude-", "")] += 1
            for c in body.get("content") or []:
                if isinstance(c, dict) and c.get("type") == "tool_use":
                    if c["name"] == "Skill":
                        skills[c["input"].get("skill", "?")] += 1
                    if c["name"] in ("Task", "Agent"):
                        agents[c["input"].get("subagent_type", "?")] += 1
    fmt = lambda c: ", ".join(f"{k}×{v}" for k, v in c.most_common()) or "—"
    print(f"| {issue} | {os.path.basename(f)[8:16]} | {started} | {result.get('num_turns', '…')} | "
          f"{round(result.get('duration_ms', 0) / 60000, 1) if result else '…'} | {fmt(models)} | {fmt(skills)} | {fmt(agents)} |")
