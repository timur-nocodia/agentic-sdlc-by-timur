// Пресеты сложности конвейера (lite / standard / strict) и чтение/запись .agentic-sdlc.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PRESETS = {
  lite: {
    name: "lite",
    about: "лёгкий старт: AGENTS.md, навыки, субагенты, guard.mjs, ci.yml, review.yml (без OpenSpec, мутаций и adversarial)",
    openspec: false,
    acceptance: false,
    mutation: false,
    adversarial: false,
    retro: false,
    mutationMin: 60,
  },
  standard: {
    name: "standard",
    about: "полный OpenSpec + приёмочные гейты (Red → Green) + mutation-gate + AI-ревьюер + еженедельное ретро",
    openspec: true,
    acceptance: true,
    mutation: true,
    adversarial: false,
    retro: true,
    mutationMin: 60,
  },
  strict: {
    name: "strict",
    about: "максимальная верификация: всё из standard + состязательный тестировщик (adversarial.yml) и MUTATION_MIN=75%",
    openspec: true,
    acceptance: true,
    mutation: true,
    adversarial: true,
    retro: true,
    mutationMin: 75,
  },
};

export const DEFAULT_PRESET = "standard";
export const CONFIG_FILE = ".agentic-sdlc.json";

export function getPreset(name = DEFAULT_PRESET) {
  const key = String(name || DEFAULT_PRESET).toLowerCase();
  return PRESETS[key] ?? null;
}

/** Файлы template/, которые нужно пропустить для данного пресета и стека. */
export function templateSkipList(preset, stack) {
  const skip = ["ruleset-main.json"];
  if (!preset.openspec) {
    skip.push("openspec/config.yaml.tmpl", "openspec/config.yaml");
  }
  if (!preset.acceptance) {
    skip.push(".github/scripts/check-acceptance.mjs");
  }
  if (!preset.mutation || !stack.acceptanceCmd) {
    skip.push(".github/workflows/mutation.yml", ".github/scripts/mutation-check.mjs");
  }
  if (!preset.adversarial || !stack.acceptanceCmd) {
    skip.push(".github/workflows/adversarial.yml");
  }
  if (!preset.retro) {
    skip.push(".github/workflows/retro.yml");
  }
  return skip;
}

/** Читает .agentic-sdlc.json репозитория (если есть). */
export function readConfig(repoDir) {
  const path = join(repoDir, CONFIG_FILE);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { _invalid: true };
  }
}

/** Определяет активный пресет репозитория: из .agentic-sdlc.json или эвристически по файлам (для старых репозиториев). */
export function resolveRepoPreset(repoDir) {
  const cfg = readConfig(repoDir);
  if (cfg && !cfg._invalid && cfg.preset && PRESETS[cfg.preset]) return PRESETS[cfg.preset];
  if (existsSync(join(repoDir, ".github/workflows/adversarial.yml"))) return PRESETS.strict;
  if (existsSync(join(repoDir, "openspec"))) return PRESETS.standard;
  return PRESETS.lite;
}

/** Сохраняет .agentic-sdlc.json в корень репозитория. */
export function writeConfig(repoDir, config) {
  writeFileSync(join(repoDir, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`);
}
