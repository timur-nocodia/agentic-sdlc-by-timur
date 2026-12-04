import { test } from "node:test";
import process from "node:process";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPENSPEC, REVIEW_VERDICT_STEPS, acceptanceRunner, ciYaml, claudeAuthInput, commandsTable, detectStack, installStepsYaml } from "../lib/detect.mjs";
import { formatDoctorReport, runDoctor } from "../lib/doctor.mjs";
import { installPacks, stackPacks, stackSkillsSection } from "../lib/packs.mjs";
import { getPreset, templateSkipList, writeConfig } from "../lib/presets.mjs";
import { writeTemplate } from "../lib/render.mjs";
import { loadManifest, sourcesMd } from "../lib/skills.mjs";

const KIT = new URL("..", import.meta.url).pathname;
const TEMPLATE = join(KIT, "template");

/** Собирает полноценный локальный репозиторий с заданным пресетом без сети. */
function scaffoldRepo(presetName = "standard") {
  const dir = mkdtempSync(join(tmpdir(), `doc-${presetName}-`));
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { test: "vitest run" }, devDependencies: { vitest: "4" } }));
  const preset = getPreset(presetName);
  const stack = detectStack(dir);
  const skip = templateSkipList(preset, stack);
  const vars = {
    REPO: "user/demo",
    DESCRIPTION: "Демо-сервис",
    STACK: stack.name,
    OWNER: "@user",
    TRACKER_NAME: "GitHub Issues",
    ISSUE_PREFIX: "#",
    TASK_ID_EXAMPLE: "#123",
    PR_TITLE_EXAMPLE: "[#123] Что сделано",
    PROJECT: "demo",
    OPENSPEC,
    COMMANDS_TABLE: commandsTable(stack),
    REVIEW_CHECKS: stack.reviewChecks,
    INSTALL_STEPS: installStepsYaml(stack),
    KIT_VERSION: "1.1.0",
    STACK_SKILLS: stackSkillsSection(KIT, stackPacks(stack), loadManifest(KIT)),
    ACCEPTANCE_CMD: stack.acceptanceCmd ?? "",
    ACCEPTANCE_RUNNER: acceptanceRunner(stack),
    REVIEW_VERDICT_STEPS,
    CLAUDE_AUTH_INPUT: claudeAuthInput("oauth"),
    MUTATION_MIN: String(preset.mutationMin),
  };
  writeTemplate(TEMPLATE, dir, vars, { skip });
  mkdirSync(join(dir, ".claude"), { recursive: true });
  symlinkSync("../.agents/skills", join(dir, ".claude/skills"));
  const skillsDir = join(dir, ".agents/skills");
  const packSkills = installPacks(KIT, skillsDir, stackPacks(stack));
  writeFileSync(join(skillsDir, "SOURCES.md"), sourcesMd({ own: ["anti-slop", "card", "sdlc-flow", "support-triage", ...packSkills.map((s) => s.skill)], installed: [], failed: [], version: "1.1.0" }));
  writeFileSync(join(dir, ".github/workflows/ci.yml"), ciYaml(stack, { preset }));
  writeFileSync(join(dir, ".github/CODEOWNERS"), "* @user\n");
  writeConfig(dir, { version: "1.1.0", preset: preset.name, tracker: "github", prefix: "#", auth: "oauth", stack: stack.kind });
  g("add", "-A");
  g("commit", "-qm", "init");
  return dir;
}

test("doctor: здоровый репозиторий на пресетах lite, standard и strict проходит все локальные проверки", () => {
  for (const name of ["lite", "standard", "strict"]) {
    const dir = scaffoldRepo(name);
    const report = runDoctor({ repoDir: dir, kitDir: KIT, version: "1.1.0", checkRemote: false });
    assert.equal(report.ok, true, `${name}: ${formatDoctorReport(report)}`);
    assert.equal(report.summary.fail, 0, name);
    assert.equal(report.summary.warn, 0, name);
    assert.equal(report.preset, name);
  }
});

test("doctor ловит сломанный guard.mjs, неразрешённый плейсхолдер и устаревший навык", () => {
  const dir = scaffoldRepo("standard");
  // Ломаем guard.mjs (ничего не блокирует)
  writeFileSync(join(dir, ".claude/hooks/guard.mjs"), "process.exit(0);\n");
  // Вставляем сырой плейсхолдер в workflow
  writeFileSync(join(dir, ".github/workflows/ci.yml"), "name: ci\n# {{UNRESOLVED_VAR}}\n");
  // Добавляем устаревший (retired) навык
  mkdirSync(join(dir, ".agents/skills/test-driven-development"), { recursive: true });
  writeFileSync(join(dir, ".agents/skills/test-driven-development/SKILL.md"), "old");

  const report = runDoctor({ repoDir: dir, kitDir: KIT, version: "1.1.0", checkRemote: false });
  assert.equal(report.ok, false);
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(byId["guard-hook"].status, "fail");
  assert.equal(byId.placeholders.status, "fail");
  assert.equal(byId.skills.status, "warn");
  assert.match(formatDoctorReport(report), /✗ Хук-охранник/);
});

test("doctor предупреждает об отсутствии лимита стоимости / circuit breaker в старом review.yml и проверяет GitHub через ghRunner", () => {
  const dir = scaffoldRepo("lite");
  writeFileSync(join(dir, ".github/workflows/review.yml"), "name: review\njobs:\n  review:\n    steps: []\n");
  const mockGh = (args) => {
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "user/demo", defaultBranchRef: { name: "main" } });
    if (args[0] === "variable") return JSON.stringify([{ name: "ISSUE_PREFIX" }]);
    if (args[0] === "secret") return JSON.stringify([{ name: "CLAUDE_CODE_OAUTH_TOKEN" }]);
    if (args[0] === "api") return JSON.stringify([{ id: 1, name: "main (agentic-sdlc)" }]);
    return "[]";
  };

  const report = runDoctor({ repoDir: dir, kitDir: KIT, version: "1.1.0", checkRemote: true, ghRunner: mockGh });
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(byId["review-guardrails"].status, "warn");
  assert.equal(byId["github-remote"].status, "pass");
  assert.equal(report.ok, true);
});

test("doctor сообщает ошибку при отсутствии базовых файлов и OpenSpec в standard", () => {
  const dir = scaffoldRepo("standard");
  rmSync(join(dir, "openspec/config.yaml"));
  rmSync(join(dir, "REVIEW.md"));
  const report = runDoctor({ repoDir: dir, kitDir: KIT, version: "1.1.0", checkRemote: false });
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(byId.openspec.status, "fail");
  assert.equal(byId["core-docs"].status, "fail");
  assert.equal(report.ok, false);
});
