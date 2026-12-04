// agentic-sdlc update: новая версия пакета исполнителя в уже подключённом репозитории.
// Файлы пакета (навыки, субагенты, хук, скрипты проверок) заменяются целиком. Файлы проекта
// (AGENTS.md, review.yml, .claude/settings.json) правятся точечно: только куски пакета, остальное — как было.
// ci.yml, CODING_STANDARDS.md, REVIEW.md, openspec/config.yaml и CODEOWNERS после init принадлежат проекту — не трогаем.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ACCEPTANCE_GATES_STEP, REVIEW_VERDICT_STEPS, acceptanceRedStep, acceptanceRunner, claudeAuthInput, detectStack, installStepsYaml } from "./detect.mjs";
import { installPacks, stackPacks, stackSkillsSection } from "./packs.mjs";
import { getPreset, readConfig, resolveRepoPreset, writeConfig } from "./presets.mjs";
import { render, templateFiles } from "./render.mjs";
import { buildLockfile, fetchSkills, loadManifest, manifestSkills, readLockfile, sourcesMd, writeLockfile } from "./skills.mjs";

const OWN_MARKER = "Поставлено agentic-sdlc init";

/** Файлы и папки пакета: заменяются целиком. Пути — в репозитории. */
export function kitOwned(templateDir) {
  return templateFiles(templateDir)
    .map((f) => f.dest)
    .filter(
      (d) =>
        d.startsWith(".agents/skills/") ||
        d.startsWith(".claude/agents/") ||
        d === ".claude/hooks/guard.mjs" ||
        d === ".github/scripts/check-pr.mjs" ||
        d === ".github/scripts/check-acceptance.mjs" ||
        d === ".github/scripts/mutation-check.mjs",
    );
}

const IF_PRESENT = [".github/scripts/check-pr.mjs"];

/** Раздел «## Роли и модели» из шаблона AGENTS.md — в нём нет подстановок. */
export function rolesSection(agentsTemplate) {
  const start = agentsTemplate.indexOf("## Роли и модели");
  if (start < 0) throw new Error("в шаблоне AGENTS.md нет раздела «Роли и модели»");
  const end = agentsTemplate.indexOf("\n## ", start + 1);
  return agentsTemplate.slice(start, end < 0 ? undefined : end + 1).trimEnd() + "\n";
}

const FLOW_ROW = "| Любая задача с кодом или спекой: шаги, субагенты, приёмка, сдача | `sdlc-flow` |";
const SUPPORT_ROW = "| Карточка поддержки (метка `support` / `Поддержка`): триаж без правок кода | `support-triage` |";

/** AGENTS.md проекта: раздел ролей (вставить или заменить), строки sdlc-flow и support-triage в таблице навыков, версия пакета. */
export function patchAgentsMd(text, roles, version, stackSkills = "") {
  let out = text;
  if (stackSkills) {
    const start = out.indexOf("## Навыки стека");
    if (start >= 0) {
      const end = out.indexOf("\n## ", start + 1);
      out = out.slice(0, start) + stackSkills + (end < 0 ? "" : `\n${out.slice(end + 1)}`);
    } else {
      const skills = out.indexOf("## Навыки\n");
      out = skills >= 0 ? `${out.slice(0, skills)}${stackSkills}\n${out.slice(skills)}` : `${out.trimEnd()}\n\n${stackSkills}`;
    }
  }
  const at = out.indexOf("## Роли и модели");
  if (at >= 0) {
    const end = out.indexOf("\n## ", at + 1);
    out = out.slice(0, at) + roles + (end < 0 ? "" : `\n${out.slice(end + 1)}`);
  } else {
    const stack = out.indexOf("## Навыки стека");
    const skills = stack >= 0 ? stack : out.indexOf("## Навыки\n");
    out = skills >= 0 ? `${out.slice(0, skills)}${roles}\n${out.slice(skills)}` : `${out.trimEnd()}\n\n${roles}`;
  }
  if (!out.includes(FLOW_ROW)) {
    out = out.replace(/(\| Когда \| Навык \|\n\|---\|---\|\n)/, `$1${FLOW_ROW}\n`);
  }
  if (!out.includes(SUPPORT_ROW)) out = out.replace(`${FLOW_ROW}\n`, `${FLOW_ROW}\n${SUPPORT_ROW}\n`);
  out = out.replace(
    "Открой PR со спекой и остановись. Кода в этом PR нет.",
    "`test-author` добавляет приёмочные тесты\n  текстом в `acceptance.md` изменения. Открой PR со спекой и тестами и остановись. Кода в этом PR нет.",
  );
  // Устаревшие имена навыков заменяются на актуальные.
  out = out.replace("пройди навык `verification-before-completion`", "пройди раздел «Сдача» навыка `sdlc-flow`");
  out = out.replace("| Код | `test-driven-development` |", "| Код | `karpathy-guidelines`, `anti-slop`, `tdd` |");
  out = out.replace("| Непонятная поломка | `systematic-debugging` |", "| Непонятная поломка | `diagnosing-bugs` |");
  out = out.replace(
    "- **Спека уже в `main`.** Выполняй `tasks.md`, открой PR с кодом.",
    "- **Спека уже в `main`.** `test-author` переносит тесты из `acceptance.md` в файлы как утверждены, затем выполняй\n  `tasks.md`, открой PR с кодом.",
  );
  out = out.replace(
    /Правила и проверки поставлены `agentic-sdlc init` \(([^)]+)\)[.,][^\n]*/,
    (_, initVersion) => `Правила и проверки поставлены \`agentic-sdlc init\` (${initVersion}), пакет исполнителя — \`agentic-sdlc update\` (${version}).`,
  );
  return out;
}

