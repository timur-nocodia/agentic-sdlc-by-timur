import { test } from "node:test";
import process from "node:process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyUpdate, kitOwned, mergeSettings, patchAgentsMd, patchCiYml, patchReviewYml, rolesSection } from "../lib/update.mjs";
import { REVIEW_VERDICT_STEPS, ciYaml, claudeAuthInput } from "../lib/detect.mjs";
import { render } from "../lib/render.mjs";

const TEMPLATE = new URL("../template", import.meta.url).pathname;
const roles = rolesSection(readFileSync(join(TEMPLATE, "AGENTS.md.tmpl"), "utf8"));

const OLD_AGENTS = `# Правила для агентов

## Навыки

| Когда | Навык |
|---|---|
| Код | \`test-driven-development\` |

## Конвейер

Правила и проверки поставлены \`agentic-sdlc init\` (0.9.0). Обновлять их — отдельной задачей.
`;

test("AGENTS.md: раздел ролей перед навыками, строки sdlc-flow и support-triage, версия пакета; повтор ничего не меняет", () => {
  const once = patchAgentsMd(OLD_AGENTS, roles, "1.0.0");
  assert.ok(once.indexOf("## Роли и модели") < once.indexOf("## Навыки"));
  assert.match(once, /\|---\|---\|\n\| Любая задача с кодом или спекой: шаги, субагенты, приёмка, сдача \| `sdlc-flow` \|\n\| Карточка поддержки \(метка `support` \/ `Поддержка`\): триаж без правок кода \| `support-triage` \|\n\| Код \|/);
  assert.match(once, /поставлены `agentic-sdlc init` \(0\.9\.0\), пакет исполнителя — `agentic-sdlc update` \(1\.0\.0\)\./);
  assert.equal(patchAgentsMd(once, roles, "1.0.0"), once);
  assert.match(patchAgentsMd(once, roles, "1.1.0"), /\(0\.9\.0\), пакет исполнителя — `agentic-sdlc update` \(1\.1\.0\)\./);
});

test("AGENTS.md: старый раздел ролей заменяется, соседние разделы целы", () => {
  const stale = OLD_AGENTS.replace("## Навыки", "## Роли и модели\n\nстарый текст\n\n## Навыки");
  const out = patchAgentsMd(stale, roles, "1.0.0");
  assert.doesNotMatch(out, /старый текст/);
  assert.equal(out.match(/## Роли и модели/g).length, 1);
  assert.match(out, /## Навыки/);
});

test("review.yml: модель ревьюера и лимит стоимости добавляются один раз, заданную модель не трогаем", () => {
  const yml = "      - uses: anthropics/claude-code-action@v1\n        with:\n          claude_args: |\n            --max-turns 60\n";
  const out = patchReviewYml(yml);
  assert.match(out, /claude_args: \|\n {12}--model \$\{\{ vars\.REVIEW_MODEL \|\| 'claude-opus-5-5' \}\}\n {12}--effort medium\n {12}--max-turns 60\n {12}--max-cost-usd \$\{\{ vars\.REVIEW_MAX_COST_USD \|\| '5' \}\}/);
  assert.equal(patchReviewYml(out), out);
  const own = patchReviewYml(yml.replace("--max-turns", "--model x\n            --max-turns"));
  assert.equal(own.match(/--model/g).length, 1);
  assert.match(own, /--model x/);
});

test("review.yml от старого init после update получает REVIEW.md, итог ревью, красное важное и --max-cost-usd", () => {
  const vars = { INSTALL_STEPS: "      - run: npm ci", REVIEW_CHECKS: "`npm test`", REVIEW_VERDICT_STEPS, CLAUDE_AUTH_INPUT: claudeAuthInput("oauth") };
  const old = render(readFileSync(new URL("./fixtures/review-legacy.yml", import.meta.url), "utf8"), vars);
  const fresh = render(readFileSync(join(TEMPLATE, ".github/workflows/review.yml"), "utf8"), vars);
  const patched = patchReviewYml(old);
  assert.equal(patchReviewYml(patched), patched);
  assert.match(patched, /Прочитай `REVIEW\.md`/);
  assert.match(patched, /важное" and \(\.fixed \| not\)/);
  assert.match(patched, /--max-cost-usd \$\{\{ vars\.REVIEW_MAX_COST_USD \|\| '5' \}\}/);
  assert.match(fresh, /review-circuit-breaker/);
  assert.match(fresh, /--max-cost-usd \$\{\{ vars\.REVIEW_MAX_COST_USD \|\| '5' \}\}/);
});

test("settings.json: свои ключи и хуки остаются, хук пакета не дублируется", () => {
  const kit = JSON.parse(readFileSync(join(TEMPLATE, ".claude/settings.json"), "utf8"));
  const own = { permissions: { allow: ["Bash(ls:*)"] }, hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "my.sh" }] }] } };
  const once = mergeSettings(own, kit);
  const twice = mergeSettings(once, kit);
  assert.deepEqual(twice, once);
  assert.deepEqual(once.permissions, own.permissions);
  assert.equal(once.hooks.PreToolUse.length, 2);
  assert.equal(once.modelSettings["claude-sonnet-5-5"].effortLevel, "high");
});

