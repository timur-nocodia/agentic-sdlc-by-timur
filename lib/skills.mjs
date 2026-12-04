// Сторонние навыки не хранятся в пакете: skills.json — список источников (репозиторий и путь), а сами навыки
// берутся свежими из этих репозиториев при init, update и home. Что именно взято (коммит и дата) — в SOURCES.md.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";

/** Список источников: skills.json пакета; AGENTIC_SDLC_SKILLS_MANIFEST — другой файл (проверки, зеркала). */
export function loadManifest(kitDir) {
  return JSON.parse(readFileSync(process.env.AGENTIC_SDLC_SKILLS_MANIFEST || join(kitDir, "skills.json"), "utf8"));
}

/** Навыки списка для ядра (без pack) и названных пакетов. */
export function manifestSkills(manifest, packNames) {
  return manifest.skills.filter((s) => !s.pack || packNames.includes(s.pack));
}

function clone(url, ref, dir) {
  const args = ["clone", "-q", "--depth", "1", ...(ref ? ["--branch", ref] : []), url, dir];
  execFileSync("git", args, { stdio: ["ignore", "ignore", "pipe"], timeout: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return {
    commit: execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    date: execFileSync("git", ["-C", dir, "log", "-1", "--format=%cs"], { encoding: "utf8" }).trim(),
  };
}

/**
 * Берёт навыки из их репозиториев в папку dest (папка навыка заменяется целиком). Источник недоступен или навыка
 * по пути нет — навык в failed, прежняя копия в dest остаётся. Ничего из скачанного не запускается.
 * Возвращает { installed: [{ name, url, path, commit, date }], failed: [{ name, reason }] }.
 */
export function fetchSkills(manifest, skills, dest) {
  const installed = [];
  const failed = [];
  // Проверки пакета идут без сети.
  if (process.env.AGENTIC_SDLC_SKILLS_OFFLINE === "1") {
    return { installed, failed: skills.map((s) => ({ name: s.name, reason: "без сети (AGENTIC_SDLC_SKILLS_OFFLINE)" })) };
  }
  const tmp = mkdtempSync(join(tmpdir(), "agentic-sdlc-skills-"));
  try {
    const sources = new Map();
    for (const skill of skills) {
      const source = manifest.sources[skill.source];
      if (!source) {
        failed.push({ name: skill.name, reason: `в skills.json нет источника «${skill.source}»` });
        continue;
      }
      if (!sources.has(skill.source)) {
        const dir = join(tmp, skill.source);
        try {
          sources.set(skill.source, { dir, ...clone(source.url, source.ref, dir) });
        } catch (error) {
          sources.set(skill.source, { error: String(error.stderr || error.message).trim().split("\n").pop() });
        }
      }
      const got = sources.get(skill.source);
      if (got.error) {
        failed.push({ name: skill.name, reason: `${source.url} недоступен: ${got.error}` });
        continue;
      }
      const from = join(got.dir, skill.path);
      if (!existsSync(join(from, "SKILL.md"))) {
        failed.push({ name: skill.name, reason: `в ${source.url} нет ${skill.path}/SKILL.md` });
        continue;
      }
      const target = join(dest, skill.name);
      rmSync(target, { recursive: true, force: true });
      const exclude = new Set(skill.exclude ?? []);
      cpSync(from, target, { recursive: true, filter: (src) => src === from || !exclude.has(basename(src)) });
      installed.push({ name: skill.name, url: source.url, path: skill.path, commit: got.commit, date: got.date });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { installed, failed };
}

/** SOURCES.md: что свое, что откуда взято и на каком коммите. */
export function sourcesMd({ own, installed, failed, version }) {
  const rows = installed.map((s) => `| \`${s.name}\` | [${s.url.replace("https://github.com/", "")}](${s.url}) \`${s.path}\` | \`${s.commit.slice(0, 12)}\` от ${s.date} |`);
  const lines = [
    "# Источники навыков",
    "",
    `Собрано \`agentic-sdlc\` ${version}.`,
    "Сторонние навыки не правятся здесь: они берутся свежими из своих репозиториев при `agentic-sdlc init`, `update` и `home`.",
    "Список источников — `skills.json` пакета. Навыки `openspec-*` создаёт `openspec init`.",
    "",
    "## Свои",
    "",
    ...own.map((n) => `- \`${n}\``),
    "",
    "## Сторонние",
    "",
    "| Навык | Источник | Коммит |",
    "|---|---|---|",
    ...rows,
  ];
  if (failed.length > 0) lines.push("", "## Не удалось взять (если навык уже был — осталась прежняя копия)", "", ...failed.map((f) => `- \`${f.name}\` — ${f.reason}`));
  return `${lines.join("\n")}\n`;
}
