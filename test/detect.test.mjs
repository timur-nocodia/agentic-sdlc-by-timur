import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptanceRunner, claudeAuthInput, detectStack, ciYaml, commandsTable } from "../lib/detect.mjs";
import { conflicts, render } from "../lib/render.mjs";

const repo = (files) => {
  const dir = mkdtempSync(join(tmpdir(), "sdlc-"));
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  return dir;
};

test("pnpm + TypeScript: команды из scripts, проверка типов через tsc, если скрипта нет", () => {
  const s = detectStack(repo({
    "package.json": JSON.stringify({ scripts: { lint: "eslint .", test: "vitest run", build: "next build" }, devDependencies: { vitest: "4" } }),
    "pnpm-lock.yaml": "", "tsconfig.json": "{}", ".nvmrc": "v20\n",
  }));
  assert.equal(s.name, "Node 20, pnpm, TypeScript");
  assert.deepEqual(s.checks.map((c) => c.run), ["pnpm lint", "npx tsc --noEmit", "pnpm test"]);
  assert.deepEqual(s.install, ["corepack enable", "pnpm install --frozen-lockfile"]);
  assert.match(commandsTable(s), /\| Сборка \(только CI\) \| `pnpm build` \|/);
  assert.match(s.reviewChecks, /npx vitest run <изменённые тесты>/);
});

test("npm без тестов: заглушка «no test specified» не становится проверкой", () => {
  const s = detectStack(repo({ "package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }), "package-lock.json": "{}" }));
  assert.deepEqual(s.checks, []);
  assert.deepEqual(s.install, ["npm ci"]);
});

test("Python с ruff и pytest", () => {
  const s = detectStack(repo({ "pyproject.toml": "[tool.ruff]\n[project.optional-dependencies]\ndev = ['pytest']\n" }));
  assert.equal(s.name, "Python 3.12");
  assert.deepEqual(s.checks.map((c) => c.run), ["ruff check .", "pytest -q"]);
  const ci = ciYaml(s);
  assert.match(ci, /actions\/setup-python@v5/);
  assert.match(ci, /actions\/setup-node@v4/);
  assert.match(ci, /runs-on: \$\{\{ vars\.RUNS_ON \|\| 'ubuntu-latest' \}\}/);
});

test("Go и Rust определяются автоматически", () => {
  const go = detectStack(repo({ "go.mod": "module example.com/app\n\ngo 1.24\n" }));
  assert.equal(go.name, "Go 1.24");
  assert.deepEqual(go.checks.map((c) => c.run), ["go vet ./...", "go test ./..."]);
  assert.match(ciYaml(go), /actions\/setup-go@v5/);

  const rust = detectStack(repo({ "Cargo.toml": '[package]\nname = "app"\n' }));
  assert.equal(rust.name, "Rust");
  assert.deepEqual(rust.checks.map((c) => c.run), ["cargo clippy --all-targets", "cargo test"]);
  assert.match(ciYaml(rust), /dtolnay\/rust-toolchain@stable/);
});

test("неизвестный стек: в CI только оформление PR и спеки, в AGENTS.md — просьба вписать команды", () => {
  const s = detectStack(repo({ "Makefile": "all:\n\techo ok\n" }));
  assert.match(commandsTable(s), /не определены/);
  const ci = ciYaml(s);
  assert.match(ci, /check-pr\.mjs/);
  assert.match(ci, /ISSUE_PREFIX:/);
  assert.match(ci, /openspec@1\.14\.0 validate --all --strict/);
  assert.doesNotMatch(ci, /name: Тесты/);
});

test("claudeAuthInput поддерживает oauth и api-key", () => {
  assert.match(claudeAuthInput("oauth"), /claude_code_oauth_token:/);
  assert.match(claudeAuthInput("api-key"), /anthropic_api_key:/);
});

test("render меняет {{ИМЕНА}} и не трогает выражения GitHub", () => {
  assert.equal(render("a {{X}} ${{ github.token }} {{X}}", { X: "1" }), "a 1 ${{ github.token }} 1");
  assert.throws(() => render("{{NOPE}}", {}), /NOPE/);
});

test("conflicts: существующий ci.yml и CODEOWNERS не перезаписываются молча", () => {
  const dir = repo({ "package.json": "{}" });
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  writeFileSync(join(dir, ".github", "workflows", "ci.yml"), "name: свой CI");
  writeFileSync(join(dir, "AGENTS.md"), "# свои правила");
  const tpl = fileURLToPath(new URL("../template", import.meta.url));
  const found = conflicts(tpl, dir);
  assert.ok(found.includes(".github/workflows/ci.yml"));
  assert.ok(found.includes("AGENTS.md"));
});

test("Bun: скрипты через bun run, установка Bun в CI, один тест — bun test", () => {
  const s = detectStack(repo({
    "package.json": JSON.stringify({ scripts: { test: "bun test tests", typecheck: "bunx tsc --noEmit" }, workspaces: ["packages/core"] }),
    "bun.lock": "{}", "tsconfig.json": "{}",
  }));
  assert.equal(s.name, "Bun, TypeScript");
  assert.deepEqual(s.install, ["bun install --frozen-lockfile"]);
  assert.deepEqual(s.checks.map((c) => c.run), ["bun run typecheck", "bun run test"]);
  assert.match(commandsTable(s), /\| Тесты одного файла \| `bun test путь\/к\/файлу.test.ts` \|/);
  const ci = ciYaml(s);
  assert.match(ci, /oven-sh\/setup-bun@v2/);
  assert.match(ci, /actions\/setup-node@v4/);
  assert.doesNotMatch(ci, /npm (install|ci|test|run)/);
});

test("Bun по packageManager без lock-файла; tsc без скрипта — через bunx", () => {
  const s = detectStack(repo({ "package.json": JSON.stringify({ packageManager: "bun@1.2.0" }), "tsconfig.json": "{}" }));
  assert.deepEqual(s.checks.map((c) => c.run), ["bunx tsc --noEmit"]);
});

test("начало команды прогона для разрешения агенту: vitest, bun, pytest", () => {
  assert.equal(acceptanceRunner({ acceptanceCmd: "npx vitest run" }), "npx vitest");
  assert.equal(acceptanceRunner({ acceptanceCmd: "bun test" }), "bun test");
  assert.equal(acceptanceRunner({ acceptanceCmd: "python -m pytest -q" }), "python -m pytest");
});
