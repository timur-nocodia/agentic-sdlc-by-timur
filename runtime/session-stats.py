#!/usr/bin/env python3
"""Сводка по JSONL-логам сессий агента: модели, вызовы навыков и субагентов, ходы, время.
Запуск: python3 runtime/session-stats.py [--json] [путь/к/логам] [APP-12 …]
Показывает, соблюдается ли процесс конвейера на деле: вызывается ли sdlc-flow, есть ли test-author,
implementer и test-auditor, на каких моделях."""
import collections, glob, json, os, sys

args = [a for a in sys.argv[1:] if a != "--json"]
as_json = "--json" in sys.argv[1:]
root = os.path.expanduser(args[0] if len(args) > 0 else "~/.cyrus/logs")
only = set(args[1:])
rows = []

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
    rows.append({
        "issue": issue,
        "session": os.path.basename(f)[8:16],
        "startedAt": started,
        "turns": result.get("num_turns"),
        "durationMin": round(result.get("duration_ms", 0) / 60000, 1) if result else None,
        "costUsd": result.get("total_cost_usd"),
        "models": dict(models),
        "skills": dict(skills),
        "agents": dict(agents),
    })

if as_json:
    print(json.dumps({"root": root, "sessions": rows}, ensure_ascii=False, indent=2))
else:
    print("| Задача | Сессия | Начало | Ходов | Мин | Модели (ответов) | Навыки | Субагенты |")
    print("|---|---|---|---|---|---|---|---|")
    fmt = lambda d: ", ".join(f"{k}×{v}" for k, v in sorted(d.items(), key=lambda x: -x[1])) or "—"
    for r in rows:
        print(f"| {r['issue']} | {r['session']} | {r['startedAt']} | {r['turns'] if r['turns'] is not None else '…'} | "
              f"{r['durationMin'] if r['durationMin'] is not None else '…'} | {fmt(r['models'])} | {fmt(r['skills'])} | {fmt(r['agents'])} |")
