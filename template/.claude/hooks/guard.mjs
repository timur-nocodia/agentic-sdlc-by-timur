#!/usr/bin/env node
// Хук PreToolUse конвейера Agentic SDLC: то, что нельзя оставлять на совесть агента.
// - implementer не меняет приёмочные тесты (файлы с «acceptance» в имени);
// - test-auditor ничего не меняет в репозитории;
// - никто не добавляет в тесты .only / .skip / xit / pytest.mark.skip (кроме test-author) и не пушит с --force / --no-verify;
// - в автономном конвейере (AGENTIC_SDLC_PIPELINE=1 — ставится только на ВМ/серверах агентов) ведущий не пишет код и тесты сам:
//   ему можно менять openspec/ и файлы вне репозитория (/tmp), остальное — через implementer и test-author.
//   Человек со своим Claude Code на ноутбуке или devbox этим правилом не ограничен.
// Отказ — JSON с permissionDecision "deny"; ведущий получает причину и решает, что делать.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, normalize, resolve } from "node:path";
import process from "node:process";

const TEST_FILE = /(\.test\.|\.spec\.|_test\.[a-z]+$|(^|\/)test_[^/]*\.py$|(^|\/)tests?\/)/i;
/** Приёмочное — файл теста с «acceptance» в имени или acceptance.md изменения OpenSpec. Скрипты и модули продукта — нет. */
const isAcceptance = (f) => (/acceptance/i.test(f.split("/").pop()) && TEST_FILE.test(f) && !f.endsWith(".md")) || /(^|\/)openspec\/changes\/.*\/acceptance\.md$/.test(f);
/** Упоминание приёмочного файла в команде Bash. */
const ACCEPTANCE_IN_COMMAND = /[\w./-]*acceptance[\w.-]*\.(?:test|spec)\.[\w]+|[\w./-]*test_[\w-]*acceptance[\w-]*\.py|[\w./-]*_acceptance(?:_test)?\.py|openspec\/changes\/[\w./-]*acceptance\.md/i;
// .only/.skip/.todo в любой цепочке: it.skip(, test.only.each(, describe.concurrent.skip(.
const FOCUS_OR_SKIP =
  /\b(?:it|test|describe|context|suite)(?:\.\w+)*\.(?:only|skip|todo)\b(?:\.\w+)*\s*\(|\b(?:fit|fdescribe|xit|xdescribe|xtest)\s*\(|@pytest\.mark\.(?:skip|xfail)\b|\bpytest\.skip\s*\(/g;
const AUDITOR_FORBIDDEN = /\bgit\s+(?:commit|push|reset|rebase|merge(?!-base)|restore|checkout|stash|cherry-pick|revert|am|apply)\b|\b(?:sed\s+-i|perl\s+-[a-z]*i)\b/;
// Принудительный пуш: --force, -f, --force-with-lease и refspec с «+» (git push origin +HEAD:main).
const FORCE_PUSH = /\bgit\s+push\b[^\n]*(?:\s--force\b|\s-f\b|\s--force-with-lease\b|\s\+[\w/:.@-]+)|--no-verify\b/;

const LEAD_REASON =
  "Ведущий конвейера не пишет код и тесты сам: тесты — субагент test-author, код и правки — implementer. Сам меняй только openspec/ и файлы вне репозитория.";

/** Путь внутри репозитория вне openspec/ (или приёмочный) — то, что ведущему править нельзя. Путь нормализуется: «..» не обходит. */
function leadForbidden(path, cwd) {
  if (path === "/dev/null") return false;
  const abs = resolve(cwd, path);
  const root = normalize(cwd);
  if (abs !== root && !abs.startsWith(`${root}/`)) return false; // вне репозитория: /tmp
  const rel = abs.slice(root.length + 1);
  return (!rel.startsWith("openspec/") && !rel.startsWith(".agentic-sdlc/")) || isAcceptance(rel); // acceptance.md — тесты, их пишет test-author
}

/**
 * Разбор команды: тела heredoc убраны, строки в кавычках заменены метками \uE000<n>\uE000 — «>» и «->» внутри текста
 * не перенаправления, а путь в кавычках остаётся путём (unquote возвращает его по метке).
 */
function parse(command) {
  const quoted = [];
  const text = command
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\2(?=\n|$)/g, "<<$2$3")
    .replace(/'([^']*)'|"([^"]*)"/g, (_, a, b) => `\uE000${quoted.push(a ?? b) - 1}\uE000`);
  const unquote = (word) => word.replace(/\uE000(\d+)\uE000/g, (_, i) => quoted[Number(i)]);
  return { text, unquote };
}
/** Цели перенаправлений вывода (>, >>), кроме 2>&1 и >&2. */
const redirectTargets = (command) => {
  const { text, unquote } = parse(command);
  return [...text.matchAll(/(?<![0-9&>-])>>?\s*([^\s;&|<>]+)/g)].map((m) => unquote(m[1]));
};
/** Файлы, в которые пишут tee и dd of=. */
const teeTargets = (command) => {
  const { text, unquote } = parse(command);
  const tee = [...text.matchAll(/\btee\b((?:\s+[^\s;&|<>]+)+)/g)].flatMap((m) => m[1].trim().split(/\s+/).filter((w) => !w.startsWith("-")));
  const dd = [...text.matchAll(/\bof=([^\s;&|<>]+)/g)].map((m) => m[1]);
  return [...tee, ...dd].map(unquote);
};
/**
 * Пути в команде: слова вне кавычек, похожие на путь, и строки в кавычках, целиком похожие на путь к файлу
 * (`open('src/a.ts','w')`). Выражения sed и прочий текст в кавычках путями не считаются.
 */
function pathWords(command) {
  const quoted = [...command.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2]).filter((q) => /^[\w.@-][\w./@-]*\.[A-Za-z]{1,5}$/.test(q));
  const bare = command
    .replace(/'[^']*'|"[^"]*"/g, " ")
    .split(/[\s;&|<>()]+/)
    .map((w) => w.replace(/^[\w-]+=/, "")) // of=src/a.ts, --output=src/a.ts
    .filter((w) => w && !w.startsWith("-") && (/\//.test(w) || /\.[A-Za-z]{1,5}$/.test(w)));
  return [...bare, ...quoted];
}

/** Команды, которые меняют файлы, названные в аргументах. */
const FILE_OPS = /\bsed\s+-i|\bperl\s+-[a-z]*i|\.write\(|write_text\(|writeFileSync\(|\btee\b|\b(?:cp|mv|rsync|install|ln|truncate|dd)\b/;
/** Команды, которые меняют рабочее дерево целиком. */
const TREE_OPS = /\bgit\s+(?:apply|am|checkout\s+\S+\s+--|restore|cherry-pick|revert|stash\s+pop)\b|\bpatch\b/;

/** Ведущий пишет в репозиторий вне openspec/: перенаправлением, правкой на месте, копированием или патчем. */
function leadWritesRepo(command, cwd) {
  if ([...redirectTargets(command), ...teeTargets(command)].some((target) => leadForbidden(target, cwd))) return true;
  if (TREE_OPS.test(command)) return true;
  if (!FILE_OPS.test(command)) return false;
  return pathWords(command).some((f) => leadForbidden(f, cwd));
}

/** Команда меняет приёмочный файл: пишет в него перенаправлением или называет его рядом с правкой файлов. */
function writesAcceptance(command) {
  if ([...redirectTargets(command), ...teeTargets(command)].some((t) => ACCEPTANCE_IN_COMMAND.test(t))) return true;
  if (!ACCEPTANCE_IN_COMMAND.test(command)) return false;
  const withoutTee = command.replace(/\btee\b/g, "");
  return FILE_OPS.test(withoutTee) || /\bgit\s+(?:checkout|restore|rm|mv|stash)\b|\b(?:rm|python3?\s+-c|node\s+-e)\b/.test(command);
}

function deny(reason) {
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }),
  );
  process.exit(0);
}

function countMarks(text) {
  return (String(text ?? "").match(FOCUS_OR_SKIP) ?? []).length;
}

/**
 * Файл до и после правки: [старое, новое]. Для Edit и MultiEdit правка применяется ко всему файлу — фрагмент
 * «it.each» → «it.skip.each» без скобки иначе не распознать.
 */
function writtenText(tool, input, path) {
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (tool === "Write") return [current ?? "", input.content];
  const edits = tool === "Edit" ? [input] : tool === "MultiEdit" ? (input.edits ?? []) : [];
  if (current === null) return [edits.map((e) => e.old_string).join("\n"), edits.map((e) => e.new_string).join("\n")];
  let next = current;
  for (const e of edits) next = e.replace_all ? next.split(e.old_string).join(e.new_string) : next.replace(e.old_string, () => e.new_string);
  return [current, next];
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", () => {
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    process.exit(0); // не наш формат — не мешаем
  }
  const tool = event.tool_name ?? "";
  const input = event.tool_input ?? {};
  // Субагент из плагина приходит с префиксом: «agentic-sdlc:implementer».
  const agent = String(event.agent_type ?? "").replace(/^[\w.-]+:/, "");
  const cwd = event.cwd ?? process.cwd();
  const pipelineLead = process.env.AGENTIC_SDLC_PIPELINE === "1" && agent === "";

  if (tool === "Bash") {
    const command = String(input.command ?? "");
    if (FORCE_PUSH.test(command)) deny("Пуш с --force и коммиты с --no-verify запрещены правилами конвейера.");
    // git worktree add/remove разрешён, но только сама эта команда: «worktree add … && git commit» — отказ.
    if (agent === "test-auditor" && AUDITOR_FORBIDDEN.test(command.replace(/\bgit\s+worktree\s+(?:add|remove|list|prune)\b[^;&|\n]*/g, ""))) {
      deny("test-auditor только проверяет: менять историю и файлы репозитория нельзя. Для прогона старого коммита — git worktree add /tmp/audit-<хеш> <коммит>.");
    }
    if (pipelineLead && leadWritesRepo(command, cwd)) deny(LEAD_REASON);
    if (agent === "implementer" && writesAcceptance(command)) {
      deny("Приёмочные тесты (файлы с «acceptance» в имени) меняет только test-author. Если тест неверен — верни это ведущему.");
    }
    process.exit(0);
  }

  if (!["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool)) process.exit(0);
  const file = String(input.file_path ?? input.notebook_path ?? "");
  const path = isAbsolute(file) ? file : join(cwd, file);

  if (agent === "test-auditor") deny("test-auditor ничего не правит — только выносит вердикт.");
  if (pipelineLead && leadForbidden(path, cwd)) deny(LEAD_REASON);
  if (agent === "implementer" && isAcceptance(file)) {
    deny("Приёмочные тесты (файлы с «acceptance» в имени) меняет только test-author. Если тест неверен — верни это ведущему с объяснением.");
  }
  if (agent !== "test-author" && TEST_FILE.test(file)) {
    const [before, after] = writtenText(tool, input, path);
    if (countMarks(after) > countMarks(before)) {
      deny("Нельзя добавлять .only / .skip / .todo / xit / pytest.mark.skip: тесты не отключают, а чинят код или возвращают вопрос ведущему.");
    }
  }
  process.exit(0);
});
