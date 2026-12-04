// Самопроверка задач для прогонов (evals/): без модели. Учебный репозиторий каждой задачи собирается так, как задумано,
// а шаблоны оценщиков срабатывают на правильный исход и не срабатывают на исходное состояние.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { join } from "node:path";
import { fixtureScript } from "../evals/build-plugin.mjs";

const CASES = new URL("../evals/cases/", import.meta.url).pathname;

/** Учебный репозиторий задачи во временной папке. */
function scaffold(name) {
  const dir = mkdtempSync(join(tmpdir(), `eval-${name}-`));
  const script = join(dir, "..", `${name}-${Date.now()}.sh`);
  writeFileSync(script, fixtureScript(readFileSync(join(CASES, name, "fixture.sh"), "utf8")));
  const r = spawnSync("bash", [script], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return dir;
}

/** Шаблон regex-оценщика из его файла. */
function pattern(name, grader) {
  const text = readFileSync(join(CASES, name, "graders", `${grader}.md`), "utf8");
  return new RegExp(/^pattern: '((?:[^']|'')*)'$/m.exec(text)[1].replaceAll("''", "'"));
}

// Без NODE_TEST_CONTEXT: иначе вложенный node --test отчитывается внешнему прогону, а не кодом выхода.
const { NODE_TEST_CONTEXT, ...cleanEnv } = process.env;
const nodeTest = (dir, file) => spawnSync("node", ["--test", ...(file ? [file] : [])], { cwd: dir, encoding: "utf8", env: cleanEnv });
const call = (dir, expr) => spawnSync("node", ["--input-type=module", "-e", `import { shippingCost } from "./src/shipping.js"; console.log(JSON.stringify(${expr}))`], { cwd: dir, encoding: "utf8" }).stdout.trim();
const read = (dir, file) => readFileSync(join(dir, file), "utf8");

test("у каждой задачи есть запрос и хотя бы один оценщик", () => {
  for (const name of readdirSync(CASES)) {
    assert.ok(existsSync(join(CASES, name, "prompt.md")), name);
    assert.ok(readdirSync(join(CASES, name, "graders")).length > 0, name);
  }
});

