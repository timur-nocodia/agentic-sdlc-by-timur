// Пресеты сложности конвейера (lite / standard / strict) и единая политика .agentic-sdlc.json.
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
    frozenSkills: false,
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
    frozenSkills: false,
  },
  strict: {
    name: "strict",
    about: "максимальная верификация: всё из standard + adversarial.yml, MUTATION_MIN=75% и строгий skills.lock.json (--frozen-skills)",
    openspec: true,
    acceptance: true,
    mutation: true,
    adversarial: true,
    retro: true,
    mutationMin: 75,
    frozenSkills: true,
  },
};

export const DEFAULT_PRESET = "standard";
export const CONFIG_FILE = ".agentic-sdlc.json";

export const DEFAULT_MODELS = {
  lead: "claude-opus-5-5",
  implementer: "claude-sonnet-5-5",
  auditor: "claude-opus-5-5",
  review: "claude-opus-5-5",
  adversarial: "claude-sonnet-5-5",
  retro: "claude-opus-5-5",
};

const VALID_TRACKERS = ["github", "linear", "jira", "custom", "none"];
const VALID_AUTH = ["oauth", "api-key"];
const DOMAIN_RE = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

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

/** Собирает каноническую структуру .agentic-sdlc.json (единый источник правды политики проекта). */
export function buildConfig({ version, preset, tracker = "github", prefix = "#", auth = "oauth", stack = "unknown", runner = "ubuntu-latest", frozen }) {
  const p = typeof preset === "string" ? (getPreset(preset) ?? PRESETS[DEFAULT_PRESET]) : preset;
  return {
    version,
    preset: p.name,
    tracker,
    prefix,
    auth,
    stack,
    skills: {
      frozen: frozen ?? p.frozenSkills,
      lockfile: ".agents/skills/skills.lock.json",
    },
    ci: {
      runner,
      mutationMin: p.mutationMin,
      reviewMaxRounds: 5,
      maxCostUsd: {
        review: 5,
        adversarial: 5,
        retro: 3,
      },
    },
    models: { ...DEFAULT_MODELS },
    sandbox: {
      extraAllowedDomains: [],
    },
  };
}

/** Проверяет корректность .agentic-sdlc.json. Возвращает { ok, errors }. */
export function validateConfig(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== "object" || cfg._invalid) {
    return { ok: false, errors: ["файл не является валидным JSON-объектом"] };
  }
  if (cfg.preset !== undefined && !PRESETS[cfg.preset]) {
    errors.push(`неизвестный preset «${cfg.preset}» (допустимо: ${Object.keys(PRESETS).join(", ")})`);
  }
  if (cfg.tracker !== undefined && !VALID_TRACKERS.includes(cfg.tracker)) {
    errors.push(`неизвестный tracker «${cfg.tracker}» (допустимо: ${VALID_TRACKERS.join(", ")})`);
  }
  if (cfg.auth !== undefined && !VALID_AUTH.includes(cfg.auth)) {
    errors.push(`неизвестный auth «${cfg.auth}» (допустимо: ${VALID_AUTH.join(", ")})`);
  }
  if (cfg.skills !== undefined) {
    if (typeof cfg.skills !== "object" || cfg.skills === null) errors.push("skills должен быть объектом");
    else if (cfg.skills.frozen !== undefined && typeof cfg.skills.frozen !== "boolean") errors.push("skills.frozen должен быть boolean");
  }
  if (cfg.ci !== undefined) {
    if (typeof cfg.ci !== "object" || cfg.ci === null) {
      errors.push("ci должен быть объектом");
    } else {
      if (cfg.ci.mutationMin !== undefined && (typeof cfg.ci.mutationMin !== "number" || cfg.ci.mutationMin < 0 || cfg.ci.mutationMin > 100)) {
        errors.push("ci.mutationMin должен быть числом от 0 до 100");
      }
      if (cfg.ci.reviewMaxRounds !== undefined && (!Number.isInteger(cfg.ci.reviewMaxRounds) || cfg.ci.reviewMaxRounds < 1)) {
        errors.push("ci.reviewMaxRounds должен быть целым числом >= 1");
      }
      if (cfg.ci.maxCostUsd !== undefined) {
        if (typeof cfg.ci.maxCostUsd !== "object" || cfg.ci.maxCostUsd === null) {
          errors.push("ci.maxCostUsd должен быть объектом");
        } else {
          for (const [k, v] of Object.entries(cfg.ci.maxCostUsd)) {
            if (typeof v !== "number" || v <= 0) errors.push(`ci.maxCostUsd.${k} должен быть числом > 0`);
          }
        }
      }
    }
  }
  if (cfg.sandbox?.extraAllowedDomains !== undefined) {
    if (!Array.isArray(cfg.sandbox.extraAllowedDomains)) {
      errors.push("sandbox.extraAllowedDomains должен быть массивом доменов");
    } else {
      for (const d of cfg.sandbox.extraAllowedDomains) {
        if (typeof d !== "string" || !DOMAIN_RE.test(d)) errors.push(`неверный домен в sandbox.extraAllowedDomains: «${d}»`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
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
