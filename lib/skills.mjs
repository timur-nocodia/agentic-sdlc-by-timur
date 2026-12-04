// Сторонние навыки не хранятся в пакете: skills.json — список источников (репозиторий и путь), а сами навыки
// берутся из этих репозиториев при init, update, home и skills-upgrade.
// Целостность и точные commit SHA фиксируются в skills.lock.json (защита от upstream prompt injection).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import process from "node:process";

export const LOCK_FILE = "skills.lock.json";

/** Список источников: skills.json пакета; AGENTIC_SDLC_SKILLS_MANIFEST — другой файл (проверки, зеркала). */
export function loadManifest(kitDir) {
  return JSON.parse(readFileSync(process.env.AGENTIC_SDLC_SKILLS_MANIFEST || join(kitDir, "skills.json"), "utf8"));
}

/** Навыки списка для ядра (без pack) и названных пакетов. */
export function manifestSkills(manifest, packNames) {
  return manifest.skills.filter((s) => !s.pack || packNames.includes(s.pack));
}

/** Детерминированный SHA-256 хеш содержимого папки навыка (учитывает относительные пути и байты файлов). */
export function hashSkillDir(dir) {
  const hash = createHash("sha256");
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(dir);
  files.sort((a, b) => relative(dir, a).replaceAll("\\", "/").localeCompare(relative(dir, b).replaceAll("\\", "/")));
  for (const full of files) {
    const rel = relative(dir, full).replaceAll("\\", "/");
    hash.update(`${rel}\0`);
    hash.update(readFileSync(full));
    hash.update("\0");
  }
  return `sha256-${hash.digest("hex")}`;
}

/** Читает skills.lock.json из папки навыков (или по явному пути). */
export function readLockfile(skillsDir) {
  const path = skillsDir.endsWith(".json") ? skillsDir : join(skillsDir, LOCK_FILE);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { _invalid: true };
  }
}

/** Собирает структуру skills.lock.json, сохраняя прежние записи для неперезаписанных навыков. */
export function buildLockfile({ installed, version, previous = null }) {
  const prevSkills = previous && !previous._invalid && previous.skills ? previous.skills : {};
  const entries = { ...prevSkills };
  for (const s of installed) {
    entries[s.name] = {
      source: s.source,
      url: s.url,
      path: s.path,
      commit: s.commit,
      date: s.date,
      integrity: s.integrity,
    };
  }
  const sorted = Object.fromEntries(Object.keys(entries).sort().map((k) => [k, entries[k]]));
  return {
    schemaVersion: 1,
    generatedBy: `agentic-sdlc@${version}`,
    skills: sorted,
  };
}

/** Записывает skills.lock.json в папку навыков. */
export function writeLockfile(skillsDir, lock) {
  writeFileSync(join(skillsDir, LOCK_FILE), `${JSON.stringify(lock, null, 2)}\n`);
}

/** Проверяет целостность всех установленных навыков из skills.lock.json на диске. */
export function verifyLockfile(skillsDir, lock = readLockfile(skillsDir)) {
  if (!lock) return { ok: false, missingLock: true, mismatches: [], missingDirs: [], verified: 0 };
  if (lock._invalid || !lock.skills || typeof lock.skills !== "object") {
    return { ok: false, invalidLock: true, mismatches: [], missingDirs: [], verified: 0 };
  }
  const mismatches = [];
  const missingDirs = [];
  let verified = 0;
  for (const [name, entry] of Object.entries(lock.skills)) {
    const dir = join(skillsDir, name);
    if (!existsSync(join(dir, "SKILL.md"))) {
      missingDirs.push(name);
      continue;
    }
    const actual = hashSkillDir(dir);
    if (entry.integrity && actual !== entry.integrity) {
      mismatches.push({ name, expected: entry.integrity, actual });
    } else {
      verified++;
    }
  }
  return {
    ok: mismatches.length === 0 && missingDirs.length === 0,
    mismatches,
    missingDirs,
    verified,
  };
}

function gitRun(args, opts = {}) {
  return execFileSync("git", args, {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 180_000,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    ...opts,
  }).trim();
}

function cloneLatest(url, ref, dir) {
  const args = ["clone", "-q", "--depth", "1", ...(ref ? ["--branch", ref] : []), url, dir];
  gitRun(args);
  return {
    commit: gitRun(["-C", dir, "rev-parse", "HEAD"]),
    date: gitRun(["-C", dir, "log", "-1", "--format=%cs"]),
  };
}

function cloneAtCommit(url, commit, dir) {
  // Пробуем быстрый shallow fetch конкретного SHA; если сервер не разрешает fetch by SHA — полный clone + checkout.
  try {
    gitRun(["init", "-q", dir]);
    gitRun(["-C", dir, "remote", "add", "origin", url]);
    gitRun(["-C", dir, "fetch", "-q", "--depth", "1", "origin", commit]);
    gitRun(["-C", dir, "checkout", "-q", "FETCH_HEAD"]);
  } catch {
    rmSync(dir, { recursive: true, force: true });
    gitRun(["clone", "-q", url, dir]);
    gitRun(["-C", dir, "checkout", "-q", commit]);
  }
  return {
    commit: gitRun(["-C", dir, "rev-parse", "HEAD"]),
    date: gitRun(["-C", dir, "log", "-1", "--format=%cs"]),
  };
}