/** review.yml проекта: модель ревьюера и лимит стоимости (если ещё не заданы), защита приёмочных тестов, REVIEW.md и итог ревью. */
export function patchReviewYml(text) {
  let out = text;
  if (!out.includes("Не трогай приёмочные тесты")) {
    out = out.replace(/^(\s*)- Не трогай `openspec\/specs\/`, /m, "$1- Не трогай приёмочные тесты (файлы с `acceptance` в имени — их меняет только автор тестов),\n$1  `openspec/specs/`, ");
  }
  if (!out.includes("REVIEW.md")) {
    out = out.replace(/^(\s*)1\. Прочитай `CODING_STANDARDS\.md`, `AGENTS\.md`, /m, "$11. Прочитай `REVIEW.md` (как ревьюить этот репозиторий), `CODING_STANDARDS.md`, `AGENTS.md`, ");
    out = out.replace(
      /^(\s*)2\. Проведи ревью по навыку `\.agents\/skills\/code-review\/SKILL\.md`: /m,
      "$12. Проведи ревью по `REVIEW.md`: три прохода (ошибки, безопасность, соответствие), важность замечаний.\n$1   Приёмы — навык `.agents/skills/code-review/SKILL.md`: ",
    );
    out = out.replace(/^(\s*)(затем `gh pr edit [^\n]+ --body-file \/tmp\/body\.md`\.)\n/m, (_, indent, line) => {
      const step = indent.slice(3);
      return `${indent}${line}\n${step}6. Итог — файл \`/tmp/review-findings.json\` по разделу «Итог ревью» \`REVIEW.md\`.\n`;
    });
    out = out.replace(/^(\s*)run: echo "BEFORE=\$\(git rev-parse HEAD\)" >> "\$GITHUB_ENV"$/m, (_, indent) => `${indent}run: |\n${indent}  echo "BEFORE=$(git rev-parse HEAD)" >> "$GITHUB_ENV"\n${indent}  rm -f /tmp/review-findings.json`);
  }
  if (!out.includes("- name: Итог ревью")) out = `${out.trimEnd()}\n${REVIEW_VERDICT_STEPS}`;
  if (!/--max-cost-usd\b/.test(out)) {
    out = out.replace(/^(\s*)(--max-turns\s+\d+)$/m, "$1$2\n$1--max-cost-usd ${{ vars.REVIEW_MAX_COST_USD || '5' }}");
  }
  if (/--model\b/.test(out)) return out;
  return out.replace(/^(\s*)claude_args: \|\n(\s*)/m, (_, indent, inner) => `${indent}claude_args: |\n${inner}--model \${{ vars.REVIEW_MODEL || 'claude-opus-5-5' }}\n${inner}--effort medium\n${inner}`);
}

/**
 * ci.yml, собранный init: гейты приёмочных тестов (и «красный → зелёный», если у стека есть команда прогона файлов)
 * перед проверкой спек, полная история в checkout. Свой ci.yml проекта (без отметки init) не трогаем.
 */
