import { test } from "node:test";
import assert from "node:assert/strict";
import { approvedTests, gates, isAcceptance, isSpecPr, scenarios, uncovered } from "../template/.github/scripts/check-acceptance.mjs";

const SPEC = "### Requirement: X\n#### Scenario: Карточка перешла на согласование\n- WHEN …\n#### Scenario: Linear недоступен\n";
const T1 = "test('Сценарий: карточка перешла на  согласование', () => {})";
const T2 = "test('Сценарий: «Linear недоступен»', () => {})";
const MD = `# Приёмочные тесты\n\n### \`src/card.acceptance.test.ts\`\n\n\`\`\`ts\n${T1}\n${T2}\n\`\`\`\n`;

function pr({ files, before = {}, after = {}, commits = [], changes = [], testFiles = {} }) {
  return gates({ files, commits, before: (f) => before[f] ?? "", after: (f) => after[f] ?? "", changes, testFiles });
}

test("сценарии из spec.md, тесты из acceptance.md, покрытие по названию без учёта регистра, кавычек и пробелов", () => {
  assert.deepEqual(scenarios([SPEC]), ["Карточка перешла на согласование", "Linear недоступен"]);
  assert.deepEqual(approvedTests(MD), [{ path: "src/card.acceptance.test.ts", content: `${T1}\n${T2}` }]);
  assert.deepEqual(uncovered(scenarios([SPEC]), [T1, T2]), []);
  assert.deepEqual(uncovered(scenarios([SPEC]), [T2]), ["Карточка перешла на согласование"]);
});

test("PR со спекой: тесты в acceptance.md обязательны и покрывают каждый сценарий", () => {
  const files = ["openspec/changes/card/proposal.md", "openspec/changes/card/specs/a/spec.md", "openspec/changes/card/acceptance.md"];
  assert.ok(isSpecPr(files));
  const commits = [{ sha: "a".repeat(40), subject: "[APP-11] Тесты: card", files: ["openspec/changes/card/acceptance.md"] }];
  assert.deepEqual(pr({ files, commits, changes: [{ name: "card", specs: [SPEC], acceptance: MD }] }), []);
  assert.match(pr({ files, changes: [{ name: "card", specs: [SPEC], acceptance: "" }] }).join("\n"), /нет приёмочных тестов/);
  const partial = MD.replace(T1, "test('другое')");
  assert.match(pr({ files, commits, changes: [{ name: "card", specs: [SPEC], acceptance: partial }] }).join("\n"), /Карточка перешла на согласование/);
});

test("PR с кодом: файлы тестов совпадают с утверждёнными, иначе — красный", () => {
  const files = ["src/card.ts", "src/card.acceptance.test.ts", "openspec/changes/archive/2026-10-07-card/acceptance.md"];
  const commits = [{ sha: "b".repeat(40), subject: "Тесты: включены card", files: ["src/card.acceptance.test.ts"] }, { sha: "c".repeat(40), subject: "Код", files: ["src/card.ts"] }];
  const change = { name: "card", specs: [SPEC], acceptance: MD };
  assert.deepEqual(pr({ files, commits, changes: [change], testFiles: { "src/card.acceptance.test.ts": `${T1}\n${T2}\n` } }), []);
  const weakened = pr({ files, commits, changes: [change], testFiles: { "src/card.acceptance.test.ts": `${T1}\ntest('Сценарий: Linear недоступен', () => {}) // ослаблен` } });
  assert.match(weakened.join("\n"), /не совпадает с утверждённым/);
  assert.match(pr({ files, commits, changes: [change], testFiles: {} }).join("\n"), /не перенесён в файл/);
});

test("приёмочные тесты меняют только коммиты «Тесты:», и в них только тесты", () => {
  const files = ["src/card.ts", "src/card.acceptance.test.ts"];
  assert.match(pr({ files, commits: [{ sha: "d".repeat(40), subject: "Код и правка теста", files }] }).join("\n"), /не коммит «Тесты: …»/);
  assert.match(pr({ files, commits: [{ sha: "e".repeat(40), subject: "Тесты: card", files }] }).join("\n"), /есть не тесты — src\/card\.ts/);
});