/**
 * Берёт навыки из их репозиториев в папку dest (папка навыка заменяется целиком).
 * В режиме frozen (или если передан lock и frozen=true) каждый навык берётся строго на commit из skills.lock.json
 * и сверяется по SHA-256 (integrity). При несовпадении хеша или отсутствии записи прежняя копия не затирается.
 * Возвращает { installed: [{ name, source, url, path, commit, date, integrity }], failed: [{ name, reason }] }.
 */
export function fetchSkills(manifest, skills, dest, { lock = null, frozen = false } = {}) {
  const installed = [];
  const failed = [];
  // Проверки пакета идут без сети.
  if (process.env.AGENTIC_SDLC_SKILLS_OFFLINE === "1") {
    return { installed, failed: skills.map((s) => ({ name: s.name, reason: "без сети (AGENTIC_SDLC_SKILLS_OFFLINE)" })) };
  }
  if (frozen && (!lock || lock._invalid || !lock.skills)) {
    return { installed, failed: skills.map((s) => ({ name: s.name, reason: `отсутствует или повреждён ${LOCK_FILE} (--frozen-skills)` })) };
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

      const locked = frozen ? lock.skills[skill.name] : null;
      if (frozen && !locked) {
        failed.push({ name: skill.name, reason: `нет записи в ${LOCK_FILE} (--frozen-skills)` });
        continue;
      }

      const cacheKey = locked ? `${skill.source}@${locked.commit}` : skill.source;
      if (!sources.has(cacheKey)) {
        const dir = join(tmp, cacheKey.replace(/[^a-zA-Z0-9._-]/g, "_"));
        try {
          const info = locked ? cloneAtCommit(source.url, locked.commit, dir) : cloneLatest(source.url, source.ref, dir);
          sources.set(cacheKey, { dir, ...info });
        } catch (error) {
          sources.set(cacheKey, { error: String(error.stderr || error.message).trim().split("\n").pop() });
        }
      }
      const got = sources.get(cacheKey);
      if (got.error) {
        failed.push({ name: skill.name, reason: `${source.url} недоступен: ${got.error}` });
        continue;
      }

      const from = join(got.dir, skill.path);
      if (!existsSync(join(from, "SKILL.md"))) {
        failed.push({ name: skill.name, reason: `в ${source.url} нет ${skill.path}/SKILL.md` });
        continue;
      }

      // Копируем во временную staging-папку, считаем SHA-256 и только после проверки переносим в dest.
      const staged = join(tmp, `stage-${skill.name}`);
      rmSync(staged, { recursive: true, force: true });
      const exclude = new Set(skill.exclude ?? []);
      cpSync(from, staged, { recursive: true, filter: (src) => src === from || !exclude.has(basename(src)) });
      const integrity = hashSkillDir(staged);

      if (locked?.integrity && integrity !== locked.integrity) {
        failed.push({
          name: skill.name,
          reason: `нарушена целостность (${LOCK_FILE}): ожидалось ${locked.integrity.slice(0, 19)}…, получено ${integrity.slice(0, 19)}…`,
        });
        continue;
      }

      const target = join(dest, skill.name);
      rmSync(target, { recursive: true, force: true });
      cpSync(staged, target, { recursive: true });
      installed.push({ name: skill.name, source: skill.source, url: source.url, path: skill.path, commit: got.commit, date: got.date, integrity });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { installed, failed };
}

/** Сравнивает старый и новый списки навыков (для отчёта skills-upgrade). */
export function diffSkillsLock(previousLock, installed) {
  const prev = previousLock && !previousLock._invalid && previousLock.skills ? previousLock.skills : {};
  return installed.map((s) => {
    const old = prev[s.name];
    if (!old) return { name: s.name, status: "added", fromCommit: null, toCommit: s.commit, toDate: s.date };
    if (old.commit === s.commit && old.integrity === s.integrity) {
      return { name: s.name, status: "unchanged", fromCommit: old.commit, toCommit: s.commit, toDate: s.date };
    }
    return { name: s.name, status: "updated", fromCommit: old.commit, toCommit: s.commit, toDate: s.date };
  });
}

/** SOURCES.md: что свое, что откуда взято, на каком коммите и с каким SHA-256. */
export function sourcesMd({ own, installed, failed, version, frozen = false }) {
  const rows = installed.map(
    (s) =>
      `| \`${s.name}\` | [${s.url.replace("https://github.com/", "")}](${s.url}) \`${s.path}\` | \`${s.commit.slice(0, 12)}\` от ${s.date} | \`${(s.integrity ?? "").slice(0, 19)}…\` |`,
  );
  const lines = [
    "# Источники навыков",
    "",
    `Собрано \`agentic-sdlc\` ${version}${frozen ? " (режим `--frozen-skills` по `skills.lock.json`)" : ""}.`,
    "Сторонние навыки не правятся здесь: они фиксируются в `skills.lock.json` и обновляются командой `agentic-sdlc skills-upgrade`.",
    "Список источников — `skills.json` пакета. Навыки `openspec-*` создаёт `openspec init`.",
    "",
    "## Свои",
    "",
    ...own.map((n) => `- \`${n}\``),
    "",
    "## Сторонние",
    "",
    "| Навык | Источник | Коммит | Целостность |",
    "|---|---|---|---|",
    ...rows,
  ];
  if (failed.length > 0) lines.push("", "## Не удалось взять (если навык уже был — осталась прежняя копия)", "", ...failed.map((f) => `- \`${f.name}\` — ${f.reason}`));
  return `${lines.join("\n")}\n`;
}
