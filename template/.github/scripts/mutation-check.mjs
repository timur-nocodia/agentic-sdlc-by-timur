#!/usr/bin/env node
// Мутационный гейт конвейера Agentic SDLC (CI): ловит тесты, которые не могут упасть.
//
//   ACCEPTANCE_CMD="npx vitest run" node .github/scripts/mutation-check.mjs <база>
//
// В строки кода, изменённые в PR, по одной вносятся мелкие поломки (=== → !==, < → >=, && → ||, true → false, + → -).
// После каждой прогоняются тесты PR: приёмочные и изменённые файлы тестов. Поломку заметили (тесты упали) — «убита»;
// не заметили — «выжила»: эту строку тесты не проверяют. Доля убитых ниже MUTATION_MIN (по умолчанию 60%) — красный.
// Не зависит от стека: правки текстовые, тесты запускает команда проекта. Отчёт — в файл MUTATION_REPORT.
import { execFileSync, spawnSync } from "node:child_process";
import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const TEST_FILE = /(\.test\.|\.spec\.|_test\.[a-z]+$|(^|\/)test_[^/]*\.py$|(^|\/)tests?\/)/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rb|java|kt|cs|rs|php|swift)$/;
const SKIP_PATH = /(^|\/)(?:\.github|\.claude|\.agents|openspec|docs|node_modules|dist|build|migrations|adversarial-tests)\//;
const SKIP_LINE = /^\s*(?:\/\/|#|\*|\/\*|import\b|from\b.*\bimport\b|export\s+(?:type|interface)\b|type\b|interface\b|@|package\b|use\b|console\.|print\(|log(?:ger)?\.)/;

/** Замены: [что искать, на что менять]. Операторы — только отделённые пробелами: так не задеваются `=>`, `->`, `<T>`. */
const OPERATORS = [
  [/ === /g, " !== "],
  [/ !== /g, " === "],
  [/ == /g, " != "],
  [/ != /g, " == "],
  [/ <= /g, " > "],
  [/ >= /g, " < "],
  [/ < /g, " >= "],
  [/ > /g, " <= "],
  [/ && /g, " || "],
  [/ \|\| /g, " && "],
  [/ and /g, " or "],
  [/ or /g, " and "],
  [/\btrue\b/g, "false"],
  [/\bfalse\b/g, "true"],
  [/\bTrue\b/g, "False"],
  [/\bFalse\b/g, "True"],
  [/ \+ /g, " - "],
  [/ - /g, " + "],
];

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();

/**
 * Строка с закрашенными строковыми литералами и комментарием в конце строки: операторы внутри текста не мутируются —
 * такую поломку тесты заметить не могут. Длина сохраняется.
 */
export function maskStrings(line) {
  const dots = (n) => "\u00b7".repeat(Math.max(0, n));
  const noStrings = line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (s) => s[0] + dots(s.length - 2) + (s.length > 1 ? s.at(-1) : ""));
  // «//» и «#» как начало комментария: после кода и пробела (не «#поле» класса и не «://» в адресе — он уже закрашен).
  const comment = /(?:^|\s)(?:\/\/|#\s)/.exec(noStrings);
  return comment ? noStrings.slice(0, comment.index) + dots(noStrings.length - comment.index) : noStrings;
}

/** Мутанты одной строки: [{ column, from, to, text }] — text — строка с одной заменой. */
export function mutantsOf(line) {
  if (SKIP_LINE.test(line) || !/[A-Za-z0-9]/.test(line)) return [];
  const masked = maskStrings(line);
  const out = [];
  for (const [pattern, replacement] of OPERATORS) {
    for (const m of masked.matchAll(pattern)) {
      out.push({ column: m.index, from: m[0].trim(), to: replacement.trim(), text: line.slice(0, m.index) + replacement + line.slice(m.index + m[0].length) });
    }
  }
  return out.sort((a, b) => a.column - b.column);
}

/** Номера добавленных и изменённых строк файла в PR (по унифицированному диффу без контекста). */
export function changedLines(diff) {
  const lines = [];
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) lines.push(start + i);
  }
  return lines;
}