export function patchCiYml(text, stack) {
  if (!text.includes(OWN_MARKER) || text.includes("check-acceptance.mjs")) return text;
  let out = text.replace(/^( {6}- uses: actions\/checkout@v4)\n(?! {8}with:)/m, "$1\n        with:\n          fetch-depth: 0\n");
  out = out.replace(/^( {6}- name: Спеки OpenSpec)/m, `${ACCEPTANCE_GATES_STEP}\n${acceptanceRedStep(stack)}$1`);
  return out;
}

/**
 * .claude/settings.json проекта: modelSettings, хук пакета и extraAllowedDomains из .agentic-sdlc.json
 * поверх своих ключей; прежний хук пакета и домены не дублируются.
 */
export function mergeSettings(existing, kit, config = null) {
  const out = { ...existing };
  out.modelSettings = { ...(existing.modelSettings ?? {}), ...kit.modelSettings };
  const own = (existing.hooks?.PreToolUse ?? []).filter((entry) => !(entry.hooks ?? []).some((h) => /guard\.mjs/.test(h.command ?? "")));
  out.hooks = { ...(existing.hooks ?? {}), PreToolUse: [...own, ...kit.hooks.PreToolUse] };
  const extraDomains = config?.sandbox?.extraAllowedDomains ?? [];
  if (Array.isArray(extraDomains) && extraDomains.length > 0) {
    const prev = existing.sandbox?.network?.allowedDomains ?? [];
    out.sandbox = {
      ...(existing.sandbox ?? {}),
      network: {
        ...(existing.sandbox?.network ?? {}),
        allowedDomains: [...new Set([...prev, ...extraDomains])],
      },
    };
  }
  return out;
}

/** Определяет способ авторизации Claude из уже установленного review.yml, чтобы update его сохранил. */
function detectAuth(repoDir) {
  const reviewPath = join(repoDir, ".github/workflows/review.yml");
  if (existsSync(reviewPath) && readFileSync(reviewPath, "utf8").includes("anthropic_api_key:")) return "api-key";
  return "oauth";
}

