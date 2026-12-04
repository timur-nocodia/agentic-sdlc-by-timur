#!/usr/bin/env node
// agentic-sdlc — CLI универсального конвейера агентской разработки (Agentic SDLC).
// Запуск в корне репозитория: npx github:timur-nocodia/agentic-sdlc-by-timur init
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { OPENSPEC, REVIEW_VERDICT_STEPS, acceptanceRunner, ciYaml, claudeAuthInput, commandsTable, detectStack, installStepsYaml } from "../lib/detect.mjs";
import { formatDoctorReport, runDoctor } from "../lib/doctor.mjs";
import { SUPPORTED_HARNESSES, exportHarnesses } from "../lib/harnesses.mjs";
import { installHome } from "../lib/home.mjs";
import { collectMetrics, formatMetricsMarkdown } from "../lib/metrics.mjs";
import { installPacks, ownPackSkills, stackPacks, stackSkillsSection } from "../lib/packs.mjs";
import { DEFAULT_PRESET, PRESETS, buildConfig, getPreset, templateSkipList, writeConfig } from "../lib/presets.mjs";
import { conflicts, render, writeTemplate } from "../lib/render.mjs";
import { buildLockfile, diffSkillsLock, fetchSkills, loadManifest, manifestSkills, readLockfile, sourcesMd, writeLockfile } from "../lib/skills.mjs";
import { initState, listStates, readState, recordAudit, resumeHint, setPhase } from "../lib/state.mjs";
import { applyUpdate } from "../lib/update.mjs";

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMPLATE = join(KIT, "template");
const VERSION = JSON.parse(readFileSync(join(KIT, "package.json"), "utf8")).version;
const OPENSPEC_WORKFLOWS = ["propose", "explore", "new", "continue", "apply", "update", "ff", "sync", "archive", "bulk-archive", "verify", "onboard"];

const TRACKERS = {
  github: { name: "GitHub Issues", defaultPrefix: "#", exampleId: "#123" },
  linear: { name: "Linear", defaultPrefix: "", exampleId: "PROJ-123" },
  jira: { name: "Jira", defaultPrefix: "", exampleId: "PROJ-123" },
  custom: { name: "Трекер задач", defaultPrefix: "", exampleId: "TASK-123" },
  none: { name: "Без трекера", defaultPrefix: "NONE", exampleId: "" },
};

const HELP = `agentic-sdlc ${VERSION}

  init            подготовить текущий репозиторий к агентскому SDLC-конвейеру
  update          обновить пакет исполнителя в уже подключённом репозитории (ветка / PR)
  skills-upgrade  осознанно обновить сторонние навыки и переписать skills.lock.json с отчётом diff
  export-agents   экспортировать роли (test-author, implementer, test-auditor) под Codex, Gemini, Cursor
  state           управлять durable-чекпоинтами задач (.agentic-sdlc/state/<id>.json)
  metrics         посчитать метрики SLO и покрытие AI Provenance trailers по git и чекпоинтам
  doctor          проверить здоровье конвейера, целостность skills.lock.json, хуков, CI и настроек
  home            поставить пакет в домашнюю папку (~/.claude): Claude Code готов в любом проекте

Ключи init:
  --preset <уровень>    сложность конвейера: lite, standard (по умолчанию), strict
  --tracker <тип>       трекер задач: github (по умолчанию), linear, jira, custom, none
  --prefix <KEY>        префикс задачи для PR: "#" для GitHub Issues, "PROJ" для Linear/Jira, "NONE" — без префикса
  --project <имя>       название проекта (по умолчанию — имя репозитория)
  --description <текст> что это за проект, одной фразой
  --auth <тип>          авторизация Claude в CI: oauth (CLAUDE_CODE_OAUTH_TOKEN, по умолчанию) или api-key (ANTHROPIC_API_KEY)
  --runner <метка>      раннер GitHub Actions (по умолчанию ubuntu-latest; сохраняется в переменную RUNS_ON)
  --harnesses <список>  опционально: сразу экспортировать роли под codex,gemini,cursor (или all)
  --bot <username>      опционально: пригласить GitHub-бота коллаборатором с правом push
  --frozen-skills       ставить сторонние навыки строго по существующему skills.lock.json с проверкой SHA-256
  --yes                 не спрашивать подтверждение
  --local               только файлы и коммит: без пуша и настроек GitHub (работает даже без gh)
  --force               перезаписать AGENTS.md, CLAUDE.md и прочие файлы конвейера, если они уже есть

Ключи update:
  --task <ID>           номер задачи для названия PR (например, PROJ-123 или #42; без него — только коммит в ветке)
  --preset <уровень>    переключить пресет репозитория (lite / standard / strict)
  --frozen-skills       не обновлять сторонние навыки до HEAD — сверять строго по skills.lock.json

Ключи skills-upgrade:
  --dry-run             показать доступные обновления сторонних навыков без изменения файлов

Ключи export-agents:
  --target <список>     codex, gemini, cursor или all (по умолчанию all)

Ключи state:
  state init <id> [--kind feature|bug] [--change <имя>] [--force]
  state show <id> [--json]
  state set <id> <phase> [--tests-commit <sha>] [--note <текст>]
  state audit <id> <PASS|RETURN> [--note <текст>]
  state list [--json]

Ключи metrics:
  --since <период>      окно git log (по умолчанию "30 days ago", или "all")
  --json                вывести метрики в формате JSON

Ключи doctor:
  --local               не проверять удалённые настройки GitHub (переменные, секреты, rulesets)
  --json                вывести отчёт в формате JSON

Ключи home:
  --hook                хук-охранник во всех проектах пользователя
  --models              уровни рассуждений по моделям: Opus 5.5 — medium, Sonnet 5.5 — high
  --pipeline            режим автономного конвейера: ведущий не пишет код сам, команды — в песочнице (для ВМ агентов)
  --frozen-skills       ставить сторонние навыки строго по ~/.claude/skills/skills.lock.json`;

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], ...opts }).trim();
}

