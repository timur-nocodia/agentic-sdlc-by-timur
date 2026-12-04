import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedLines, detectNativeTool, maskStrings, mutantsOf, sample } from "../template/.github/scripts/mutation-check.mjs";

const SCRIPT = new URL("../template/.github/scripts/mutation-check.mjs", import.meta.url).pathname;

test("поломки строки: сравнения, логика, булевы, арифметика — по одной замене", () => {
  const out = mutantsOf("  if (a === b && total > 0) return true;");
  assert.deepEqual(out.map((m) => `${m.from}→${m.to}`), ["===→!==", "&&→||", ">→<=", "true→false"]);
  assert.equal(out[0].text, "  if (a !== b && total > 0) return true;");
});

test("не ломаются: текст в кавычках, стрелки и дженерики, комментарии, импорты, типы, логи", () => {
  assert.deepEqual(mutantsOf('  const msg = "a === b && true";'), []);
  assert.deepEqual(mutantsOf("  const f = (x: Array<string>) => x.map((y) => y);"), []);
  assert.deepEqual(mutantsOf("  // if (a === b) return true"), []);
  assert.deepEqual(mutantsOf('import { a } from "./a.js";'), []);
  assert.deepEqual(mutantsOf("  console.log(a === b);"), []);
  assert.equal(maskStrings("x = 'a b' + \"c\"").length, "x = 'a b' + \"c\"".length);
});

test("комментарий в конце строки кода не ломается, код перед ним — ломается", () => {
  assert.deepEqual(mutantsOf("return ok; // true когда a === b"), []);
  assert.deepEqual(mutantsOf("    return total  # True если a == b"), []);
  assert.deepEqual(mutantsOf("if (a === b) return x; // сравнение a > b не нужно").map((m) => m.from), ["==="]);
  assert.equal(maskStrings("a // b").length, 6);
});

test("Python: and/or, True/False", () => {
  assert.deepEqual(mutantsOf("    if ok and total >= limit:").map((m) => `${m.from}→${m.to}`), ["and→or", ">=→<"]);
  assert.deepEqual(mutantsOf("    return True").map((m) => m.to), ["False"]);
});

test("изменённые строки из диффа и равномерная выборка", () => {
  assert.deepEqual(changedLines("@@ -1,2 +3,2 @@\n+a\n+b\n@@ -9 +10 @@\n+c\n@@ -20,3 +21,0 @@\n"), [3, 4, 10]);
  assert.deepEqual(sample([1, 2, 3, 4, 5, 6], 3), [1, 3, 5]);
  assert.deepEqual(sample([1, 2], 5), [1, 2]);
});

/** Репозиторий: функция скидки с шестью условиями и тесты — честные или пустые. */
function repo({ honest }) {
  const dir = mkdtempSync(join(tmpdir(), "mut-"));
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/price.mjs"), "export const price = () => 0;\n");
  g("add", "-A");
  g("commit", "-qm", "база");
  g("checkout", "-qb", "feature");
  writeFileSync(
    join(dir, "src/price.mjs"),
    "export function price(total, vip) {\n  if (total < 0) return 0;\n  if (vip === true && total >= 100) return total - 10;\n  if (total > 1000 || vip === true) return total - 1;\n  return total + 0;\n}\n",
  );
  const body = honest
    ? "assert.equal(price(-5, false), 0); assert.equal(price(0, false), 0); assert.equal(price(100, true), 90); assert.equal(price(99, true), 98); assert.equal(price(100, false), 100); assert.equal(price(1001, false), 1000); assert.equal(price(1000, false), 1000);"
    : "assert.ok(price(100, true) !== undefined);";
  writeFileSync(join(dir, "src/price.acceptance.test.mjs"), `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { price } from './price.mjs';\ntest('Сценарий: цена', () => { ${body} });\n`);
  g("add", "-A");
  g("commit", "-qm", "фича");
  return dir;
}

const { NODE_TEST_CONTEXT, ...cleanEnv } = process.env;
const runGate = (dir) => spawnSync("node", [SCRIPT, "main"], { cwd: dir, encoding: "utf8", env: { ...cleanEnv, ACCEPTANCE_CMD: "node --test", MUTATION_REPORT: join(dir, "report.md") } });

test("честные тесты замечают поломки — гейт зелёный, файл кода возвращён как был", () => {
  const dir = repo({ honest: true });
  const before = readFileSync(join(dir, "src/price.mjs"), "utf8");
  const r = runGate(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Доля замеченных — \*\*(?:[6-9]\d|100)%\*\*/);
  assert.equal(readFileSync(join(dir, "src/price.mjs"), "utf8"), before);
});

test("тест, который не может упасть, — гейт красный и называет строки", () => {
  const dir = repo({ honest: false });
  const r = runGate(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(readFileSync(join(dir, "report.md"), "utf8"), /src\/price\.mjs:3/);
});

test("граничные мутации (if (!cond), return 0), нативный автодетект и параллельный прогон (MUTATION_WORKERS=2)", () => {
  assert.deepEqual(mutantsOf("  if (!valid) return 0;").map((m) => `${m.from}→${m.to}`), ["if (!→if (", "return 0→return 1"]);

  const nativeDir = mkdtempSync(join(tmpdir(), "native-"));
  assert.equal(detectNativeTool(nativeDir), null);
  writeFileSync(join(nativeDir, "stryker.config.mjs"), "export default {};\n");
  assert.equal(detectNativeTool(nativeDir)?.name, "Stryker");

  const dir = repo({ honest: true });
  const r = spawnSync("node", [SCRIPT, "main"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...cleanEnv, ACCEPTANCE_CMD: "node --test", MUTATION_WORKERS: "2", MUTATION_REPORT: join(dir, "report.md") },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /воркеров: 2/);
});