test("applyUpdate: файлы пакета на месте, скрипт PR — только если был, лишний файл навыка удалён", () => {
  const repo = mkdtempSync(join(tmpdir(), "upd-"));
  writeFileSync(join(repo, "AGENTS.md"), OLD_AGENTS);
  mkdirSync(join(repo, ".agents/skills/card"), { recursive: true });
  writeFileSync(join(repo, ".agents/skills/card/old.md"), "устарело");
  applyUpdate(TEMPLATE, repo, "1.0.0");
  for (const f of [".claude/agents/implementer.md", ".claude/hooks/guard.mjs", ".agents/skills/sdlc-flow/SKILL.md", ".claude/settings.json"]) {
    assert.ok(existsSync(join(repo, f)), f);
  }
  assert.ok(!existsSync(join(repo, ".agents/skills/card/old.md")));
  assert.ok(!existsSync(join(repo, ".github/scripts/check-pr.mjs")));
  assert.match(readFileSync(join(repo, "AGENTS.md"), "utf8"), /## Роли и модели/);
});

test("update ставит REVIEW.md и разбор недели; свой REVIEW.md и переписанный retro.yml проекта не трогает", () => {
  const repo = mkdtempSync(join(tmpdir(), "upd-"));
  mkdirSync(join(repo, "openspec"), { recursive: true });
  mkdirSync(join(repo, ".github/workflows"), { recursive: true });
  writeFileSync(join(repo, ".github/workflows/review.yml"), readFileSync(new URL("./fixtures/review-legacy.yml", import.meta.url), "utf8"));
  applyUpdate(TEMPLATE, repo, "1.1.0");
  assert.match(readFileSync(join(repo, "REVIEW.md"), "utf8"), /## Повторяющиеся замечания/);
  assert.match(readFileSync(join(repo, ".github/workflows/retro.yml"), "utf8"), /\[retro\]/);
  writeFileSync(join(repo, "REVIEW.md"), "свой");
  writeFileSync(join(repo, ".github/workflows/retro.yml"), "свой");
  applyUpdate(TEMPLATE, repo, "1.1.1");
  assert.equal(readFileSync(join(repo, "REVIEW.md"), "utf8"), "свой");
  assert.equal(readFileSync(join(repo, ".github/workflows/retro.yml"), "utf8"), "свой");
});

test("файлы пакета копируются как есть — в них нет подстановок {{ИМЯ}}", () => {
  for (const f of kitOwned(TEMPLATE)) {
    if (/\.(md|mjs|json)$/.test(f)) assert.doesNotMatch(readFileSync(join(TEMPLATE, f), "utf8"), /(?<!\$)\{\{[A-Z_]+\}\}/, f);
  }
});

test("ci.yml от init получает гейты приёмочных тестов и полную историю; повтор и чужой ci.yml не меняются", () => {
  const stack = { name: "Node 22, npm", install: ["npm ci"], checks: [{ name: "Тесты", run: "npm test" }], acceptanceCmd: "npx vitest run" };
  const old = ciYaml(stack).replace(/ {8}with:\n {10}fetch-depth: 0\n/, "").replace(/ {6}- name: Приёмочные тесты — гейты\n.*\n/, "").replace(/ {6}- name: Приёмочные тесты — красный до кода\n(.*\n){3}/, "");
  assert.doesNotMatch(old, /check-acceptance/);
  const patched = patchCiYml(old, stack);
  assert.match(patched, /fetch-depth: 0/);
  assert.match(patched, /check-acceptance\.mjs "origin\/.*" --red/);
  assert.equal(patchCiYml(patched, stack), patched);
  assert.equal(patchCiYml("name: ci\nsteps: []\n", stack), "name: ci\nsteps: []\n");
});

test("скрипты пакета импортируют process и console явно — проходят линтер проекта без глобалов Node", () => {
  for (const f of kitOwned(TEMPLATE).filter((f) => f.endsWith(".mjs"))) {
    const text = readFileSync(join(TEMPLATE, f), "utf8");
    for (const name of ["process", "console"]) {
      if (new RegExp(`\\b${name}\\.`).test(text)) assert.match(text, new RegExp(`import ${name} from "node:${name}"`), `${f}: ${name}`);
    }
  }
});

// Сторонние навыки в этих проверках не скачиваются.
process.env.AGENTIC_SDLC_SKILLS_OFFLINE = "1";

test("update в пресете strict ставит состязательного тестировщика и мутационный гейт под стек проекта, без сырых подстановок", () => {
  const repo = mkdtempSync(join(tmpdir(), "adv-"));
  writeFileSync(join(repo, "AGENTS.md"), OLD_AGENTS);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { vitest: "4" } }));
  mkdirSync(join(repo, ".github/workflows"), { recursive: true });
  applyUpdate(TEMPLATE, repo, "1.1.0", undefined, { preset: "strict" });
  const yml = readFileSync(join(repo, ".github/workflows/adversarial.yml"), "utf8");
  assert.doesNotMatch(yml, /(?<!\$)\{\{[A-Z_]+\}\}/);
  assert.match(yml, /ACCEPTANCE_CMD: npx vitest run/);
  assert.match(yml, /Bash\(npx vitest:\*\)/);
  assert.match(yml, /vars\.ADVERSARIAL_MODEL \|\| 'claude-sonnet-5-5'/);
  const mutation = readFileSync(join(repo, ".github/workflows/mutation.yml"), "utf8");
  assert.doesNotMatch(mutation, /(?<!\$)\{\{[A-Z_]+\}\}/);
  assert.match(mutation, /ACCEPTANCE_CMD: npx vitest run/);
});