function die(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) out._.push(a);
    else if (["yes", "local", "force", "help", "dry-run", "hook", "models", "pipeline", "json", "frozen-skills"].includes(a.slice(2))) out[a.slice(2)] = true;
    else out[a.slice(2)] = argv[++i];
  }
  return out;
}

async function ask(rl, question, fallback) {
  if (!rl) return fallback;
  const answer = (await rl.question(fallback ? `${question} [${fallback}]: ` : `${question}: `)).trim();
  return answer || fallback;
}

function ensureSkillsSymlink(repoDir) {
  const claudeSkills = join(repoDir, ".claude", "skills");
  if (existsSync(claudeSkills) && !lstatSync(claudeSkills).isSymbolicLink()) rmSync(claudeSkills, { recursive: true, force: true });
  if (!lstatSync(claudeSkills, { throwIfNoEntry: false })) {
    mkdirSync(join(repoDir, ".claude"), { recursive: true });
    symlinkSync("../.agents/skills", claudeSkills);
  }
}

function openspecInit(repoDir) {
  const xdg = mkdtempSync(join(tmpdir(), "sdlc-openspec-"));
  const env = { ...process.env, XDG_CONFIG_HOME: xdg, OPENSPEC_TELEMETRY: "0" };
  const run = (...args) => execFileSync("npx", ["-y", "@fission-ai/openspec@1.14.0", ...args], { cwd: repoDir, env, stdio: ["ignore", "pipe", "pipe"] });
  run("config", "set", "profile", "custom");
  run("config", "set", "workflows", JSON.stringify(OPENSPEC_WORKFLOWS));
  run("init", "--tools", "claude,codex", "--language", "Russian", "--no-animation", "--no-copilot-cloud", ".");
  rmSync(xdg, { recursive: true, force: true });
  ensureSkillsSymlink(repoDir);
}

function reportSkills({ installed, failed }) {
  if (installed.length > 0) console.log(`✓ навыков из источников: ${installed.length}`);
  for (const f of failed) console.log(`• не взят навык ${f.name}: ${f.reason}`);
}

function applyRuleset(repo, branch) {
  const rules = JSON.parse(readFileSync(join(TEMPLATE, "ruleset-main.json"), "utf8"));
  rules.name = `${branch} (agentic-sdlc)`;
  rules.conditions.ref_name.include = [`refs/heads/${branch}`];
  const file = join(mkdtempSync(join(tmpdir(), "sdlc-ruleset-")), "ruleset.json");
  writeFileSync(file, JSON.stringify(rules));
  const existing = sh("gh", ["api", `repos/${repo}/rulesets`, "-q", `.[] | select(.name=="${rules.name}") | .id`]);
  if (existing) sh("gh", ["api", "-X", "PUT", `repos/${repo}/rulesets/${existing}`, "--input", file]);
  else sh("gh", ["api", "-X", "POST", `repos/${repo}/rulesets`, "--input", file]);
}

