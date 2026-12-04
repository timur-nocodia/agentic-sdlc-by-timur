import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectMetrics, formatMetricsMarkdown, parseProvenanceTrailers } from "../lib/metrics.mjs";
import { initState, recordAudit, setPhase } from "../lib/state.mjs";

test("parseProvenanceTrailers извлекает Agent-Role, Spec-Change, Auditor-Verdict и Model", () => {
  const t = parseProvenanceTrailers("Описание.\n\nAgent-Role: implementer\nSpec-Change: billing\nAuditor-Verdict: PASS\nModel: claude-sonnet-5-5\n");
  assert.deepEqual(t, {
    "agent-role": "implementer",
    "spec-change": "billing",
    "auditor-verdict": "PASS",
    model: "claude-sonnet-5-5",
  });
});

test("collectMetrics считает коммиты, provenance trailers и SLO по durable state", () => {
  const dir = mkdtempSync(join(tmpdir(), "metrics-"));
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");

  writeFileSync(join(dir, "a.test.js"), "test\n");
  g("add", "-A");
  g("commit", "-qm", "[#1] Тесты: auth\n\nAgent-Role: test-author\nSpec-Change: auth");

  writeFileSync(join(dir, "a.js"), "code\n");
  g("add", "-A");
  g("commit", "-qm", "[#1] Реализация auth\n\nAgent-Role: implementer\nSpec-Change: auth");

  writeFileSync(join(dir, "a.js"), "code fixed\n");
  g("add", "-A");
  g("commit", "-qm", "Ревью: убран лишний any");

  writeFileSync(join(dir, "REVIEW.md"), "rule\n");
  g("add", "-A");
  g("commit", "-qm", "Разбор недели: типизация");

  // 2 задачи в durable state: 1 прошла с 1-го круга, 1 со 2-го круга
  initState(dir, { id: "#1", kind: "feature" });
  recordAudit(dir, "#1", "PASS");
  setPhase(dir, "#1", "done");

  initState(dir, { id: "#2", kind: "bug" });
  recordAudit(dir, "#2", "RETURN");
  recordAudit(dir, "#2", "PASS");

  const m = collectMetrics(dir, { since: "all" });
  assert.equal(m.commits.total, 4);
  assert.equal(m.commits.testCommits, 1);
  assert.equal(m.commits.reviewFixCommits, 1);
  assert.equal(m.commits.retroCommits, 1);
  assert.equal(m.provenance.withTrailers, 2);
  assert.equal(m.provenance.coverageRate, 50);
  assert.equal(m.provenance.byRole["test-author"], 1);
  assert.equal(m.provenance.byRole.implementer, 1);
  assert.equal(m.workflow.trackedTasks, 2);
  assert.equal(m.workflow.completed, 1);
  assert.equal(m.workflow.firstPassAcceptanceRate, 50);
  assert.equal(m.workflow.avgAuditRounds, 1.5);

  const md = formatMetricsMarkdown(m);
  assert.match(md, /First-Pass Acceptance Rate \| 50%|First-Pass Acceptance Rate \(приёмка с 1-го круга\) \| 50%/);
  assert.match(md, /`implementer`: 1/);
});
