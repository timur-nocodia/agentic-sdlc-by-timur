import { test } from "node:test";
import process from "node:process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ciYaml, detectStack } from "../lib/detect.mjs";
import { PRESETS, buildConfig, getPreset, readConfig, resolveRepoPreset, templateSkipList, validateConfig, writeConfig } from "../lib/presets.mjs";
import { applyUpdate, mergeSettings } from "../lib/update.mjs";

process.env.AGENTIC_SDLC_SKILLS_OFFLINE = "1";

const KIT = new URL("..", import.meta.url).pathname;
const TEMPLATE = join(KIT, "template");

test("getPreset: возвращает lite / standard / strict и null для неизвестного", () => {
  assert.equal(getPreset("lite").openspec, false);
  assert.equal(getPreset("standard").openspec, true);
  assert.equal(getPreset("standard").adversarial, false);
  assert.equal(getPreset("standard").mutationMin, 60);
  assert.equal(getPreset("strict").adversarial, true);
  assert.equal(getPreset("strict").mutationMin, 75);
  assert.equal(getPreset("unknown"), null);
});

test("templateSkipList: lite пропускает openspec, acceptance, mutation, adversarial и retro", () => {
  const stack = { acceptanceCmd: "npx vitest run" };
  const liteSkip = templateSkipList(PRESETS.lite, stack);
  assert.ok(liteSkip.includes("openspec/config.yaml"));
  assert.ok(liteSkip.includes(".github/scripts/check-acceptance.mjs"));
  assert.ok(liteSkip.includes(".github/workflows/mutation.yml"));
  assert.ok(liteSkip.includes(".github/workflows/adversarial.yml"));
  assert.ok(liteSkip.includes(".github/workflows/retro.yml"));

  const stdSkip = templateSkipList(PRESETS.standard, stack);
  assert.ok(!stdSkip.includes(".github/workflows/mutation.yml"));
  assert.ok(!stdSkip.includes(".github/workflows/retro.yml"));
  assert.ok(stdSkip.includes(".github/workflows/adversarial.yml"));

  const strictSkip = templateSkipList(PRESETS.strict, stack);
  assert.ok(!strictSkip.includes(".github/workflows/adversarial.yml"));
  assert.ok(!strictSkip.includes(".github/workflows/mutation.yml"));
});

test("ciYaml учитывает пресет: в lite нет шагов check-acceptance и OpenSpec", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-preset-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { vitest: "4" } }));
  const stack = detectStack(dir);

  const liteCi = ciYaml(stack, { preset: PRESETS.lite });
  assert.match(liteCi, /check-pr\.mjs/);
  assert.doesNotMatch(liteCi, /check-acceptance\.mjs/);
  assert.doesNotMatch(liteCi, /Спеки OpenSpec/);

  const stdCi = ciYaml(stack, { preset: PRESETS.standard });
  assert.match(stdCi, /check-acceptance\.mjs/);
  assert.match(stdCi, /Спеки OpenSpec/);
});

test("writeConfig / readConfig / resolveRepoPreset: чтение .agentic-sdlc.json и фоллбэк без него", () => {
  const dir = mkdtempSync(join(tmpdir(), "cfg-"));
  assert.equal(readConfig(dir), null);
  assert.equal(resolveRepoPreset(dir).name, "lite");

  mkdirSync(join(dir, "openspec"));
  assert.equal(resolveRepoPreset(dir).name, "standard");

  writeConfig(dir, { version: "1.1.0", preset: "strict", tracker: "github", prefix: "#" });
  assert.equal(readConfig(dir).preset, "strict");
  assert.equal(resolveRepoPreset(dir).name, "strict");
});

test("applyUpdate уважает пресет: в lite не добавляет mutation/adversarial/retro; в strict ставит adversarial и MUTATION_MIN=75", () => {
  const repo = mkdtempSync(join(tmpdir(), "upd-preset-"));
  writeFileSync(join(repo, "AGENTS.md"), "# Правила\n\n## Навыки\n\n| Когда | Навык |\n|---|---|\n");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { vitest: "4" } }));
  mkdirSync(join(repo, ".github/workflows"), { recursive: true });
  writeConfig(repo, { version: "1.0.0", preset: "lite" });

  applyUpdate(TEMPLATE, repo, "1.1.0", KIT);
  assert.ok(!existsSync(join(repo, ".github/workflows/mutation.yml")));
  assert.ok(!existsSync(join(repo, ".github/workflows/adversarial.yml")));
  assert.ok(!existsSync(join(repo, ".github/scripts/check-acceptance.mjs")));
  assert.equal(readConfig(repo).version, "1.1.0");
  assert.equal(readConfig(repo).preset, "lite");

  // Переключение на strict через update --preset strict
  applyUpdate(TEMPLATE, repo, "1.1.0", KIT, { preset: "strict" });
  assert.ok(existsSync(join(repo, ".github/workflows/mutation.yml")));
  assert.ok(existsSync(join(repo, ".github/workflows/adversarial.yml")));
  assert.ok(existsSync(join(repo, ".github/scripts/check-acceptance.mjs")));
  assert.match(readFileSync(join(repo, ".github/workflows/mutation.yml"), "utf8"), /vars\.MUTATION_MIN \|\| '75'/);
  assert.match(readFileSync(join(repo, ".github/workflows/adversarial.yml"), "utf8"), /--max-cost-usd/);
  assert.equal(readConfig(repo).preset, "strict");
});

test("buildConfig и validateConfig проверяют схему .agentic-sdlc.json и отлавливают ошибки", () => {
  const cfg = buildConfig({ version: "1.2.0", preset: "strict", tracker: "github", prefix: "#", auth: "oauth", stack: "node" });
  assert.equal(cfg.skills.frozen, true);
  assert.equal(cfg.ci.mutationMin, 75);
  assert.deepEqual(validateConfig(cfg), { ok: true, errors: [] });

  const bad = {
    preset: "ultra",
    tracker: "trello",
    auth: "magic",
    skills: { frozen: "yes" },
    ci: { mutationMin: 150, reviewMaxRounds: 0, maxCostUsd: { review: -1 } },
    sandbox: { extraAllowedDomains: ["https://bad-url.com/path"] },
  };
  const res = validateConfig(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.length >= 7, res.errors.join("\n"));
});

test("mergeSettings переносит sandbox.extraAllowedDomains из .agentic-sdlc.json в .claude/settings.json без дублей", () => {
  const kit = { modelSettings: {}, hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard.mjs" }] }] } };
  const cfg = { sandbox: { extraAllowedDomains: ["api.stripe.com", "*.supabase.co"] } };
  const merged = mergeSettings({ sandbox: { network: { allowedDomains: ["api.stripe.com"] } } }, kit, cfg);
  assert.deepEqual(merged.sandbox.network.allowedDomains, ["api.stripe.com", "*.supabase.co"]);
});