/** Применяет пакет к репозиторию с учётом пресета и политики .agentic-sdlc.json. */
export function applyUpdate(templateDir, repoDir, version, kitDir = dirname(templateDir), { fetch = fetchSkills, preset: presetArg, frozen: frozenArg } = {}) {
  const touched = [];
  const stack = detectStack(repoDir);
  const packs = stackPacks(stack);
  const manifest = loadManifest(kitDir);
  const authInput = claudeAuthInput(detectAuth(repoDir));
  const existingCfg = readConfig(repoDir);
  const validCfg = existingCfg && !existingCfg._invalid ? existingCfg : null;
  const preset = presetArg ? getPreset(presetArg) : resolveRepoPreset(repoDir);
  if (!preset) throw new Error(`Неизвестный пресет: «${presetArg}»`);

  // Навыки пакета заменяются папками целиком: удалённые из навыка файлы не остаются.
  const skillDirs = new Set(kitOwned(templateDir).filter((d) => d.startsWith(".agents/skills/")).map((d) => d.split("/").slice(0, 3).join("/")));
  for (const dir of skillDirs) {
    if (dir.split("/").length === 3 && !dir.endsWith(".md")) rmSync(join(repoDir, dir), { recursive: true, force: true });
  }
  for (const dest of kitOwned(templateDir)) {
    const target = join(repoDir, dest);
    if (IF_PRESENT.includes(dest) && !existsSync(target)) continue;
    if (dest === ".github/scripts/check-acceptance.mjs" && !preset.acceptance) continue;
    if (dest === ".github/scripts/mutation-check.mjs" && !preset.mutation) continue;
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(templateDir, dest), target);
    touched.push(dest);
  }

  const skillsDir = join(repoDir, ".agents/skills");
  const ownPack = installPacks(kitDir, skillsDir, packs);
  for (const skill of ownPack) touched.push(`.agents/skills/${skill.skill}/`);
  const own = [...new Set(kitOwned(templateDir).filter((d) => d.startsWith(".agents/skills/")).map((d) => d.split("/")[2])), ...ownPack.map((s) => s.skill)];

  // Навыки, которые пакет больше не использует, убираются: устаревшая инструкция хуже отсутствующей.
  for (const name of manifest.retired ?? []) {
    if (existsSync(join(skillsDir, name))) {
      rmSync(join(skillsDir, name), { recursive: true, force: true });
      touched.push(`.agents/skills/${name}/ (удалён)`);
    }
  }

  const existingLock = readLockfile(skillsDir);
  const frozen = frozenArg ?? (validCfg?.skills?.frozen === true && existingLock !== null);
  const { installed, failed } = fetch(manifest, manifestSkills(manifest, packs.map((p) => p.name)), skillsDir, { lock: existingLock, frozen });
  if (!frozen && installed.length > 0) {
    writeLockfile(skillsDir, buildLockfile({ installed, version, previous: existingLock }));
    touched.push(".agents/skills/skills.lock.json");
  }
  writeFileSync(join(skillsDir, "SOURCES.md"), sourcesMd({ own, installed, failed, version, frozen }));

  const settingsPath = join(repoDir, ".claude/settings.json");
  const kitSettings = JSON.parse(readFileSync(join(templateDir, ".claude/settings.json"), "utf8"));
  const current = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : {};
  writeFileSync(settingsPath, `${JSON.stringify(mergeSettings(current, kitSettings, validCfg), null, 2)}\n`);
  touched.push(".claude/settings.json");

  const agentsPath = join(repoDir, "AGENTS.md");
  if (existsSync(agentsPath)) {
    const roles = rolesSection(readFileSync(join(templateDir, "AGENTS.md.tmpl"), "utf8"));
    writeFileSync(agentsPath, patchAgentsMd(readFileSync(agentsPath, "utf8"), roles, version, stackSkillsSection(kitDir, packs, manifest)));
    touched.push("AGENTS.md");
  }

  const ciPath = join(repoDir, ".github/workflows/ci.yml");
  if (existsSync(ciPath) && preset.acceptance) {
    writeFileSync(ciPath, patchCiYml(readFileSync(ciPath, "utf8"), stack));
    touched.push(".github/workflows/ci.yml");
  }

  // Проверки пакета, собранные под стек и пресет: ставим или обновляем свои (с отметкой init),
  // если у стека есть команда прогона файлов. Переписанные проектом (без отметки) не трогаем.
  const mutationMin = presetArg ? preset.mutationMin : (validCfg?.ci?.mutationMin ?? preset.mutationMin);
  const stackWorkflows = [
    ...(preset.mutation ? ["mutation.yml"] : []),
    ...(preset.adversarial ? ["adversarial.yml"] : []),
  ];
  for (const name of stackWorkflows) {
    const path = join(repoDir, ".github/workflows", name);
    const ownWorkflow = !existsSync(path) || readFileSync(path, "utf8").includes(OWN_MARKER);
    if (!ownWorkflow || !stack.acceptanceCmd) continue;
    const vars = {
      ACCEPTANCE_CMD: stack.acceptanceCmd,
      ACCEPTANCE_RUNNER: acceptanceRunner(stack),
      INSTALL_STEPS: installStepsYaml(stack),
      CLAUDE_AUTH_INPUT: authInput,
      MUTATION_MIN: String(mutationMin),
    };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, render(readFileSync(join(templateDir, ".github/workflows", name), "utf8"), vars));
    touched.push(`.github/workflows/${name}`);
  }

  const reviewPath = join(repoDir, ".github/workflows/review.yml");
  if (existsSync(reviewPath)) {
    writeFileSync(reviewPath, patchReviewYml(readFileSync(reviewPath, "utf8")));
    touched.push(".github/workflows/review.yml");
    if (!existsSync(join(repoDir, "REVIEW.md"))) {
      cpSync(join(templateDir, "REVIEW.md"), join(repoDir, "REVIEW.md"));
      touched.push("REVIEW.md");
    }
    if (preset.retro) {
      const retroPath = join(repoDir, ".github/workflows/retro.yml");
      if (!existsSync(retroPath) || readFileSync(retroPath, "utf8").includes(OWN_MARKER)) {
        writeFileSync(retroPath, render(readFileSync(join(templateDir, ".github/workflows/retro.yml"), "utf8"), { CLAUDE_AUTH_INPUT: authInput }));
        touched.push(".github/workflows/retro.yml");
      }
    }
  }

  if (validCfg) {
    const nextCfg = {
      ...validCfg,
      version,
      preset: preset.name,
      ...(presetArg ? { ci: { ...(validCfg.ci ?? {}), mutationMin: preset.mutationMin }, skills: { ...(validCfg.skills ?? {}), frozen: preset.frozenSkills } } : {}),
    };
    writeConfig(repoDir, nextCfg);
    touched.push(".agentic-sdlc.json");
  }

  touched.failed = failed;
  return touched;
}