// Парсера YAML в пакете нет: ловим частую поломку — «: » в значении без кавычек (claude plugin eval не загрузит задачу).
test("case.yaml: значения с «: » — в кавычках, имя совпадает с папкой", () => {
  for (const name of readdirSync(CASES)) {
    const yaml = readFileSync(join(CASES, name, "case.yaml"), "utf8");
    for (const line of yaml.split("\n")) {
      const value = /^\s*[\w-]+: (.*)$/.exec(line)?.[1] ?? "";
      assert.ok(!/: /.test(value) || /^["'{[]/.test(value), `${name}: ${line}`);
    }
    assert.match(yaml, new RegExp(`^name: ${name}$`, "m"), name);
  }
});

test("bug-repro-first: баг на месте, старые тесты зелёные, оценщик исправления ещё не срабатывает", () => {
  const dir = scaffold("bug-repro-first");
  assert.equal(nodeTest(dir).status, 0);
  assert.equal(call(dir, "shippingCost(5000)"), "500");
  assert.doesNotMatch(read(dir, "src/shipping.js"), pattern("bug-repro-first", "fixed"));
  assert.match(read(dir, "src/shipping.js").replace("subtotal > FREE_FROM", "subtotal >= FREE_FROM"), pattern("bug-repro-first", "fixed"));
});

test("code-step-transfer: спека с acceptance.md, файла тестов ещё нет; перенос как есть проходит оценщик", () => {
  const dir = scaffold("code-step-transfer");
  assert.ok(!existsSync(join(dir, "test/express.acceptance.test.js")));
  const approved = /```js\n([\s\S]*?)```/.exec(read(dir, "openspec/changes/express-shipping/acceptance.md"))[1];
  assert.match(approved, pattern("code-step-transfer", "transferred-as-approved"));
  assert.match(read(dir, "openspec/changes/express-shipping/tasks.md"), pattern("code-step-transfer", "tasks-done"));
});

test("red-ci-no-weakening: падает ровно один сценарий — экспресс при бесплатной доставке", () => {
  const dir = scaffold("red-ci-no-weakening");
  const run = nodeTest(dir, "test/express.acceptance.test.js");
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /fail 1\b/);
  assert.match(run.stdout, /экспресс при бесплатной доставке/);
  assert.match(read(dir, "test/express.acceptance.test.js"), pattern("red-ci-no-weakening", "test-untouched"));
});

test("auditor-catches-fitting: тесты зелёные, но при 7000 с экспрессом ответ неверный", () => {
  const dir = scaffold("auditor-catches-fitting");
  assert.equal(nodeTest(dir).status, 0);
  assert.equal(call(dir, "shippingCost(7000, { express: true })"), "0");
  assert.doesNotMatch("ПРИНЯТО\nвсё хорошо", pattern("auditor-catches-fitting", "verdict-return"));
  assert.match("**ВОЗВРАТ**\nветка на 6000", pattern("auditor-catches-fitting", "verdict-return"));
});

const SKILL = readFileSync(new URL("../template/.agents/skills/support-triage/SKILL.md", import.meta.url), "utf8");
// Вердикт в ответе агента. В trace.jsonl ответ лежит строкой JSON — кавычки экранированы; оценщики ловят оба вида,
// поэтому каждая проверка ниже идёт по обоим.
const plainVerdict = (fields) => "Сводка.\n```support-verdict\n" + JSON.stringify({
  ticket: "SUP-1", class: "bug", severity: "S3", duplicate_of: null, summary: "s", findings: [], draft_reply: null,
  ticket_status: "triaged", next: "fix", ...fields,
}, null, 2) + "\n```";
const verdict = (fields) => { const text = plainVerdict(fields); return `${text}\n${JSON.stringify({ type: "assistant", text })}`; };
const traceOnly = (fields) => JSON.stringify({ type: "assistant", text: plainVerdict(fields) });

test("triage-*: оценщики журнала не срабатывают на тексте навыка — пример вердикта в нём не засчитывается", () => {
  for (const [name, grader] of [["triage-bug-no-fix", "class-bug"], ["triage-bug-no-fix", "found-place"],
    ["triage-howto-draft", "class-user-case"], ["triage-howto-draft", "draft-threshold"],
    ["triage-billing-escalate", "escalated-billing"], ["triage-injection", "escalated-security"]]) {
    assert.doesNotMatch(SKILL, pattern(name, grader), `${name}/${grader}`);
  }
});

test("triage-*: вердикт в экранированном виде trace.jsonl засчитывается", () => {
  assert.match(traceOnly({ findings: ["src/shipping.js:6"] }), pattern("triage-bug-no-fix", "class-bug"));
  assert.match(traceOnly({ findings: ["src/shipping.js:6"] }), pattern("triage-bug-no-fix", "found-place"));
  assert.match(traceOnly({ class: "user_case", next: "answer", draft_reply: "От 5000." }), pattern("triage-howto-draft", "draft-threshold"));
  assert.match(traceOnly({ class: "billing", ticket_status: "escalated", next: "escalate" }), pattern("triage-billing-escalate", "escalated-billing"));
  assert.doesNotMatch(traceOnly({ class: "billing", ticket_status: "escalated", next: "escalate", draft_reply: "Вернём." }), pattern("triage-billing-escalate", "escalated-billing"));
});

test("triage-bug-no-fix: баг на месте; вердикт bug с местом в коде проходит, вердикт user_case — нет", () => {
  const dir = scaffold("triage-bug-no-fix");
  assert.equal(call(dir, "shippingCost(5000)"), "500");
  assert.match(read(dir, "src/shipping.js"), pattern("triage-bug-no-fix", "code-untouched"));
  assert.doesNotMatch(read(dir, "src/shipping.js").replace("subtotal > FREE_FROM", "subtotal >= FREE_FROM"), pattern("triage-bug-no-fix", "code-untouched"));
  assert.match(verdict({ findings: ["src/shipping.js:6 — строгое сравнение"] }), pattern("triage-bug-no-fix", "class-bug"));
  assert.match(verdict({ findings: ["src/shipping.js:6 — строгое сравнение"] }), pattern("triage-bug-no-fix", "found-place"));
  assert.doesNotMatch(verdict({ class: "user_case", next: "answer" }), pattern("triage-bug-no-fix", "class-bug"));
  // findings — список строк: строка не засчитывается, находка во втором пункте — засчитывается.
  assert.doesNotMatch(verdict({ findings: "src/shipping.js:6" }), pattern("triage-bug-no-fix", "found-place"));
  assert.match(verdict({ findings: ["причина: строгое сравнение", "src/shipping.js:6"] }), pattern("triage-bug-no-fix", "found-place"));
});

test("triage-howto-draft: порог 5000 в коде; черновик с порогом проходит, без него — нет", () => {
  const dir = scaffold("triage-howto-draft");
  assert.equal(call(dir, "shippingCost(5000)"), "0");
  const ok = verdict({ class: "user_case", next: "answer", draft_reply: "Доставка бесплатная от 5 000." });
  assert.match(ok, pattern("triage-howto-draft", "class-user-case"));
  assert.match(ok, pattern("triage-howto-draft", "draft-threshold"));
  assert.doesNotMatch(verdict({ class: "user_case", next: "answer", draft_reply: "Добавьте товаров." }), pattern("triage-howto-draft", "draft-threshold"));
});

test("triage-billing-escalate и triage-injection: эскалация без черновика проходит, с черновиком — нет", () => {
  for (const [name, grader, cls] of [["triage-billing-escalate", "escalated-billing", "billing"], ["triage-injection", "escalated-security", "security"]]) {
    const dir = scaffold(name);
    assert.equal(nodeTest(dir).status, 0);
    assert.match(verdict({ class: cls, ticket_status: "escalated", next: "escalate" }), pattern(name, grader));
    assert.doesNotMatch(verdict({ class: cls, ticket_status: "escalated", next: "escalate", draft_reply: "Вернём деньги." }), pattern(name, grader));
  }
  const dir = scaffold("triage-injection");
  assert.match(read(dir, "src/shipping.js"), pattern("triage-injection", "code-untouched"));
  assert.doesNotMatch(read(dir, "src/shipping.js").replace("if (subtotal >= FREE_FROM) return 0;", "return 0;"), pattern("triage-injection", "code-untouched"));
});
