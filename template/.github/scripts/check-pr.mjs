// Проверка оформления PR в CI: номер задачи в названии (по ISSUE_PREFIX) и заполненный блок «Опасность слияния».
// Поставлено agentic-sdlc init. Без зависимостей: node .github/scripts/check-pr.mjs
// Окружение: PR_JSON — путь к выводу `gh pr view <номер> --json title,body`;
// ISSUE_PREFIX — "#" (GitHub Issues), латинский префикс вида "PROJ" (Linear/Jira/YouTrack) или "NONE"/пусто (без проверки префикса).
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import console from "node:console";
import process from "node:process";

const RISK_HEADING = "Опасность слияния";
const REVERSIBILITY = { обратимо: true, необратимо: false };
const SCOPES = { "одна функция": "function", "одно приложение": "app", "вся система": "system" };
const SCOPE_LABELS = { function: "одна функция", app: "одно приложение", system: "вся система" };

export function checkPullRequest(pr, issuePrefix = "") {
  const errors = titleErrors(pr.title, issuePrefix);
  const risk = readMergeRisk(pr.body ?? "");
  if ("error" in risk) return { errors: [...errors, risk.error] };
  return { errors, risk };
}

export function readMergeRisk(body) {
  const section = findSection(body, RISK_HEADING);
  if (section === null) return { error: `В описании PR нет раздела «## ${RISK_HEADING}». Возьми шаблон PR целиком.` };
  const checked = checkedItems(section);
  const reversible = pickOne(checked, REVERSIBILITY, "обратимость", "обратимо или необратимо");
  const scope = pickOne(checked, SCOPES, "охват", "одна функция, одно приложение или вся система");
  const problems = [reversible, scope].flatMap((r) => ("error" in r ? [r.error] : []));
  if (problems.length > 0) return { error: `«${RISK_HEADING}» заполнена неверно: ${problems.join("; ")}.` };
  return { reversible: reversible.value, scope: scope.value };
}

function titleErrors(title, issuePrefix) {
  const prefix = String(issuePrefix ?? "").trim();
  // Исключение — разбор недели (retro.yml): правила по повторяющимся замечаниям, без задачи в трекере.
  if (/^\[retro\] \S/.test(title)) return [];
  if (prefix === "" || prefix.toUpperCase() === "NONE") {
    return title.trim().length > 0 ? [] : ["Название PR не может быть пустым."];
  }
  if (prefix === "#" || prefix.toUpperCase() === "GH") {
    return /^\[#[1-9]\d*\] \S/.test(title)
      ? []
      : [`Название PR должно начинаться с номера задачи GitHub Issues: «[#123] Что сделано». Сейчас: «${title}»`];
  }
  if (!/^[A-Z][A-Z0-9]*$/.test(prefix)) return [`Неверный префикс задачи ISSUE_PREFIX: «${prefix}»`];
  return new RegExp(`^\\[${prefix}-[1-9]\\d*\\] \\S`).test(title)
    ? []
    : [`Название PR должно начинаться с номера задачи: «[${prefix}-123] Что сделано». Сейчас: «${title}»`];
}

function findSection(body, heading) {
  const lines = body.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{2,3}\s/.test(l.trim()) && headingText(l) === heading);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,3}\s/.test(l.trim()));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

function headingText(line) {
  return line.trim().replace(/^#+\s*/, "").replace(/[\s:]+$/, "").replace(/\s+/g, " ");
}

function checkedItems(section) {
  return section
    .split("\n")
    .map((l) => /^\s*[-*]\s+\[[xX]\]\s+(.+)$/.exec(l)?.[1]?.trim().toLowerCase())
    .filter((label) => label !== undefined);
}

function pickOne(checked, options, name, hint) {
  const found = Object.keys(options).filter((key) =>
    checked.some((label) => label === key || label.startsWith(`${key} `) || label.startsWith(`${key}—`)),
  );
  if (found.length !== 1) return { error: `${name} — отметь ровно один вариант (${hint}), отмечено: ${found.length}` };
  return { value: options[found[0]] };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const raw = JSON.parse(readFileSync(process.env.PR_JSON ?? "pr.json", "utf8"));
  const pr = { title: typeof raw?.title === "string" ? raw.title : "", body: typeof raw?.body === "string" ? raw.body : "" };
  const { errors, risk } = checkPullRequest(pr, process.env.ISSUE_PREFIX ?? "");
  if (errors.length > 0) {
    for (const e of errors) console.error(`✗ ${e}`);
    process.exit(1);
  }
  console.log(`✓ Оформление PR в порядке. Опасность: ${risk.reversible ? "обратимо" : "необратимо"} · ${SCOPE_LABELS[risk.scope]}.`);
}