test("никакой PR не отключает и не сужает тесты", () => {
  const files = ["src/a.test.ts", "tests/test_b.py"];
  const out = pr({
    files,
    before: { "src/a.test.ts": "it('x')", "tests/test_b.py": "def test_x(): pass" },
    after: { "src/a.test.ts": "it.only('x')", "tests/test_b.py": "@pytest.mark.skip\ndef test_x(): pass" },
  });
  assert.equal(out.length, 2);
  assert.match(out[0], /\.only/);
  assert.match(out[1], /отключены/);
});

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("../template/.github/scripts/check-acceptance.mjs", import.meta.url).pathname;

/** Настоящий репозиторий: main, ветка с коммитом тестов и коммитом кода. */
function repo({ codeBeforeTests = false }) {
  const dir = mkdtempSync(join(tmpdir(), "acc-"));
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/sum.mjs"), codeBeforeTests ? "export const sum = (a, b) => a + b;\n" : "export const sum = () => 0;\n");
  g("add", "-A");
  g("commit", "-qm", "база");
  g("checkout", "-qb", "feature");
  writeFileSync(
    join(dir, "src/sum.acceptance.test.mjs"),
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\ntest('Сценарий: сумма двух чисел', () => assert.equal(sum(2, 3), 5));\n",
  );
  g("add", "-A");
  g("commit", "-qm", "[APP-1] Тесты: сумма");
  writeFileSync(join(dir, "src/sum.mjs"), "export const sum = (a, b) => a + b;\n// код\n");
  g("add", "-A");
  g("commit", "-qm", "[APP-1] Код: сумма");
  return dir;
}

// NODE_TEST_CONTEXT убираем: иначе вложенный node --test решит, что его запустили из теста, и ничего не прогонит.
const { NODE_TEST_CONTEXT, ...cleanEnv } = process.env;
const runScript = (dir, ...args) => spawnSync("node", [SCRIPT, "main", ...args], { cwd: dir, encoding: "utf8", env: { ...cleanEnv, ACCEPTANCE_CMD: "node --test" } });

test("красный → зелёный на настоящем репозитории: тест падал до кода — пройдено", () => {
  const r = runScript(repo({}), "--red");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /падают/);
});

test("красный → зелёный: тест проходил ещё до кода — гейт красный", () => {
  const r = runScript(repo({ codeBeforeTests: true }), "--red");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /уже проходят/);
});

test("гейты по диффу на настоящем репозитории проходят", () => {
  const r = runScript(repo({}));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

/** Спека с acceptance.md уже в main; ветка: перенос тестов, код, архив изменения. */
function flowRepo({ testText }) {
  const dir = mkdtempSync(join(tmpdir(), "flow-"));
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  const approved = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\ntest('Сценарий: сумма двух чисел', () => assert.equal(sum(2, 3), 5));";
  g("init", "-q", "-b", "main");
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "openspec/changes/sum/specs/sum"), { recursive: true });
  writeFileSync(join(dir, "src/sum.mjs"), "export const sum = () => 0;\n");
  writeFileSync(join(dir, "openspec/changes/sum/specs/sum/spec.md"), "### Requirement: Сумма\n#### Scenario: Сумма двух чисел\n- WHEN 2 и 3\n- THEN 5\n");
  writeFileSync(join(dir, "openspec/changes/sum/acceptance.md"), `# Приёмочные тесты\n\n### \`src/sum.acceptance.test.mjs\`\n\n\`\`\`js\n${approved}\n\`\`\`\n`);
  g("add", "-A");
  g("commit", "-qm", "спека с тестами");
  g("checkout", "-qb", "feature");
  writeFileSync(join(dir, "src/sum.acceptance.test.mjs"), `${testText ?? approved}\n`);
  g("add", "-A");
  g("commit", "-qm", "[#1] Тесты: включены sum");
  writeFileSync(join(dir, "src/sum.mjs"), "export const sum = (a, b) => a + b;\n");
  g("add", "-A");
  g("commit", "-qm", "[#1] Код: сумма");
  mkdirSync(join(dir, "openspec/changes/archive"));
  g("mv", "openspec/changes/sum", "openspec/changes/archive/2026-10-07-sum");
  g("commit", "-qm", "[#1] Архив: sum");
  return dir;
}

test("сквозной путь: утверждённые тесты перенесены как есть, архив — не правка тестов, красный до кода", () => {
  const dir = flowRepo({});
  const gatesRun = runScript(dir);
  assert.equal(gatesRun.status, 0, gatesRun.stdout + gatesRun.stderr);
  const redRun = runScript(dir, "--red");
  assert.equal(redRun.status, 0, redRun.stdout + redRun.stderr);
});

