#!/usr/bin/env node
// Гейты приёмочных тестов конвейера Agentic SDLC (CI). Агент, который пишет код, на них не влияет.
//
//   node .github/scripts/check-acceptance.mjs <база>          — гейты по диффу PR
//   node .github/scripts/check-acceptance.mjs <база> --red    — красный → зелёный: приёмочные тесты падают на коммите
//                                                               «Тесты: …» до кода (команда прогона — ACCEPTANCE_CMD)
//
// Как устроено:
// - PR спеки несёт приёмочные тесты текстом: openspec/changes/<имя>/acceptance.md, по разделу «### `путь`» с блоком
//   кода на файл. Владелец утверждает спеку и тесты вместе; инструменты Markdown не трогают — main зелёный.
// - В PR с кодом test-author переносит их в файлы (в имени — «acceptance») первым коммитом «Тесты: …». Файлы должны
//   совпадать с утверждённым acceptance.md; поменять тест можно только вместе с acceptance.md — это видно в PR.
// - Приёмочное (файлы тестов с «acceptance» в имени и acceptance.md) меняют только коммиты «Тесты: …» / «Тест: …», и в них только тесты. Перенос папки
//   изменения в архив (openspec archive) — не правка.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import console from "node:console";
import process from "node:process";

export const TEST_FILE = /(\.test\.|\.spec\.|_test\.[a-z]+$|(^|\/)test_[^/]*\.py$|(^|\/)tests?\/)/i;
/** Приёмочное — файл теста с «acceptance» в имени или acceptance.md изменения OpenSpec. Скрипты и модули продукта — нет. */
export const isAcceptance = (f) => (/acceptance/i.test(f.split("/").pop()) && TEST_FILE.test(f) && !f.endsWith(".md")) || /(^|\/)openspec\/changes\/.*\/acceptance\.md$/.test(f);
// В любой цепочке модификаторов: it.skip(, test.skip.each(, describe.concurrent.only(.
const DISABLED = /\b(?:it|test|describe|context|suite)(?:\.\w+)*\.(?:skip|todo)\b(?:\.\w+)*\s*\(|\b(?:xit|xdescribe|xtest)\s*\(|@pytest\.mark\.(?:skip|xfail)\b|\bpytest\.skip\s*\(/g;
const FOCUSED = /\b(?:it|test|describe|context|suite)(?:\.\w+)*\.only\b(?:\.\w+)*\s*\(|\b(?:fit|fdescribe)\s*\(/g;
/** Строка, с которой начинается тест: вызов it/test/describe или def test_ (название — в строке или следующей). */
const TEST_START = /\b(?:it|test|describe|context|suite)(?:\.\w+)*\s*\(|^\s*(?:async\s+)?def\s+test/;
const COMMENT = /^\s*(?:\/\/|#|\*|\/\*)/;
const TESTS_COMMIT = /^(?:\[(?:#\d+|[A-Z][A-Z0-9]*-\d+)\]\s*)?Тест(?:ы)?:/;
const CHANGE = /^openspec\/changes\/(?:archive\/)?([^/]+)\//;
const ACCEPTANCE_MD = /^openspec\/changes\/(?:archive\/[^/]+|[^/]+)\/acceptance\.md$/;
const SPEC_MD = /^openspec\/changes\/(?:archive\/[^/]+|[^/]+)\/specs\/.+\/spec\.md$/;
const SCENARIO = /^#{3,4}\s+Scenario:\s*(.+?)\s*$/gm;
const BLOCK = /^###\s+`([^`]+)`\s*\n+```[^\n]*\n([\s\S]*?)\n```/gm;

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
const show = (rev, path) => {
  try {
    return git("show", `${rev}:${path}`);
  } catch {
    return "";
  }
};
export const marks = (text) => (String(text).match(DISABLED) ?? []).length;
const focused = (text) => (String(text).match(FOCUSED) ?? []).length;
const norm = (s) => s.toLowerCase().replace(/[«»"'`]/g, "").replace(/\s+/g, " ").trim();
const sameCode = (a, b) => a.replace(/\s+$/gm, "").trim() === b.replace(/\s+$/gm, "").trim();

/** Сценарии из текстов spec.md: названия без повторов. */
export function scenarios(texts) {
  const names = new Set();
  for (const t of texts) for (const m of t.matchAll(SCENARIO)) names.add(m[1]);
  return [...names];
}

/**
 * Сценарии, которых нет в названии ни одного приёмочного теста (без учёта регистра, кавычек и пробелов). Название —
 * в строке вызова it/test/describe или def test_, или в следующей за ней (длинный заголовок, docstring).
 * Упоминание в комментарии тестом не считается.
 */
export function uncovered(names, acceptanceTexts) {
  const titles = [];
  for (const text of acceptanceTexts) {
    const lines = String(text).split("\n");
    lines.forEach((line, i) => {
      if (COMMENT.test(line)) return;
      if (TEST_START.test(line) || (i > 0 && TEST_START.test(lines[i - 1]) && !COMMENT.test(lines[i - 1]))) titles.push(norm(line));
    });
  }
  return names.filter((n) => !titles.some((t) => t.includes(norm(n))));
}

/** Утверждённые тесты из acceptance.md: [{ path, content }]. */
export function approvedTests(markdown) {
  return [...String(markdown).matchAll(BLOCK)].map((m) => ({ path: m[1], content: m[2] }));
}

/** PR со спекой: только файлы изменений OpenSpec, не архив. */
export function isSpecPr(files) {
  return files.length > 0 && files.every((f) => /^openspec\/changes\/(?!archive\/)/.test(f));
}

/**
 * Нарушения гейтов.
 * files — пути, изменённые в PR; commits — [{ sha, subject, files }] без слияний и без переносов в архив;
 * before/after — текст файла на базе и в PR; changes — [{ name, specs: [текст spec.md], acceptance: текст acceptance.md }];
 * testFiles — { путь: текст } всех приёмочных тестов в PR.
 */
export function gates({ files, commits, before, after, changes, testFiles }) {
  const problems = [];
  const spec = isSpecPr(files);

  for (const f of files.filter((f) => TEST_FILE.test(f) && !f.endsWith(".md"))) {
    if (focused(after(f)) > focused(before(f))) problems.push(`${f}: добавлен .only / fit — тесты не сужают.`);
    const added = marks(after(f)) - marks(before(f));
    if (added > 0) problems.push(`${f}: тесты отключены (.skip / .todo / xit / pytest.mark.skip: +${added}). Тесты не выключают — чинят код.`);
  }

  for (const c of commits) {
    const touched = c.files.filter(isAcceptance);
    if (touched.length === 0) continue;
    if (!TESTS_COMMIT.test(c.subject)) {
      problems.push(`${c.sha.slice(0, 7)} «${c.subject}»: меняет приёмочные тесты (${touched.join(", ")}), но это не коммит «Тесты: …» автора тестов.`);
      continue;
    }
    const other = c.files.filter((f) => !TEST_FILE.test(f) && !isAcceptance(f));
    if (other.length > 0) problems.push(`${c.sha.slice(0, 7)} «${c.subject}»: в коммите тестов есть не тесты — ${other.join(", ")}.`);
  }

  for (const change of changes) {
    const names = scenarios(change.specs);
    const approved = approvedTests(change.acceptance);
    if (spec) {
      if (names.length > 0 && approved.length === 0) {
        problems.push(`${change.name}: нет приёмочных тестов — openspec/changes/${change.name}/acceptance.md с разделом «### \`путь\`» и блоком кода на файл.`);
      }
      for (const n of uncovered(names, approved.map((t) => t.content))) problems.push(`${change.name}: сценарий «${n}» без приёмочного теста («Сценарий: ${n}» в названии теста).`);
      continue;
    }
    for (const t of approved) {
      if (!(t.path in testFiles)) problems.push(`${t.path}: утверждённый в acceptance.md тест не перенесён в файл.`);
      else if (!sameCode(testFiles[t.path], t.content)) {
        problems.push(`${t.path}: не совпадает с утверждённым в acceptance.md. Менять тест — только вместе с acceptance.md, коммитом «Тесты: …».`);
      }
    }
    const texts = approved.length > 0 ? approved.map((t) => testFiles[t.path] ?? "") : Object.values(testFiles);
    for (const n of uncovered(names, texts)) problems.push(`${change.name}: сценарий «${n}» без приёмочного теста («Сценарий: ${n}» в названии теста).`);
  }
  return problems;
}

/** Коммиты PR без слияний; файлы — без переноса папки изменения в архив (openspec archive). */
function prCommits(mergeBase) {
  return git("log", "--reverse", "--no-merges", "--format=%H%x09%s", `${mergeBase}..HEAD`)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha, subject] = line.split("\t");
      const files = git("show", "-M", "--name-status", "--format=", sha)
        .split("\n")
        .filter(Boolean)
        .flatMap((row) => {
          const [status, ...paths] = row.split("\t");
          // Перенос папки изменения без правки текста — в архив или обратно из архива — не правка тестов.
          // Другие переносы (переименование изменения, файла теста) — правка.
          const [from, to] = paths;
          const archived = (p) => p.startsWith("openspec/changes/archive/");
          const name = (p) => p.replace(/^openspec\/changes\/(?:archive\/\d{4}-\d{2}-\d{2}-)?/, "");
          const moved = status === "R100" && [from, to].every((p) => p?.startsWith("openspec/changes/")) &&
            archived(from) !== archived(to) && name(from) === name(to);
          return moved ? [] : [paths.at(-1)];
        });
      return { sha, subject, files };
    });
}

function main() {
  const base = process.argv[2] ?? "origin/main";
  const mergeBase = git("merge-base", base, "HEAD");
  const files = git("diff", "--name-only", `${mergeBase}...HEAD`).split("\n").filter(Boolean);
  const commits = prCommits(mergeBase);
  const allFiles = git("ls-files").split("\n").filter(Boolean);
  const testFiles = Object.fromEntries(
    allFiles.filter((f) => isAcceptance(f) && !f.endsWith(".md")).map((f) => [f, readFileSync(f, "utf8")]),
  );

  if (process.argv.includes("--red")) return red({ commits, testFiles });

  // Изменения, которых касается PR: спека, tasks.md, acceptance.md или перенос в архив.
  const names = new Set(files.map((f) => CHANGE.exec(f)?.[1]?.replace(/^\d{4}-\d{2}-\d{2}-/, "")).filter(Boolean));
  const changes = [...names].map((name) => {
    const own = (f) => CHANGE.exec(f)?.[1]?.replace(/^\d{4}-\d{2}-\d{2}-/, "") === name;
    const read = (f) => readFileSync(f, "utf8");
    const acceptance = allFiles.find((f) => ACCEPTANCE_MD.test(f) && own(f));
    return { name, specs: allFiles.filter((f) => SPEC_MD.test(f) && own(f)).map(read), acceptance: acceptance ? read(acceptance) : "" };
  });

  const problems = gates({ files, commits, before: (f) => show(mergeBase, f), after: (f) => (existsSync(f) ? readFileSync(f, "utf8") : ""), changes, testFiles });
  const acceptanceChanged = files.filter((f) => ACCEPTANCE_MD.test(f) && !isSpecPr(files) && show(mergeBase, f) !== "");
  for (const f of acceptanceChanged) console.log(`Внимание владельцу: ${f} изменён после утверждения спеки — посмотри дифф.`);
  if (problems.length === 0) {
    console.log(`Гейты приёмочных тестов пройдены${isSpecPr(files) ? " (PR со спекой)" : ""}.`);
    return 0;
  }
  console.log("Гейты приёмочных тестов не пройдены:");
  for (const p of problems) console.log(`- ${p}`);
  return 1;
}

/** Приёмочные тесты из коммита «Тесты: …» должны падать на нём самом, до кода. На HEAD их прогоняет обычный шаг тестов. */
function red({ commits, testFiles }) {
  const cmd = process.env.ACCEPTANCE_CMD;
  if (!cmd) {
    console.log("ACCEPTANCE_CMD не задан — проверка «красный → зелёный» пропущена.");
    return 0;
  }
  // Первый коммит тестов, после которого в PR есть код: тесты пишутся до кода. Более поздние коммиты «Тесты: …»
  // (автор тестов поправил тест вместе с acceptance.md) красными уже быть не обязаны.
  const isCode = (c) => c.files.some((f) => !TEST_FILE.test(f) && !isAcceptance(f) && !f.startsWith("openspec/") && !f.startsWith(".agentic-sdlc/"));
  const testsCommit = commits.find((c) => TESTS_COMMIT.test(c.subject) && c.files.some((f) => f in testFiles));
  const before = testsCommit ? commits.slice(0, commits.indexOf(testsCommit)) : [];
  const codeAfter = testsCommit && commits.slice(commits.indexOf(testsCommit) + 1).some(isCode);
  if (testsCommit && before.some(isCode)) {
    console.log(`Код появился в PR раньше первого коммита тестов ${testsCommit.sha.slice(0, 7)}: ${before.filter(isCode).map((c) => c.sha.slice(0, 7)).join(", ")}. Приёмочные тесты пишутся до кода.`);
    return 1;
  }
  if (!testsCommit || !codeAfter) {
    console.log("Нет коммита «Тесты: …» перед кодом — проверка «красный → зелёный» не нужна (PR со спекой или без новых тестов).");
    return 0;
  }
  const targets = testsCommit.files.filter((f) => f in testFiles);
  const dir = join(mkdtempSync(join(tmpdir(), "red-")), "wt");
  git("worktree", "add", "-q", "--detach", dir, testsCommit.sha);
  for (const deps of ["node_modules", ".venv"]) if (existsSync(deps) && !existsSync(join(dir, deps))) symlinkSync(join(process.cwd(), deps), join(dir, deps));
  const run = spawnSync("bash", ["-c", `${cmd} ${targets.map((t) => `'${t}'`).join(" ")}`], { cwd: dir, encoding: "utf8" });
  git("worktree", "remove", "--force", dir);
  const output = `${run.stdout}\n${run.stderr}`.split("\n").slice(-25).join("\n");
  if (run.status === 0) {
    console.log(`На коммите тестов ${testsCommit.sha.slice(0, 7)} приёмочные тесты уже проходят — до кода они ничего не проверяют:\n${output}`);
    return 1;
  }
  console.log(`Красный → зелёный: на ${testsCommit.sha.slice(0, 7)} приёмочные тесты падают (код ${run.status}), на HEAD их прогоняет шаг тестов.\n${output}`);
  return 0;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) process.exit(main());