/** Не больше max элементов, равномерно по списку — без случайности: прогон повторяем. */
export function sample(items, max) {
  if (items.length <= max) return items;
  return Array.from({ length: max }, (_, i) => items[Math.floor((i * items.length) / max)]);
}

function runTests(cmd, tests, timeoutMs) {
  const started = Date.now();
  const r = spawnSync("bash", ["-c", `${cmd} ${tests.map((t) => `'${t}'`).join(" ")}`], { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL" });
  return { ok: r.status === 0, ms: Date.now() - started, timedOut: r.error?.code === "ETIMEDOUT" };
}

function main() {
  const base = process.argv[2] ?? "origin/main";
  const cmd = process.env.ACCEPTANCE_CMD;
  const min = Number(process.env.MUTATION_MIN ?? 60);
  const max = Number(process.env.MUTATION_MAX ?? 40);
  const reportPath = process.env.MUTATION_REPORT ?? "mutation-report.md";
  const report = (text, code) => {
    writeFileSync(reportPath, `<!-- mutation-gate -->\n## Мутационный гейт\n\n${text}\n`);
    console.log(text);
    return code;
  };
  if (!cmd) return report("ACCEPTANCE_CMD не задан — гейт пропущен.", 0);

  const mergeBase = git("merge-base", base, "HEAD");
  const files = git("diff", "--name-only", "--diff-filter=AMR", `${mergeBase}...HEAD`).split("\n").filter(Boolean);
  const tests = files.filter((f) => TEST_FILE.test(f) && SOURCE.test(f));
  const sources = files.filter((f) => SOURCE.test(f) && !TEST_FILE.test(f) && !SKIP_PATH.test(f));
  if (sources.length === 0 || tests.length === 0) return report("В PR нет изменённого кода или тестов к нему — проверять нечего.", 0);

  const baseline = runTests(cmd, tests, 600_000);
  if (!baseline.ok) return report("Тесты PR не проходят и без поломок — гейт не запускался; смотри шаг тестов.", 0);
  const timeoutMs = Math.max(30_000, baseline.ms * 3);

  const candidates = [];
  for (const file of sources) {
    const lines = readFileSync(file, "utf8").split("\n");
    for (const n of changedLines(git("diff", "-U0", `${mergeBase}...HEAD`, "--", file))) {
      for (const mutant of mutantsOf(lines[n - 1] ?? "")) candidates.push({ file, line: n, ...mutant });
    }
  }
  if (candidates.length === 0) return report("В изменённых строках нет условий и операторов, которые можно сломать, — проверять нечего.", 0);

  const survived = [];
  const picked = sample(candidates, max);
  for (const mutant of picked) {
    const original = readFileSync(mutant.file, "utf8");
    const lines = original.split("\n");
    const before = lines[mutant.line - 1];
    lines[mutant.line - 1] = mutant.text;
    writeFileSync(mutant.file, lines.join("\n"));
    try {
      const run = runTests(cmd, tests, timeoutMs);
      if (run.ok) survived.push({ ...mutant, before });
    } finally {
      writeFileSync(mutant.file, original);
    }
  }

  const killed = picked.length - survived.length;
  const score = Math.round((killed / picked.length) * 100);
  const enough = picked.length >= 5;
  const rows = survived.map((s) => `| \`${s.file}:${s.line}\` | \`${s.from}\` → \`${s.to}\` | \`${s.before.trim().slice(0, 90).replaceAll("|", "\\|")}\` |`).join("\n");
  const summary =
    `Поломок в изменённых строках: ${picked.length}${candidates.length > picked.length ? ` из ${candidates.length} возможных` : ""}. ` +
    `Тесты заметили ${killed}, не заметили ${survived.length}. Доля замеченных — **${score}%** (порог ${min}%).`;
  const table = survived.length > 0 ? `\n\nНе замеченные поломки — эти строки тесты не проверяют:\n\n| Где | Поломка | Строка |\n|---|---|---|\n${rows}` : "";
  const note = enough ? "" : "\n\nПоломок меньше пяти — по такой выборке гейт не красит PR.";
  return report(summary + table + note, enough && score < min ? 1 : 0);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) process.exit(main());
