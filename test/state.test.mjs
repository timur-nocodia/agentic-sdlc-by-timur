import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initState, listStates, readState, recordAudit, resumeHint, setPhase } from "../lib/state.mjs";

test("durable state: полный цикл фичи с возвратом и эскалацией после 3 кругов", () => {
  const dir = mkdtempSync(join(tmpdir(), "state-"));
  const s0 = initState(dir, { id: "APP-10", kind: "feature", change: "express-shipping" });
  assert.equal(s0.phase, "spec");
  assert.match(resumeHint(s0), /acceptance\.md/);

  setPhase(dir, "APP-10", "tests");
  const sTests = setPhase(dir, "APP-10", "code", { testsCommit: "abc1234", note: "тесты перенесены" });
  assert.equal(sTests.testsCommit, "abc1234");
  assert.equal(sTests.phase, "code");

  // 1-й и 2-й возврат с приёмки — возвращают в code без эскалации
  let s = recordAudit(dir, "APP-10", "RETURN", { note: "нет граничного теста" });
  assert.equal(s.phase, "code");
  assert.equal(s.auditRounds, 1);
  assert.equal(s.escalate, false);

  s = recordAudit(dir, "APP-10", "ВОЗВРАТ");
  assert.equal(s.auditRounds, 2);
  assert.equal(s.escalate, false);

  // 3-й возврат — включает эскалацию
  s = recordAudit(dir, "APP-10", "RETURN");
  assert.equal(s.auditRounds, 3);
  assert.equal(s.escalate, true);
  assert.match(resumeHint(s), /ЭСКАЛАЦИЯ/);

  // После исправления и PASS — переводит в archive и снимает эскалацию
  s = recordAudit(dir, "APP-10", "ПРИНЯТО");
  assert.equal(s.phase, "archive");
  assert.equal(s.escalate, false);
  assert.equal(readState(dir, "APP-10").lastVerdict, "PASS");
});

test("durable state: цикл бага, список задач и защита от неверного id/фазы", () => {
  const dir = mkdtempSync(join(tmpdir(), "state-bug-"));
  const b = initState(dir, { id: "#42", kind: "bug" });
  assert.equal(b.phase, "repro");
  recordAudit(dir, "#42", "PASS");
  assert.equal(readState(dir, "#42").phase, "pr");
  assert.equal(listStates(dir).length, 1);

  assert.throws(() => initState(dir, { id: "../evil" }), /Недопустимый идентификатор/);
  assert.throws(() => setPhase(dir, "#42", "archive"), /Недопустимая фаза/);
});