function resolveRepoInfo(repoDir, local) {
  try {
    const info = JSON.parse(sh("gh", ["repo", "view", "--json", "nameWithOwner,description,viewerPermission,defaultBranchRef,name"]));
    const login = sh("gh", ["api", "user", "-q", ".login"]);
    return { info, login };
  } catch (err) {
    if (!local) die(`не удалось прочитать репозиторий через gh (выполни gh auth login или используй --local): ${err.message}`);
    const name = basename(repoDir);
    const branch = (() => {
      try {
        return sh("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
      } catch {
        return "main";
      }
    })();
    const gitUser = (() => {
      try {
        return sh("git", ["config", "user.name"]).replace(/\s+/g, "-").toLowerCase();
      } catch {
        return "owner";
      }
    })();
    return {
      info: { nameWithOwner: name, description: "", viewerPermission: "ADMIN", defaultBranchRef: { name: branch }, name },
      login: gitUser || "owner",
    };
  }
}

function formatTaskExample(prefix) {
  if (prefix === "NONE") return "Что сделано";
  if (prefix === "#") return "[#123] Что сделано";
  return `[${prefix}-123] Что сделано`;
}

function formatTaskIdExample(prefix) {
  if (prefix === "NONE") return "номер задачи (если есть)";
  if (prefix === "#") return "#123";
  return `${prefix}-123`;
}

async function init(args) {
  const repoDir = process.cwd();
  let top;
  try {
    top = sh("git", ["rev-parse", "--show-toplevel"]);
  } catch {
    die("это не git-репозиторий. Запусти в корне репозитория проекта.");
  }
  if (top !== repoDir) die(`запусти в корне репозитория: ${top}`);
  if (sh("git", ["status", "--porcelain"])) die("в репозитории есть незакоммиченные изменения — закоммить или спрячь их.");

  const { info, login } = resolveRepoInfo(repoDir, !!args.local);
  if (!args.local && info.viewerPermission !== "ADMIN") die(`нужны права администратора ${info.nameWithOwner} (сейчас: ${info.viewerPermission}).`);

  const rl = args.yes ? null : createInterface({ input: process.stdin, output: process.stdout });
  const presetName = String(args.preset ?? (await ask(rl, "Пресет конвейера (lite / standard / strict)", DEFAULT_PRESET))).toLowerCase();
  const preset = getPreset(presetName);
  if (!preset) die(`неизвестный пресет «${presetName}». Доступно: ${Object.keys(PRESETS).join(", ")}`);

  const trackerKey = String(args.tracker ?? (await ask(rl, "Трекер задач (github / linear / jira / custom / none)", "github"))).toLowerCase();
  const tracker = TRACKERS[trackerKey];
  if (!tracker) die(`неизвестный трекер «${trackerKey}». Доступно: ${Object.keys(TRACKERS).join(", ")}`);

  let prefix = args.prefix ?? args.team;
  if (prefix === undefined) {
    if (trackerKey === "github") prefix = "#";
    else if (trackerKey === "none") prefix = "NONE";
    else prefix = await ask(rl, `Префикс задач ${tracker.name} (для номера вида PROJ-123)`, "");
  }
  prefix = prefix === "#" ? "#" : String(prefix).toUpperCase();
  if (prefix !== "#" && prefix !== "NONE" && !/^[A-Z][A-Z0-9]*$/.test(prefix)) {
    die(`неверный префикс задач: «${prefix}» (допустимы "#", "NONE" или латинский ключ вида PROJ)`);
  }

  const auth = String(args.auth ?? "oauth").toLowerCase();
  if (!["oauth", "api-key"].includes(auth)) die(`неверный --auth «${auth}». Доступно: oauth, api-key`);

  const project = args.project ?? (await ask(rl, "Название проекта", info.name));
  const description = args.description ?? (await ask(rl, "Что это за проект, одной фразой", info.description || ""));
  if (!description) die("нужно описание проекта одной фразой (--description).");

  const stack = detectStack(repoDir);
  const skip = templateSkipList(preset, stack);
  const busy = conflicts(TEMPLATE, repoDir, { skip });
  if (busy.length > 0 && !args.force) die(`уже есть: ${busy.join(", ")}. Перезаписать — --force.`);

  const runnerNote = args.runner ? `Раннер CI: ${args.runner}` : "Раннер CI: ubuntu-latest (переопределяется переменной RUNS_ON)";
  const botNote = args.bot ? `, приглашение бота ${args.bot}` : "";
  console.log(`
Репозиторий: ${info.nameWithOwner} (ветка ${info.defaultBranchRef.name})
Владелец проекта: @${login}
Пресет: ${preset.name} — ${preset.about}
Трекер: ${tracker.name} (проект «${project}», префикс PR: ${prefix === "NONE" ? "не требуется" : prefix})
Авторизация Claude в CI: ${auth === "api-key" ? "ANTHROPIC_API_KEY" : "CLAUDE_CODE_OAUTH_TOKEN"}
${runnerNote}
Стек: ${stack.name}; проверки CI: ${stack.checks.map((c) => c.run).join(", ") || "только оформление PR" + (preset.openspec ? " и спеки" : "") + " — впиши команды в AGENTS.md"}
${args.local ? "Режим --local: только файлы и коммит." : `Будет: коммит в ветку по умолчанию, настройка переменных и защиты ветки${botNote}.`}`);
  if (rl && !/^(y|yes|д|да)$/i.test(await ask(rl, "Продолжить? (да/нет)", "нет"))) die("отменено.");

  if (preset.openspec) {
    console.log("→ OpenSpec");
    openspecInit(repoDir);
  } else {
    ensureSkillsSymlink(repoDir);
  }

  console.log("→ правила, навыки, проверки");
  const vars = {
    REPO: info.nameWithOwner,
    DESCRIPTION: description,
    STACK: stack.name,
    OWNER: `@${login}`,
    TRACKER_NAME: tracker.name,
    ISSUE_PREFIX: prefix,
    TASK_ID_EXAMPLE: formatTaskIdExample(prefix),
    PR_TITLE_EXAMPLE: formatTaskExample(prefix),
    PROJECT: project,
    OPENSPEC,
    COMMANDS_TABLE: commandsTable(stack),
    REVIEW_CHECKS: stack.reviewChecks,
    INSTALL_STEPS: installStepsYaml(stack),
    KIT_VERSION: VERSION,
    STACK_SKILLS: stackSkillsSection(KIT, stackPacks(stack), loadManifest(KIT)),
    ACCEPTANCE_CMD: stack.acceptanceCmd ?? "",
    ACCEPTANCE_RUNNER: acceptanceRunner(stack),
    REVIEW_VERDICT_STEPS,
    CLAUDE_AUTH_INPUT: claudeAuthInput(auth),
    MUTATION_MIN: String(preset.mutationMin),
  };
  writeTemplate(TEMPLATE, repoDir, vars, { skip });
  if (args.harnesses) {
    const targets = String(args.harnesses).split(",").map((s) => s.trim()).filter(Boolean);
    const exported = exportHarnesses({ agentsDir: join(TEMPLATE, ".claude/agents"), repoDir, targets });
    console.log(`✓ экспорт ролей (${targets.join(", ")}): ${exported.length} файлов`);
  }
  const skillsDir = join(repoDir, ".agents", "skills");
  const packs = stackPacks(stack);
  const packSkills = installPacks(KIT, skillsDir, packs);
  if (packSkills.length > 0) console.log(`✓ навыки стека: ${packSkills.map((s) => s.name).join(", ")}`);
  console.log("→ сторонние навыки из их репозиториев");
  const manifest = loadManifest(KIT);
  const frozen = !!args["frozen-skills"];
  const existingLock = readLockfile(skillsDir);
  const fetched = fetchSkills(manifest, manifestSkills(manifest, packs.map((p) => p.name)), skillsDir, { lock: existingLock, frozen });
  if (!frozen) {
    writeLockfile(skillsDir, buildLockfile({ installed: fetched.installed, version: VERSION, previous: existingLock }));
  }
  writeFileSync(join(skillsDir, "SOURCES.md"), sourcesMd({ own: ["anti-slop", "card", "sdlc-flow", "support-triage", ...packSkills.map((s) => s.skill)], ...fetched, version: VERSION, frozen }));
  reportSkills(fetched);
  writeFileSync(join(repoDir, ".github", "workflows", "ci.yml"), ciYaml(stack, { preset }));
  writeFileSync(join(repoDir, ".github", "CODEOWNERS"), `* @${login}\n`);
  writeConfig(
    repoDir,
    buildConfig({
      version: VERSION,
      preset,
      tracker: trackerKey,
      prefix,
      auth,
      stack: stack.kind ?? "unknown",
      runner: args.runner ?? "ubuntu-latest",
      frozen: frozen || preset.frozenSkills,
    }),
  );

  sh("git", ["add", "-A"]);
  sh("git", ["commit", "-q", "-m", `Подключение к конвейеру Agentic SDLC (agentic-sdlc ${VERSION}, пресет ${preset.name})`]);
  console.log("✓ коммит готов");
  if (args.local) {
    rl?.close();
    console.log("Режим --local: пуш и настройки GitHub пропущены.");
    return;
  }

  const branch = info.defaultBranchRef.name;
  sh("git", ["push", "-q", "origin", `HEAD:${branch}`]);
  console.log(`✓ запушено в ${branch}`);

  sh("gh", ["variable", "set", "ISSUE_PREFIX", "--body", prefix]);
  if (args.runner) {
    sh("gh", ["variable", "set", "RUNS_ON", "--body", args.runner]);
    console.log(`✓ переменная RUNS_ON=${args.runner}`);
  }

  if (auth === "api-key") {
    const apiKey = process.env.ANTHROPIC_API_KEY ?? "";
    if (apiKey) {
      sh("gh", ["secret", "set", "ANTHROPIC_API_KEY"], { input: apiKey });
      console.log("✓ секрет ANTHROPIC_API_KEY задан из окружения");
    } else {
      console.log("• задай секрет репозитория или организации ANTHROPIC_API_KEY для AI-ревьюера");
    }
  } else {
    const token = process.env.CLAUDE_CODE_OAUTH_TOKEN ?? "";
    if (token) {
      if (!/^sk-ant-oat01-[A-Za-z0-9_-]+$/.test(token)) die("CLAUDE_CODE_OAUTH_TOKEN не похож на токен claude setup-token (sk-ant-oat01-…).");
      sh("gh", ["secret", "set", "CLAUDE_CODE_OAUTH_TOKEN"], { input: token });
      console.log("✓ секрет CLAUDE_CODE_OAUTH_TOKEN задан из окружения");
    } else {
      console.log("• задай секрет репозитория или организации CLAUDE_CODE_OAUTH_TOKEN (получить через `claude setup-token`)");
    }
  }

  applyRuleset(info.nameWithOwner, branch);
  console.log(`✓ защита ${branch}: только через PR, утверждение владельца кода, обязательная проверка checks`);

  if (args.bot) {
    sh("gh", ["api", "-X", "PUT", `repos/${info.nameWithOwner}/collaborators/${args.bot}`, "-f", "permission=push"]);
    console.log(`✓ приглашён бот ${args.bot} (право записи только в этот репозиторий)`);
  }
  rl?.close();

  console.log(`
Готово! Конвейер Agentic SDLC (пресет ${preset.name}) настроен для ${info.nameWithOwner}.
Проверь состояние в любой момент командой: npx github:timur-nocodia/agentic-sdlc-by-timur doctor`);
}

async function update(args) {
  const repoDir = process.cwd();
  let top;
  try {
    top = sh("git", ["rev-parse", "--show-toplevel"]);
  } catch {
    die("это не git-репозиторий. Запусти в корне репозитория проекта.");
  }
  if (top !== repoDir) die(`запусти в корне репозитория: ${top}`);
  if (sh("git", ["status", "--porcelain"])) die("в репозитории есть незакоммиченные изменения — закоммить или спрячь их.");
  if (!existsSync(join(repoDir, "AGENTS.md"))) {
    die("репозиторий не подключён к конвейеру (нет AGENTS.md) — сначала init.");
  }
  if (args.task && !/^(?:#\d+|[A-Z][A-Z0-9]*-\d+)$/.test(args.task)) {
    die(`неверный номер задачи: «${args.task}» (нужно KEY-123 или #123)`);
  }
  if (args.preset && !getPreset(args.preset)) {
    die(`неизвестный пресет «${args.preset}». Доступно: ${Object.keys(PRESETS).join(", ")}`);
  }

  const branch = `agentic-sdlc/${VERSION}`;
  const base = sh("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  sh("git", ["checkout", "-q", "-b", branch]);
  const res = applyUpdate(TEMPLATE, repoDir, VERSION, KIT, { preset: args.preset, frozen: args["frozen-skills"] ? true : undefined });
  reportSkills({ installed: [], failed: res.failed });
  sh("git", ["add", "-A"]);
  const changed = sh("git", ["diff", "--cached", "--name-only"]);
  if (!changed) {
    sh("git", ["checkout", "-q", base]);
    sh("git", ["branch", "-q", "-D", branch]);
    console.log(`Пакет уже ${VERSION} — менять нечего.`);
    return;
  }
  console.log(`Изменено:\n${changed.split("\n").map((f) => `  ${f}`).join("\n")}`);
  const title = `Пакет исполнителя agentic-sdlc ${VERSION}`;
  sh("git", ["commit", "-q", "-m", `${args.task ? `[${args.task}] ` : ""}${title}`]);
  console.log(`✓ коммит в ветке ${branch}`);
  if (!args.task) {
    console.log("Без --task пуш и PR пропущены (запусти с --task KEY-123 или --task '#42' для создания PR).");
    return;
  }
  sh("git", ["push", "-q", "-u", "origin", branch]);
  const body = render(readFileSync(join(KIT, "lib", "update-pr.md"), "utf8"), { VERSION, FILES: changed.split("\n").join("\n") });
  const url = sh("gh", ["pr", "create", "--base", base, "--head", branch, "--title", `[${args.task}] ${title}`, "--body", body]);
  console.log(`✓ PR: ${url}`);
}

function skillsUpgrade(args) {
  const repoDir = process.cwd();
  const skillsDir = join(repoDir, ".agents", "skills");
  if (!existsSync(skillsDir)) die("нет папки .agents/skills — сначала подключи репозиторий командой init.");
  const stack = detectStack(repoDir);
  const packs = stackPacks(stack);
  const manifest = loadManifest(KIT);
  const skills = manifestSkills(manifest, packs.map((p) => p.name));
  const previous = readLockfile(skillsDir);
  const dryRun = !!args["dry-run"];
  const targetDir = dryRun ? mkdtempSync(join(tmpdir(), "agentic-sdlc-upgrade-")) : skillsDir;
  try {
    const { installed, failed } = fetchSkills(manifest, skills, targetDir, { frozen: false });
    const changes = diffSkillsLock(previous, installed);
    for (const c of changes) {
      if (c.status === "added") console.log(`+ ${c.name}: новый (${c.toCommit.slice(0, 12)} от ${c.toDate})`);
      else if (c.status === "updated") console.log(`↑ ${c.name}: ${c.fromCommit.slice(0, 12)} → ${c.toCommit.slice(0, 12)} (${c.toDate})`);
      else console.log(`= ${c.name}: без изменений (${c.toCommit.slice(0, 12)})`);
    }
    for (const f of failed) console.log(`✗ ${f.name}: ${f.reason}`);
    if (!dryRun && installed.length > 0) {
      writeLockfile(skillsDir, buildLockfile({ installed, version: VERSION, previous }));
      const own = ["anti-slop", "card", "sdlc-flow", "support-triage", ...ownPackSkills(KIT, packs).map((s) => s.skill)];
      writeFileSync(join(skillsDir, "SOURCES.md"), sourcesMd({ own, installed, failed, version: VERSION }));
      console.log(`✓ Обновлён .agents/skills/skills.lock.json (${installed.length} навыков). Проверь \`git diff .agents/skills/\` перед коммитом.`);
    } else if (dryRun) {
      console.log("Режим --dry-run: файлы не изменены.");
    }
  } finally {
    if (dryRun) rmSync(targetDir, { recursive: true, force: true });
  }
}

function exportAgentsCmd(args) {
  const repoDir = process.cwd();
  const localAgents = join(repoDir, ".claude/agents");
  const agentsDir = existsSync(localAgents) ? localAgents : join(TEMPLATE, ".claude/agents");
  const targets = String(args.target ?? "all").split(",").map((s) => s.trim()).filter(Boolean);
  try {
    const files = exportHarnesses({ agentsDir, repoDir, targets });
    console.log(`✓ Экспортированы роли (${targets.includes("all") ? SUPPORTED_HARNESSES.join(", ") : targets.join(", ")}):\n${files.map((f) => `  ${f}`).join("\n")}`);
  } catch (err) {
    die(err.message);
  }
}

function stateCmd(args) {
  const repoDir = process.cwd();
  const [, sub, id, value] = args._;
  try {
    if (sub === "init") {
      if (!id) die("нужен идентификатор задачи: agentic-sdlc state init <id> [--kind feature|bug] [--change <имя>]");
      const s = initState(repoDir, { id, kind: args.kind ?? "feature", change: args.change ?? null, force: !!args.force });
      console.log(args.json ? JSON.stringify(s, null, 2) : resumeHint(s));
      return;
    }
    if (sub === "show") {
      if (!id) die("нужен идентификатор задачи: agentic-sdlc state show <id>");
      const s = readState(repoDir, id);
      if (!s) die(`состояние для «${id}» не найдено.`);
      console.log(args.json ? JSON.stringify(s, null, 2) : `${resumeHint(s)}\nРаундов приёмки: ${s.auditRounds}/${s.maxAuditRounds}, коммит тестов: ${s.testsCommit ?? "—"}`);
      return;
    }
    if (sub === "set") {
      if (!id || !value) die("использование: agentic-sdlc state set <id> <phase> [--tests-commit <sha>] [--note <текст>]");
      const s = setPhase(repoDir, id, value, { testsCommit: args["tests-commit"], note: args.note });
      console.log(args.json ? JSON.stringify(s, null, 2) : resumeHint(s));
      return;
    }
    if (sub === "audit") {
      if (!id || !value) die("использование: agentic-sdlc state audit <id> <PASS|RETURN> [--note <текст>]");
      const s = recordAudit(repoDir, id, value, { note: args.note });
      console.log(args.json ? JSON.stringify(s, null, 2) : resumeHint(s));
      return;
    }
    if (sub === "list" || !sub) {
      const states = listStates(repoDir);
      if (args.json) console.log(JSON.stringify(states, null, 2));
      else if (states.length === 0) console.log("Сохранённых чекпоинтов задач нет.");
      else for (const s of states) console.log(resumeHint(s));
      return;
    }
    die(`неизвестная подкоманда state: «${sub}» (доступно: init, show, set, audit, list)`);
  } catch (err) {
    die(err.message);
  }
}

function metricsCmd(args) {
  const report = collectMetrics(process.cwd(), { since: args.since ?? "30 days ago" });
  console.log(args.json ? JSON.stringify(report, null, 2) : formatMetricsMarkdown(report));
}

function doctor(args) {
  const report = runDoctor({ repoDir: process.cwd(), kitDir: KIT, version: VERSION, checkRemote: !args.local });
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatDoctorReport(report));
  process.exit(report.ok ? 0 : 1);
}

function home(args) {
  const result = installHome({
    kitDir: KIT,
    home: homedir(),
    version: VERSION,
    hook: !!args.hook,
    models: !!args.models,
    pipeline: !!args.pipeline,
    frozen: !!args["frozen-skills"],
  });
  console.log(`✓ ~/.claude: свои навыки (${result.own.length}), субагенты test-author, implementer, test-auditor${args.hook ? ", хук" : ""}${args.models ? ", уровни рассуждений" : ""}${args.pipeline ? ", режим конвейера" : ""}${args["frozen-skills"] ? ", frozen-skills" : ""} — пакет ${VERSION}`);
  reportSkills(result);
}

const args = parseArgs(process.argv.slice(2));
const COMMANDS = ["init", "update", "skills-upgrade", "export-agents", "state", "metrics", "doctor", "home"];
if (args.help || !COMMANDS.includes(args._[0])) {
  console.log(HELP);
  process.exit(args._[0] && !COMMANDS.includes(args._[0]) ? 1 : 0);
}
if (args._[0] === "update") await update(args);
else if (args._[0] === "skills-upgrade") skillsUpgrade(args);
else if (args._[0] === "export-agents") exportAgentsCmd(args);
else if (args._[0] === "state") stateCmd(args);
else if (args._[0] === "metrics") metricsCmd(args);
else if (args._[0] === "doctor") doctor(args);
else if (args._[0] === "home") home(args);
else await init(args);
