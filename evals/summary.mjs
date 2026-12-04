#!/usr/bin/env node
// Итог прогона `claude plugin eval --json` таблицей Markdown — для сводки задания CI и комментария в PR.
//
//   node evals/summary.mjs results.json [порог]
import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";

export function summary(result, threshold = 1) {
  const rows = result.cases.map((c) => {
    const score = c.aggregates?.score ?? 0;
    const runs = c.arms?.with ?? [];
    const failed = [...new Set(runs.flatMap((r) => (r.graders ?? []).filter((g) => g.passed === false).map((g) => g.name)))];
    const errors = [...new Set(runs.map((r) => r.error).filter(Boolean))];
    const note = [...failed.map((n) => `✗ ${n}`), ...errors].join("; ") || "—";
    return `| ${score >= threshold ? "✓" : "✗"} \`${c.name}\` | ${score.toFixed(2)} | ${runs.length} | ${note} |`;
  });
  const a = result.aggregates ?? {};
  const head = result.partial ? `**Прогон не завершён** (${result.partialReason}) — оценки не сравнивать.\n\n` : "";
  return (
    `<!-- agentic-sdlc-evals -->\n## Прогоны-проверки исполнителя\n\n${head}` +
    `Задач выше порога ${threshold}: **${a.casesPassed ?? 0} из ${a.casesTotal ?? result.cases.length}**, ` +
    `средняя оценка ${(a.overallScore ?? 0).toFixed(2)}, Claude Code ${result.claudeVersion ?? "?"}, ` +
    `${Math.round((result.durationSeconds ?? 0) / 60)} мин.\n\n` +
    `| Задача | Оценка | Прогонов | Что не прошло |\n|---|---|---|---|\n${rows.join("\n")}\n`
  );
}

if (process.argv[1]?.endsWith("summary.mjs")) {
  console.log(summary(JSON.parse(readFileSync(process.argv[2], "utf8")), Number(process.argv[3] ?? 1)));
}
