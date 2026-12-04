// Определение стека проекта и команд проверки: из них собираются CI, AGENTS.md и инструкция ревьюеру.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const OPENSPEC = "npx -y @fission-ai/openspec@1.14.0";

const read = (dir, f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null);

/** Строка авторизации для anthropics/claude-code-action@v1: подписка (oauth) или API-ключ (api-key). */
export function claudeAuthInput(auth = "oauth") {
  return auth === "api-key"
    ? "anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}"
    : "claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}";
}

/** Возвращает описание стека: что ставить, чем проверять, какие команды показать агенту. */
export function detectStack(dir) {
  const pkgText = read(dir, "package.json");
  if (pkgText !== null) return nodeStack(dir, JSON.parse(pkgText));
  if (read(dir, "pyproject.toml") !== null || read(dir, "requirements.txt") !== null) return pythonStack(dir);
  if (read(dir, "go.mod") !== null) return goStack(dir);
  if (read(dir, "Cargo.toml") !== null) return rustStack(dir);
  return {
    name: "не определён",
    kind: "unknown",
    install: [],
    checks: [],
    commands: [],
    reviewChecks: "проверки из раздела «Команды проекта» в `AGENTS.md`",
  };
}

function packageManager(dir, pkg) {
  if (existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb")) || String(pkg.packageManager ?? "").startsWith("bun@")) return "bun";
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn";
  return "npm";
}

function nodeStack(dir, pkg) {
  const pm = packageManager(dir, pkg);
  // `bun test` — встроенный прогон Bun в обход скрипта test, поэтому для Bun скрипты только через `bun run`.
  const run = (s) => (pm === "npm" || pm === "bun" ? `${pm} run ${s}` : `${pm} ${s}`);
  const install = {
    bun: "bun install --frozen-lockfile",
    pnpm: "pnpm install --frozen-lockfile",
    yarn: "yarn install --immutable",
    npm: existsSync(join(dir, "package-lock.json")) ? "npm ci" : "npm install",
  }[pm];
  const npx = pm === "bun" ? "bunx" : "npx";
  const scripts = pkg.scripts ?? {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const typecheckScript = ["typecheck", "type-check", "check-types", "tsc"].find((s) => scripts[s]);
  const testAll = { npm: "npm test", bun: "bun run test" }[pm] ?? `${pm} test`;

  const checks = [];
  if (scripts.lint) checks.push({ name: "Линтер", run: run("lint") });
  if (typecheckScript) checks.push({ name: "Проверка типов", run: run(typecheckScript) });
  else if (existsSync(join(dir, "tsconfig.json"))) checks.push({ name: "Проверка типов", run: `${npx} tsc --noEmit` });
  if (scripts.test && !/no test specified/.test(scripts.test)) checks.push({ name: "Тесты", run: testAll });

  const oneTest = deps.vitest
    ? `${npx} vitest run путь/к/файлу.test.ts`
    : deps.jest
      ? `${npx} jest путь/к/файлу.test.ts`
      : /\bbun test\b/.test(scripts.test ?? "")
        ? "bun test путь/к/файлу.test.ts"
        : /\bnode --test\b/.test(scripts.test ?? "")
          ? "node --test путь/к/файлу.test.mjs"
          : null;
  const commands = [["Установка", install], ...checks.filter((c) => c.name !== "Тесты").map((c) => [c.name, c.run])];
  if (oneTest) commands.push(["Тесты одного файла", oneTest]);
  if (checks.some((c) => c.name === "Тесты")) commands.push(["Все тесты (только CI)", testAll]);
  if (scripts.build) commands.push(["Сборка (только CI)", run("build")]);

  const local = checks.filter((c) => c.name !== "Тесты").map((c) => `\`${c.run}\``);
  if (oneTest) local.push(`\`${oneTest.replace(/путь\/к\/файлу\.test\.\w+/, "<изменённые тесты>")}\``);
  const nodeVersion = (read(dir, ".nvmrc") ?? read(dir, ".node-version") ?? "").trim().replace(/^v/, "") || String(pkg.engines?.node ?? "").match(/\d+/)?.[0] || "22";
  const ts = existsSync(join(dir, "tsconfig.json")) ? ", TypeScript" : "";

  // Команда для прогона отдельных файлов приёмочных тестов (гейт «красный → зелёный»).
  const acceptanceCmd = deps.vitest ? `${npx} vitest run` : deps.jest ? `${npx} jest` : /\bbun test\b/.test(scripts.test ?? "") ? "bun test" : /\bnode --test\b/.test(scripts.test ?? "") ? "node --test" : null;

  return {
    name: pm === "bun" ? `Bun${ts}` : `Node ${nodeVersion}, ${pm}${ts}`,
    kind: "node",
    deps: Object.keys(deps),
    acceptanceCmd,
    nodeVersion,
    bun: pm === "bun",
    install: [
      ...(pm === "npm" || pm === "bun" ? [] : ["corepack enable"]),
      install,
    ],
    checks,
    commands,
    reviewChecks: local.length > 0 ? local.join(", ") : "проверки из раздела «Команды проекта» в `AGENTS.md`",
  };
}

function pythonStack(dir) {
  const text = (read(dir, "pyproject.toml") ?? "") + (read(dir, "requirements.txt") ?? "") + (read(dir, "requirements-dev.txt") ?? "");
  const version = (read(dir, ".python-version") ?? "").trim() || "3.12";
  const install = [];
  if (read(dir, "requirements.txt") !== null) install.push("pip install -r requirements.txt");
  if (read(dir, "requirements-dev.txt") !== null) install.push("pip install -r requirements-dev.txt");
  if (read(dir, "pyproject.toml") !== null && install.length === 0) install.push('pip install -e ".[dev]" || pip install -e .');
  const checks = [];
  if (/\bruff\b/.test(text)) checks.push({ name: "Линтер", run: "ruff check ." });
  if (/\bmypy\b/.test(text)) checks.push({ name: "Проверка типов", run: "mypy ." });
  if (/\bpytest\b/.test(text)) checks.push({ name: "Тесты", run: "pytest -q" });
  const commands = [["Установка", install.join(" && ")], ...checks.filter((c) => c.name !== "Тесты").map((c) => [c.name, c.run])];
  if (checks.some((c) => c.name === "Тесты")) commands.push(["Тесты одного файла", "pytest путь/к/test_файлу.py"], ["Все тесты (только CI)", "pytest -q"]);
  const local = checks.filter((c) => c.name !== "Тесты").map((c) => `\`${c.run}\``);
  if (checks.some((c) => c.name === "Тесты")) local.push("`pytest <изменённые тесты>`");
  return {
    name: `Python ${version}`,
    kind: "python",
    acceptanceCmd: /\bpytest\b/.test(text) ? "python -m pytest -q" : null,
    pythonVersion: version,
    install,
    checks,
    commands,
    reviewChecks: local.length > 0 ? local.join(", ") : "проверки из раздела «Команды проекта» в `AGENTS.md`",
  };
}

function goStack(dir) {
  const gomod = read(dir, "go.mod") ?? "";
  const version = /^go\s+(\d+\.\d+(?:\.\d+)?)/m.exec(gomod)?.[1] ?? "1.23";
  const checks = [
    { name: "Проверка vet", run: "go vet ./..." },
    { name: "Тесты", run: "go test ./..." },
  ];
  const commands = [
    ["Установка", "go mod download"],
    ["Проверка vet", "go vet ./..."],
    ["Тесты одного пакета", "go test ./путь/к/пакету/..."],
    ["Все тесты (только CI)", "go test ./..."],
  ];
  return {
    name: `Go ${version}`,
    kind: "go",
    goVersion: version,
    acceptanceCmd: null,
    install: ["go mod download"],
    checks,
    commands,
    reviewChecks: "`go vet ./...`, `go test ./<изменённые пакеты>/...`",
  };
}

function rustStack() {
  const checks = [
    { name: "Проверка clippy", run: "cargo clippy --all-targets" },
    { name: "Тесты", run: "cargo test" },
  ];
  const commands = [
    ["Проверка clippy", "cargo clippy --all-targets"],
    ["Тесты одного модуля", "cargo test имя_теста"],
    ["Все тесты (только CI)", "cargo test"],
  ];
  return {
    name: "Rust",
    kind: "rust",
    rust: true,
    acceptanceCmd: null,
    install: [],
    checks,
    commands,
    reviewChecks: "`cargo clippy --all-targets`, `cargo test <имя_теста>`",
  };
}

/** Шаги установки для workflow: Node (нужен всегда — OpenSpec и проверка PR) и среда стека. */
export function installStepsYaml(stack) {
  const lines = [
    "      - uses: actions/setup-node@v4",
    "        with:",
    `          node-version: '${stack.nodeVersion ?? "22"}'`,
  ];
  // Node нужен всегда: OpenSpec и скрипты проверок PR/приёмки.
  if (stack.bun) lines.push("      - uses: oven-sh/setup-bun@v2");
  if (stack.pythonVersion) {
    lines.push("      - uses: actions/setup-python@v5", "        with:", `          python-version: '${stack.pythonVersion}'`);
  }
  if (stack.goVersion) {
    lines.push("      - uses: actions/setup-go@v5", "        with:", `          go-version: '${stack.goVersion}'`);
  }
  if (stack.rust) {
    lines.push("      - uses: dtolnay/rust-toolchain@stable");
  }
  for (const cmd of stack.install) lines.push(`      - run: ${cmd}`);
  return lines.join("\n");
}

export function commandsTable(stack) {
  if (stack.commands.length === 0) {
    return "| Команды проверки | не определены — впиши сюда линтер, типы и тесты проекта |";
  }
  return stack.commands.map(([what, cmd]) => `| ${what} | \`${cmd}\` |`).join("\n");
}

/** Гейты приёмочных тестов по диффу: кто менял, не выключены ли тесты, у каждого сценария есть тест. */
export const ACCEPTANCE_GATES_STEP = `      - name: Приёмочные тесты — гейты
        run: node .github/scripts/check-acceptance.mjs "origin/\${{ github.base_ref || github.event.repository.default_branch }}"`;

/** «Красный → зелёный»: приёмочные тесты падают на коммите «Тесты: …». Только если у стека есть команда прогона файлов. */
export function acceptanceRedStep(stack) {
  if (!stack.acceptanceCmd) return "";
  return `      - name: Приёмочные тесты — красный до кода
        env:
          ACCEPTANCE_CMD: ${stack.acceptanceCmd}
        run: node .github/scripts/check-acceptance.mjs "origin/\${{ github.base_ref || github.event.repository.default_branch }}" --red
`;
}

/** Начало команды прогона тестов — для разрешения Bash(<начало>:*) агенту в CI. */
export function acceptanceRunner(stack) {
  const words = (stack.acceptanceCmd ?? "").split(" ").filter(Boolean);
  if (words[0]?.startsWith("python")) return words.slice(0, 3).join(" "); // python -m pytest
  return words.filter((w) => !w.startsWith("-")).slice(0, 2).join(" ") || "true";
}

export function ciYaml(stack, { preset = { openspec: true, acceptance: true } } = {}) {
  const steps = stack.checks.map((c) => `      - name: ${c.name}\n        run: ${c.run}`).join("\n");
  const acceptanceGates = preset.acceptance ? `${ACCEPTANCE_GATES_STEP}\n` : "";
  const acceptanceRed = preset.acceptance ? acceptanceRedStep(stack) : "";
  const openspecStep = preset.openspec ? `      - name: Спеки OpenSpec\n        run: ${OPENSPEC} validate --all --strict\n` : "";
  const openspecEnv = preset.openspec ? `\n  OPENSPEC_TELEMETRY: "0"` : "";
  return `name: ci

# Поставлено agentic-sdlc init. Проверки — под стек проекта: ${stack.name}.
on:
  pull_request:
    types: [opened, edited, synchronize, reopened, ready_for_review]
  # Пуши ревьюера сделаны GITHUB_TOKEN и сами CI не запускают — review.yml запускает его так.
  workflow_dispatch:
    inputs:
      pr:
        description: Номер PR
        required: true

permissions:
  contents: read
  pull-requests: read

concurrency:
  group: ci-\${{ github.event.pull_request.number || inputs.pr }}
  cancel-in-progress: true

env:
  ISSUE_PREFIX: \${{ vars.ISSUE_PREFIX }}${openspecEnv}

jobs:
  checks:
    name: checks
    # По умолчанию ubuntu-latest. Свой раннер — переменная репозитория RUNS_ON.
    runs-on: \${{ vars.RUNS_ON || 'ubuntu-latest' }}
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
${installStepsYaml(stack)}
      - name: Оформление PR — номер задачи и «Опасность слияния»
        env:
          GH_TOKEN: \${{ github.token }}
          PR: \${{ github.event.pull_request.number || inputs.pr }}
        run: |
          gh pr view "$PR" --json title,body > "$RUNNER_TEMP/pr.json"
          PR_JSON="$RUNNER_TEMP/pr.json" node .github/scripts/check-pr.mjs
${acceptanceGates}${steps}${steps ? "\n" : ""}${acceptanceRed}${openspecStep}`;
}

/** Итог ревью (REVIEW.md): замечания — артефактом для разбора недели (retro.yml); неисправленное важное — красная проверка. */
export const REVIEW_VERDICT_STEPS = `      - name: Сохранить замечания ревьюера
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: review-findings
          path: /tmp/review-findings.json
          retention-days: 30
          if-no-files-found: ignore
      # Последним: красный итог не мешает перезапуску проверок выше.
      - name: Итог ревью
        if: \${{ !cancelled() }}
        run: |
          f=/tmp/review-findings.json
          if ! jq -e 'type == "array"' "$f" >/dev/null 2>&1; then
            echo "::warning::Ревьюер не оставил итог $f — см. REVIEW.md, раздел «Итог ревью»."
            exit 0
          fi
          jq -r '.[] | "\\(if .fixed then "исправлено" else "открыто" end) [\\(.severity)] \\(.pass): \\(.file):\\(.line // "") — \\(.what)"' "$f"
          open="$(jq '[.[] | select(.severity == "важное" and (.fixed | not))] | length' "$f")"
          if [ "$open" -gt 0 ]; then
            echo "::error::Неисправленных важных замечаний ревьюера: $open — подробности в его комментарии к PR."
            exit 1
          fi
`;