test("свой mutation.yml проекта (без отметки init) update не трогает", () => {
  const repo = mkdtempSync(join(tmpdir(), "own-"));
  mkdirSync(join(repo, "openspec"), { recursive: true });
  writeFileSync(join(repo, "AGENTS.md"), OLD_AGENTS);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { vitest: "4" } }));
  mkdirSync(join(repo, ".github/workflows"), { recursive: true });
  writeFileSync(join(repo, ".github/workflows/mutation.yml"), "name: mutation\n# Stryker проекта\n");
  applyUpdate(TEMPLATE, repo, "1.1.0");
  assert.equal(readFileSync(join(repo, ".github/workflows/mutation.yml"), "utf8"), "name: mutation\n# Stryker проекта\n");
});

test("update убирает навыки, которые пакет больше не использует, и правит их имена в AGENTS.md", () => {
  const repo = mkdtempSync(join(tmpdir(), "retired-"));
  writeFileSync(join(repo, "AGENTS.md"), "# Правила\n\n- Перед тем как сказать «готово», пройди навык `verification-before-completion`.\n\n## Навыки\n\n| Когда | Навык |\n|---|---|\n| Код | `test-driven-development` |\n| Непонятная поломка | `systematic-debugging` |\n");
  mkdirSync(join(repo, ".agents/skills/test-driven-development"), { recursive: true });
  writeFileSync(join(repo, ".agents/skills/test-driven-development/SKILL.md"), "старый");
  applyUpdate(TEMPLATE, repo, "1.0.0");
  assert.ok(!existsSync(join(repo, ".agents/skills/test-driven-development")));
  assert.ok(existsSync(join(repo, ".agents/skills/anti-slop/SKILL.md")));
  const agents = readFileSync(join(repo, "AGENTS.md"), "utf8");
  assert.doesNotMatch(agents, /test-driven-development|systematic-debugging|verification-before-completion/);
  assert.match(agents, /\| Код \| `karpathy-guidelines`, `anti-slop`, `tdd` \|/);
});

test("субагенты и процесс не ссылаются на убранные навыки", () => {
  for (const f of [".claude/agents/implementer.md", ".claude/agents/test-author.md", ".claude/agents/test-auditor.md", ".agents/skills/sdlc-flow/SKILL.md", "AGENTS.md.tmpl"]) {
    assert.doesNotMatch(readFileSync(join(TEMPLATE, f), "utf8"), /test-driven-development|systematic-debugging|verification-before-completion|Superpowers/, f);
  }
});
