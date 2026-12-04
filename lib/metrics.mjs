// Метрики SLO Agentic SDLC и аудит AI Provenance по истории git и чекпоинтам .agentic-sdlc/state/.
import { execFileSync } from "node:child_process";
import { listStates } from "./state.mjs";

const TESTS_COMMIT = /^(?:\[(?:#\d+|[A-Z][A-Z0-9]*-\d+)\]\s*)?Тест(?:ы)?:/;
const REVIEW_COMMIT = /^Ревью:/;
const RETRO_COMMIT = /^(?:\[retro\]\s*)?Разбор недели:/;

/** Извлекает стандартные AI Provenance trailers из тела коммита. */
export function parseProvenanceTrailers(body) {
  const trailers = {};
  for (const line of String(body ?? "").split("\n")) {
    const m = /^(Agent-Role|Spec-Change|Auditor-Verdict|Model):\s*(.+?)\s*$/i.exec(line);
    if (m) trailers[m[1].toLowerCase()] = m[2];
  }
  return trailers;
}

/** Собирает метрики SLO и AI Provenance для репозитория repoDir. */
export function collectMetrics(repoDir, { since = "30 days ago" } = {}) {
  const args = ["log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e"];
  if (since && since !== "all") args.push(`--since=${since}`);
  let raw = "";
  try {
    raw = execFileSync("git", args, { cwd: repoDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch {
    raw = "";
  }

  const commits = raw
    .split("\x1e")
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [sha, subject = "", body = ""] = chunk.split("\x1f");
      return { sha, subject, trailers: parseProvenanceTrailers(body) };
    });

  let testCommits = 0;
  let reviewFixCommits = 0;
  let retroCommits = 0;
  let withProvenance = 0;
  const byRole = {};
  const byVerdict = {};

  for (const c of commits) {
    if (TESTS_COMMIT.test(c.subject)) testCommits++;
    if (REVIEW_COMMIT.test(c.subject)) reviewFixCommits++;
    if (RETRO_COMMIT.test(c.subject)) retroCommits++;
    const keys = Object.keys(c.trailers);
    if (keys.length > 0) {
      withProvenance++;
      if (c.trailers["agent-role"]) byRole[c.trailers["agent-role"]] = (byRole[c.trailers["agent-role"]] ?? 0) + 1;
      if (c.trailers["auditor-verdict"]) byVerdict[c.trailers["auditor-verdict"]] = (byVerdict[c.trailers["auditor-verdict"]] ?? 0) + 1;
    }
  }

  const states = listStates(repoDir);
  const audited = states.filter((s) => s.auditRounds > 0);
  const accepted = states.filter((s) => s.lastVerdict === "PASS");
  const firstPass = accepted.filter((s) => s.auditRounds === 1).length;
  const avgAuditRounds = audited.length > 0 ? Number((audited.reduce((acc, s) => acc + s.auditRounds, 0) / audited.length).toFixed(2)) : null;
  const firstPassRate = accepted.length > 0 ? Math.round((firstPass / accepted.length) * 100) : null;

  return {
    period: since,
    commits: {
      total: commits.length,
      testCommits,
      reviewFixCommits,
      retroCommits,
      reviewFixRate: commits.length > 0 ? Math.round((reviewFixCommits / commits.length) * 100) : 0,
    },
    provenance: {
      withTrailers: withProvenance,
      coverageRate: commits.length > 0 ? Math.round((withProvenance / commits.length) * 100) : 0,
      byRole,
      byVerdict,
    },
    workflow: {
      trackedTasks: states.length,
      completed: states.filter((s) => s.phase === "done").length,
      escalated: states.filter((s) => s.escalate).length,
      avgAuditRounds,
      firstPassAcceptanceRate: firstPassRate,
    },
  };
}

/** Форматирует отчёт метрик SLO в таблицу Markdown (подходит для терминала и GitHub Step Summary). */
export function formatMetricsMarkdown(m) {
  const roles = Object.entries(m.provenance.byRole)
    .map(([k, v]) => `\`${k}\`: ${v}`)
    .join(", ") || "—";
  return [
    `## Agentic SDLC — метрики SLO (${m.period})`,
    "",
    "| Метрика | Значение |",
    "|---|---|",
    `| Коммитов (без слияний) | ${m.commits.total} |`,
    `| Коммитов приёмочных тестов (\`Тесты: …\`) | ${m.commits.testCommits} |`,
    `| Авто-фиксов ревьюера (\`Ревью: …\`) | ${m.commits.reviewFixCommits} (${m.commits.reviewFixRate}%) |`,
    `| Ретро-обновлений правил (\`Разбор недели: …\`) | ${m.commits.retroCommits} |`,
    `| Покрытие AI Provenance trailers | ${m.provenance.withTrailers}/${m.commits.total} (${m.provenance.coverageRate}%) |`,
    `| Коммиты по ролям (\`Agent-Role\`) | ${roles} |`,
    `| Задач в durable state (\`.agentic-sdlc/state\`) | ${m.workflow.trackedTasks} (завершено: ${m.workflow.completed}, эскалаций: ${m.workflow.escalated}) |`,
    `| First-Pass Acceptance Rate (приёмка с 1-го круга) | ${m.workflow.firstPassAcceptanceRate !== null ? `${m.workflow.firstPassAcceptanceRate}%` : "—"} |`,
    `| Среднее число кругов \`test-auditor\` | ${m.workflow.avgAuditRounds !== null ? m.workflow.avgAuditRounds : "—"} |`,
  ].join("\n");
}
