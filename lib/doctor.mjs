// agentic-sdlc doctor: диагностика состояния конвейера в репозитории.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { detectStack } from "./detect.mjs";
import { ownPackSkills, stackPacks } from "./packs.mjs";
import { CONFIG_FILE, readConfig, resolveRepoPreset, validateConfig } from "./presets.mjs";
import { LOCK_FILE, loadManifest, verifyLockfile } from "./skills.mjs";

const RAW_PLACEHOLDER = /(?<!\$)\{\{[A-Z_]+\}\}/;

function defaultGh(args, cwd) {
  return execFileSync("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function addCheck(checks, id, status, title, detail, fix = null) {
  checks.push({ id, status, title, detail, ...(fix ? { fix } : {}) });
}

/**
 * Проверяет здоровье Agentic SDLC в репозитории repoDir.
 * Возвращает { ok, summary: { pass, warn, fail }, preset, stack, checks }.
 */
export function runDoctor({ repoDir, kitDir, version, checkRemote = true, ghRunner = defaultGh }) {
  const checks = [];
  const stack = detectStack(repoDir);
  const cfg = readConfig(repoDir);
  const preset = resolveRepoPreset(repoDir);

  // 1. Git-репозиторий
  const gitTop = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: repoDir, encoding: "utf8" });
  if (gitTop.status !== 0) {
    addCheck(checks, "git-repo", "fail", "Git-репозиторий", "Текущая папка не является git-репозиторием.", "Выполни `git init` или перейди в корень репозитория.");
  } else {
    const dirty = spawnSync("git", ["status", "--porcelain"], { cwd: repoDir, encoding: "utf8" }).stdout.trim();
    if (dirty) addCheck(checks, "git-repo", "warn", "Git-репозиторий", "Есть незакоммиченные изменения в рабочем дереве.");
    else addCheck(checks, "git-repo", "pass", "Git-репозиторий", "Чистое рабочее дерево.");
  }

  // 2. Конфигурация .agentic-sdlc.json + валидация схемы
  if (!cfg) {
    addCheck(
      checks,
      "config",
      "warn",
      `Конфигурация (${CONFIG_FILE})`,
      `Файл ${CONFIG_FILE} не найден — пресет определён эвристически: ${preset.name}.`,
      "Выполни `agentic-sdlc init --force` или создай .agentic-sdlc.json.",
    );
  } else {
    const validation = validateConfig(cfg);
    if (!validation.ok) {
      addCheck(checks, "config", "fail", `Конфигурация (${CONFIG_FILE})`, `Ошибки в ${CONFIG_FILE}: ${validation.errors.join("; ")}.`, `Исправь поля в ${CONFIG_FILE}.`);
    } else if (version && cfg.version && cfg.version !== version) {
      addCheck(
        checks,
        "config",
        "warn",
        `Конфигурация (${CONFIG_FILE})`,
        `Пресет: ${preset.name}, версия в репозитории: ${cfg.version} (текущий CLI: ${version}).`,
        "Запусти `agentic-sdlc update` для обновления пакета.",
      );
    } else {
      addCheck(checks, "config", "pass", `Конфигурация (${CONFIG_FILE})`, `Пресет: ${preset.name}, версия: ${cfg.version ?? version ?? "?"}.`);
    }
  }

  // 3. Основные документы и правила
  const requiredDocs = ["AGENTS.md", "CLAUDE.md", "CODING_STANDARDS.md", "REVIEW.md", ".github/CODEOWNERS", ".github/pull_request_template.md"];
  const missingDocs = requiredDocs.filter((f) => !existsSync(join(repoDir, f)));
  if (missingDocs.length > 0) {
    addCheck(checks, "core-docs", "fail", "Базовые файлы правил", `Отсутствуют: ${missingDocs.join(", ")}.`, "Запусти `agentic-sdlc init` (или `--force`).");
  } else {
    addCheck(checks, "core-docs", "pass", "Базовые файлы правил", `Все ${requiredDocs.length} базовых файлов на месте.`);
  }

  // 4. Симлинк .claude/skills -> ../.agents/skills
  const claudeSkills = join(repoDir, ".claude/skills");
  const stat = lstatSync(claudeSkills, { throwIfNoEntry: false });
  if (!stat) {
    addCheck(checks, "skills-symlink", "fail", "Ссылка .claude/skills", "Отсутствует .claude/skills.", "Создай ссылку `ln -s ../.agents/skills .claude/skills`.");
  } else if (stat.isSymbolicLink() && readlinkSync(claudeSkills) === "../.agents/skills") {
    addCheck(checks, "skills-symlink", "pass", "Ссылка .claude/skills", ".claude/skills → ../.agents/skills.");
  } else {
    addCheck(checks, "skills-symlink", "warn", "Ссылка .claude/skills", ".claude/skills не является ссылкой на ../.agents/skills (навыки Claude и Codex могут разойтись).");
  }

  // 5. Навыки (свои, стековые, устаревшие)
  const skillsDir = join(repoDir, ".agents/skills");
  const ownSkills = ["sdlc-flow", "anti-slop", "card", "support-triage"];
  const packSkills = ownPackSkills(kitDir, stackPacks(stack)).map((s) => s.skill);
  const missingSkills = [...ownSkills, ...packSkills].filter((s) => !existsSync(join(skillsDir, s, "SKILL.md")));
  const manifest = loadManifest(kitDir);
  const retiredPresent = (manifest.retired ?? []).filter((s) => existsSync(join(skillsDir, s)));
  if (missingSkills.length > 0) {
    addCheck(checks, "skills", "fail", "Навыки (.agents/skills)", `Не найдены навыки: ${missingSkills.join(", ")}.`, "Запусти `agentic-sdlc update`.");
  } else if (retiredPresent.length > 0) {
    addCheck(checks, "skills", "warn", "Навыки (.agents/skills)", `Найдены устаревшие навыки: ${retiredPresent.join(", ")}.`, "Запусти `agentic-sdlc update` для очистки.");
  } else if (!existsSync(join(skillsDir, "SOURCES.md"))) {
    addCheck(checks, "skills", "warn", "Навыки (.agents/skills)", "Свои и стековые навыки на месте, но нет SOURCES.md.");
  } else {
    addCheck(checks, "skills", "pass", "Навыки (.agents/skills)", `Установлены базовые и стековые навыки (${stack.name}).`);
  }

  // 6. Целостность сторонних навыков (skills.lock.json + SHA-256)
  const requireLock = cfg?.skills?.frozen === true || preset.frozenSkills === true;
  const lockCheck = verifyLockfile(skillsDir);
  if (lockCheck.missingLock) {
    addCheck(
      checks,
      "skills-lock",
      requireLock ? "fail" : "warn",
      `Целостность навыков (${LOCK_FILE})`,
      `Файл .agents/skills/${LOCK_FILE} не найден${requireLock ? " (обязателен при frozen-skills / пресете strict)" : ""}.`,
      "Запусти `agentic-sdlc skills-upgrade` для фиксации commit SHA и SHA-256 хешей.",
    );
  } else if (lockCheck.invalidLock) {
    addCheck(checks, "skills-lock", "fail", `Целостность навыков (${LOCK_FILE})`, `Файл .agents/skills/${LOCK_FILE} повреждён (невалидный JSON).`, "Пересоздай lockfile командой `agentic-sdlc skills-upgrade`.");
  } else if (!lockCheck.ok) {
    const parts = [];
    if (lockCheck.mismatches.length > 0) parts.push(`изменены файлы (SHA-256 mismatch): ${lockCheck.mismatches.map((m) => m.name).join(", ")}`);
    if (lockCheck.missingDirs.length > 0) parts.push(`отсутствуют папки: ${lockCheck.missingDirs.join(", ")}`);
    addCheck(
      checks,
      "skills-lock",
      "fail",
      `Целостность навыков (${LOCK_FILE})`,
      `Нарушена целостность: ${parts.join("; ")}.`,
      "Восстанови навыки командой `agentic-sdlc update --frozen-skills` или обнови lockfile через `agentic-sdlc skills-upgrade`.",
    );
  } else {
    addCheck(
      checks,
      "skills-lock",
      "pass",
      `Целостность навыков (${LOCK_FILE})`,
      lockCheck.verified > 0 ? `Проверено сторонних навыков по SHA-256: ${lockCheck.verified}.` : `${LOCK_FILE} валиден (сторонних записей: 0).`,
    );
  }

  // 7. Субагенты
  const agents = ["test-author.md", "implementer.md", "test-auditor.md"];
  const missingAgents = agents.filter((a) => !existsSync(join(repoDir, ".claude/agents", a)));
  if (missingAgents.length > 0) {
    addCheck(checks, "subagents", "fail", "Субагенты (.claude/agents)", `Отсутствуют: ${missingAgents.join(", ")}.`, "Запусти `agentic-sdlc update`.");
  } else {
    addCheck(checks, "subagents", "pass", "Субагенты (.claude/agents)", "test-author, implementer, test-auditor на месте.");
  }

  // 8. Хук-охранник guard.mjs + живая проверка
  const guardPath = join(repoDir, ".claude/hooks/guard.mjs");
  const settingsPath = join(repoDir, ".claude/settings.json");
  if (!existsSync(guardPath) || !existsSync(settingsPath)) {
    addCheck(checks, "guard-hook", "fail", "Хук-охранник (guard.mjs)", "Отсутствует .claude/hooks/guard.mjs или .claude/settings.json.", "Запусти `agentic-sdlc update`.");
  } else {
    let settings = null;
    try {
      settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    } catch {
      settings = null;
    }
    const registered = (settings?.hooks?.PreToolUse ?? []).some((e) => (e.hooks ?? []).some((h) => /guard\.mjs/.test(h.command ?? "")));
    if (!registered) {
      addCheck(checks, "guard-hook", "fail", "Хук-охранник (guard.mjs)", "guard.mjs не зарегистрирован в .claude/settings.json (PreToolUse).", "Запусти `agentic-sdlc update`.");
    } else {
      const probe = spawnSync("node", [guardPath], {
        cwd: repoDir,
        input: JSON.stringify({
          hook_event_name: "PreToolUse",
          cwd: repoDir,
          agent_type: "implementer",
          tool_name: "Edit",
          tool_input: { file_path: "src/probe.acceptance.test.ts", old_string: "1", new_string: "2" },
        }),
        encoding: "utf8",
      });
      let denied = false;
      try {
        denied = probe.status === 0 && JSON.parse(probe.stdout).hookSpecificOutput?.permissionDecision === "deny";
      } catch {
        denied = false;
      }
      if (!denied) {
        addCheck(checks, "guard-hook", "fail", "Хук-охранник (guard.mjs)", "guard.mjs не заблокировал тестовую правку приёмочного теста от implementer.", "Проверь .claude/hooks/guard.mjs или обнови пакет.");
      } else {
        addCheck(checks, "guard-hook", "pass", "Хук-охранник (guard.mjs)", "Зарегистрирован в settings.json и корректно блокирует обход приёмочных тестов.");
      }
    }
  }

  // 9. OpenSpec (для standard и strict)
  if (preset.openspec) {
    if (!existsSync(join(repoDir, "openspec/config.yaml"))) {
      addCheck(checks, "openspec", "fail", "OpenSpec", "Отсутствует openspec/config.yaml (обязателен для пресета " + preset.name + ").", "Выполни `agentic-sdlc init --force`.");
    } else {
      addCheck(checks, "openspec", "pass", "OpenSpec", "openspec/config.yaml на месте.");
    }
  } else {
    addCheck(checks, "openspec", "pass", "OpenSpec", "Не требуется для пресета lite.");
  }

  // 10. CI workflows и скрипты по пресету
  const expectedCi = [".github/workflows/ci.yml", ".github/workflows/review.yml", ".github/scripts/check-pr.mjs"];
  if (preset.acceptance) expectedCi.push(".github/scripts/check-acceptance.mjs");
  if (preset.mutation && stack.acceptanceCmd) expectedCi.push(".github/workflows/mutation.yml", ".github/scripts/mutation-check.mjs");
  if (preset.adversarial && stack.acceptanceCmd) expectedCi.push(".github/workflows/adversarial.yml");
  if (preset.retro) expectedCi.push(".github/workflows/retro.yml");
  const missingCi = expectedCi.filter((f) => !existsSync(join(repoDir, f)));
  if (missingCi.length > 0) {
    addCheck(checks, "workflows", "fail", `CI-проверки (пресет ${preset.name})`, `Отсутствуют: ${missingCi.join(", ")}.`, "Запусти `agentic-sdlc update` или `init --force`.");
  } else {
    addCheck(checks, "workflows", "pass", `CI-проверки (пресет ${preset.name})`, `Все ${expectedCi.length} файлов CI и скриптов на месте.`);
  }

  // 11. Неразрешённые плейсхолдеры {{VAR}}
  const scanFiles = [
    "AGENTS.md",
    "openspec/config.yaml",
    "docs/agents/issue-tracker.md",
    ".github/pull_request_template.md",
  ];
  const wfDir = join(repoDir, ".github/workflows");
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir).filter((n) => /\.ya?ml$/.test(n))) scanFiles.push(`.github/workflows/${f}`);
  }
  const leaked = scanFiles.filter((f) => existsSync(join(repoDir, f)) && RAW_PLACEHOLDER.test(readFileSync(join(repoDir, f), "utf8")));
  if (leaked.length > 0) {
    addCheck(checks, "placeholders", "fail", "Подстановки в шаблонах", `Найдены неразрешённые {{ПЕРЕМЕННЫЕ}} в: ${leaked.join(", ")}.`, "Пересоздай файлы через `agentic-sdlc init --force` или заполни вручную.");
  } else {
    addCheck(checks, "placeholders", "pass", "Подстановки в шаблонах", "Сырых плейсхолдеров {{…}} не найдено.");
  }

  // 12. Лимит стоимости и circuit breaker в review.yml
  const reviewPath = join(repoDir, ".github/workflows/review.yml");
  if (existsSync(reviewPath)) {
    const reviewText = readFileSync(reviewPath, "utf8");
    const hasCost = /--max-cost-usd\b/.test(reviewText);
    const hasBreaker = /REVIEW_MAX_ROUNDS|review-circuit-breaker/.test(reviewText);
    if (hasCost && hasBreaker) {
      addCheck(checks, "review-guardrails", "pass", "Лимиты AI-ревьюера", "Настроены --max-cost-usd и circuit breaker (REVIEW_MAX_ROUNDS).");
    } else {
      const missing = [...(!hasCost ? ["--max-cost-usd"] : []), ...(!hasBreaker ? ["circuit breaker (REVIEW_MAX_ROUNDS)"] : [])];
      addCheck(checks, "review-guardrails", "warn", "Лимиты AI-ревьюера", `В review.yml нет: ${missing.join(", ")}.`, "Обнови review.yml или запусти `agentic-sdlc update`.");
    }
  }

  // 13. Удалённые настройки GitHub (опционально)
  if (checkRemote) {
    try {
      const info = JSON.parse(ghRunner(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"], repoDir));
      const vars = JSON.parse(ghRunner(["variable", "list", "--json", "name"], repoDir) || "[]").map((v) => v.name);
      const secrets = JSON.parse(ghRunner(["secret", "list", "--json", "name"], repoDir) || "[]").map((s) => s.name);
      const rulesets = JSON.parse(ghRunner(["api", `repos/${info.nameWithOwner}/rulesets`], repoDir) || "[]");

      const notes = [];
      let status = "pass";
      if (!vars.includes("ISSUE_PREFIX") && cfg?.prefix !== "NONE") {
        status = "warn";
        notes.push("не задана переменная ISSUE_PREFIX");
      }
      if (!secrets.includes("CLAUDE_CODE_OAUTH_TOKEN") && !secrets.includes("ANTHROPIC_API_KEY")) {
        status = "warn";
        notes.push("в секретах репозитория нет CLAUDE_CODE_OAUTH_TOKEN / ANTHROPIC_API_KEY (проверь, задан ли на уровне организации)");
      }
      if (!Array.isArray(rulesets) || rulesets.length === 0) {
        status = "warn";
        notes.push(`нет rulesets защиты ветки ${info.defaultBranchRef?.name ?? "main"}`);
      }
      addCheck(
        checks,
        "github-remote",
        status,
        `GitHub (${info.nameWithOwner})`,
        notes.length > 0 ? notes.join("; ") : "Переменные, секрет Claude и rulesets защиты ветки настроены.",
      );
    } catch {
      addCheck(checks, "github-remote", "warn", "GitHub (удалённые настройки)", "Проверка пропущена: `gh` недоступен или нет доступа к удалённому репозиторию (используй `--local`, чтобы скрыть).");
    }
  }

  const summary = {
    pass: checks.filter((c) => c.status === "pass").length,
    warn: checks.filter((c) => c.status === "warn").length,
    fail: checks.filter((c) => c.status === "fail").length,
  };
  return { ok: summary.fail === 0, summary, preset: preset.name, stack: stack.name, checks };
}

/** Читаемый отчёт doctor для терминала. */
export function formatDoctorReport(report) {
  const icons = { pass: "✓", warn: "!", fail: "✗" };
  const lines = [
    `agentic-sdlc doctor — пресет: ${report.preset}, стек: ${report.stack}`,
    "",
    ...report.checks.flatMap((c) => [
      `${icons[c.status]} ${c.title}: ${c.detail}`,
      ...(c.fix ? [`  → ${c.fix}`] : []),
    ]),
    "",
    `Итого: ${report.summary.pass} ok, ${report.summary.warn} предупреждений, ${report.summary.fail} ошибок.`,
  ];
  return lines.join("\n");
}