test("сквозной путь: перенесённый тест ослаблен — гейт красный", () => {
  const weak = "import { test } from 'node:test';\ntest('Сценарий: сумма двух чисел', () => {});";
  const r = runScript(flowRepo({ testText: weak }));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /не совпадает с утверждённым/);
});

test("приёмочное — файлы тестов и acceptance.md, а не скрипт гейтов и не модуль продукта", () => {
  for (const f of ["src/card.acceptance.test.ts", "tests/test_card_acceptance.py", "openspec/changes/card/acceptance.md", "openspec/changes/archive/2026-10-07-card/acceptance.md"]) assert.ok(isAcceptance(f), f);
  for (const f of [".github/scripts/check-acceptance.mjs", "src/acceptance-criteria.ts", "docs/acceptance.md"]) assert.ok(!isAcceptance(f), f);
  const files = [".github/scripts/check-acceptance.mjs", "src/acceptance-criteria.ts"];
  assert.deepEqual(pr({ files, commits: [{ sha: "f".repeat(40), subject: "Пакет исполнителя", files }] }), []);
});

test("гейты: сценарий в комментарии не покрыт; второй .only и .skip.each ловятся", () => {
  assert.deepEqual(uncovered(["Возврат больше суммы"], ["// Сценарий: Возврат больше суммы\ntest('другое', () => {})"]), ["Возврат больше суммы"]);
  assert.deepEqual(uncovered(["Возврат больше суммы"], ["test(\n  'Сценарий: возврат больше суммы',\n  () => {})"]), []);
  assert.deepEqual(uncovered(["Возврат больше суммы"], ['def test_refund():\n    """Сценарий: Возврат больше суммы"""']), []);
  const out = pr({ files: ["src/a.test.ts"], before: { "src/a.test.ts": "it.only('a')" }, after: { "src/a.test.ts": "it.only('a')\nit.only('b')\nit.skip.each([1])('c')" } });
  assert.match(out.join("\n"), /\.only/);
  assert.match(out.join("\n"), /отключены/);
});

test("красный → зелёный берёт первый коммит тестов: поздняя правка теста автором тестов не красит PR", () => {
  const dir = repo({});
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  writeFileSync(join(dir, "src/sum.acceptance.test.mjs"), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\ntest('Сценарий: сумма двух чисел', () => assert.equal(sum(2, 3), 5));\ntest('Сценарий: ноль', () => assert.equal(sum(0, 0), 0));\n");
  g("add", "-A");
  g("commit", "-qm", "[APP-1] Тесты: добавлен сценарий нуля");
  const r = runScript(dir, "--red");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /падают/);
});

test("код раньше первого коммита тестов — красный", () => {
  const dir = mkdtempSync(join(tmpdir(), "late-"));
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/sum.mjs"), "export const sum = () => 0;\n");
  g("add", "-A"); g("commit", "-qm", "база"); g("checkout", "-qb", "feature");
  writeFileSync(join(dir, "src/sum.mjs"), "export const sum = (a, b) => a + b;\n");
  g("add", "-A"); g("commit", "-qm", "[APP-1] Код");
  writeFileSync(join(dir, "src/sum.acceptance.test.mjs"), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\ntest('Сценарий: сумма', () => assert.equal(sum(2, 3), 5));\n");
  g("add", "-A"); g("commit", "-qm", "[APP-1] Тесты: сумма");
  writeFileSync(join(dir, "src/sum.mjs"), "export const sum = (a, b) => a + b; // правка\n");
  g("add", "-A"); g("commit", "-qm", "[APP-1] Код 2");
  const r = runScript(dir, "--red");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /раньше первого коммита тестов/);
});

test("перенос изменения из архива обратно — не правка приёмочных тестов", () => {
  const dir = flowRepo({});
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  g("mv", "openspec/changes/archive/2026-10-07-sum", "openspec/changes/sum");
  g("commit", "-qm", "[APP-1] Архив возвращён в изменения");
  const r = runScript(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("переименование изменения вне архива — правка приёмочных тестов", () => {
  const dir = flowRepo({});
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  g("mv", "openspec/changes/archive/2026-10-07-sum", "openspec/changes/archive/2026-10-07-total");
  g("commit", "-qm", "[APP-1] Переименовано изменение");
  const r = runScript(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
});
