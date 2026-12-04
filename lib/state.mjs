// Durable Workflow State: файловый чекпоинт этапов задачи (.agentic-sdlc/state/<id>.json).
// Позволяет агенту и человеку безопасно продолжать работу после сбоя, таймаута или компакции контекста без дублей.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const STATE_DIR = ".agentic-sdlc/state";

export const FEATURE_PHASES = ["spec", "tests", "code", "audit", "archive", "pr", "done"];
export const BUG_PHASES = ["repro", "fix", "audit", "pr", "done"];

const SAFE_ID = /^[A-Za-z0-9._#-]+$/;

function statePath(repoDir, id) {
  if (!SAFE_ID.test(id)) throw new Error(`Недопустимый идентификатор задачи: «${id}»`);
  return join(repoDir, STATE_DIR, `${id.replaceAll("#", "gh-")}.json`);
}

/** Список допустимых фаз для типа задачи. */
export function phasesFor(kind) {
  return kind === "bug" ? BUG_PHASES : FEATURE_PHASES;
}

/** Создаёт (или перезаписывает при force) чекпоинт задачи. */
export function initState(repoDir, { id, kind = "feature", change = null, maxAuditRounds = 3, force = false }) {
  if (!["feature", "bug"].includes(kind)) throw new Error(`Неизвестный тип задачи: «${kind}» (feature | bug)`);
  const path = statePath(repoDir, id);
  if (existsSync(path) && !force) return readState(repoDir, id);
  mkdirSync(join(repoDir, STATE_DIR), { recursive: true });
  const now = new Date().toISOString();
  const initialPhase = phasesFor(kind)[0];
  const state = {
    schemaVersion: 1,
    id,
    kind,
    change,
    phase: initialPhase,
    testsCommit: null,
    auditRounds: 0,
    maxAuditRounds,
    lastVerdict: null,
    escalate: false,
    createdAt: now,
    updatedAt: now,
    history: [{ phase: initialPhase, at: now, note: "created" }],
  };
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

/** Читает чекпоинт задачи (или null, если не найден). */
export function readState(repoDir, id) {
  const path = statePath(repoDir, id);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Список всех сохранённых чекпоинтов задач в репозитории. */
export function listStates(repoDir) {
  const dir = join(repoDir, STATE_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
}

/** Переводит задачу на указанную фазу (с сохранением истории и опционального хеша коммита тестов). */
export function setPhase(repoDir, id, phase, { testsCommit, note } = {}) {
  const state = readState(repoDir, id);
  if (!state) throw new Error(`Состояние для задачи «${id}» не найдено — сначала state init`);
  const allowed = phasesFor(state.kind);
  if (!allowed.includes(phase)) throw new Error(`Недопустимая фаза «${phase}» для ${state.kind} (допустимо: ${allowed.join(", ")})`);
  const now = new Date().toISOString();
  state.phase = phase;
  if (testsCommit) state.testsCommit = testsCommit;
  state.updatedAt = now;
  state.history.push({ phase, at: now, ...(note ? { note } : {}) });
  writeFileSync(statePath(repoDir, id), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

/** Фиксирует вердикт test-auditor (PASS/ПРИНЯТО или RETURN/ВОЗВРАТ) и эскалацию после maxAuditRounds кругов. */
export function recordAudit(repoDir, id, verdict, { note } = {}) {
  const state = readState(repoDir, id);
  if (!state) throw new Error(`Состояние для задачи «${id}» не найдено`);
  const norm = String(verdict).toUpperCase();
  const accepted = norm === "PASS" || norm === "ПРИНЯТО";
  const returned = norm === "RETURN" || norm === "ВОЗВРАТ";
  if (!accepted && !returned) throw new Error(`Неизвестный вердикт «${verdict}» (ожидается PASS/ПРИНЯТО или RETURN/ВОЗВРАТ)`);

  const now = new Date().toISOString();
  state.auditRounds += 1;
  state.lastVerdict = accepted ? "PASS" : "RETURN";
  if (accepted) {
    state.escalate = false;
    state.phase = state.kind === "feature" ? "archive" : "pr";
  } else {
    state.phase = state.kind === "feature" ? "code" : "fix";
    if (state.auditRounds >= state.maxAuditRounds) state.escalate = true;
  }
  state.updatedAt = now;
  state.history.push({ phase: state.phase, at: now, verdict: state.lastVerdict, round: state.auditRounds, ...(note ? { note } : {}) });
  writeFileSync(statePath(repoDir, id), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

/** Возвращает конкретную подсказку следующего действия для возобновления прерванной сессии. */
export function resumeHint(state) {
  if (!state) return "Состояние не найдено.";
  if (state.escalate) {
    return `ЭСКАЛАЦИЯ: задача ${state.id} вернулась с приёмки ${state.auditRounds} раз(а) (лимит ${state.maxAuditRounds}). Остановись и опиши проблему владельцу в задаче.`;
  }
  const hints = {
    spec: "Создай предложение OpenSpec и приёмочные тесты в acceptance.md (test-author, режим «в спеку»), открой PR спеки.",
    tests: "Запусти test-author (режим «перенести») для переноса acceptance.md в файлы и зафиксируй testsCommit.",
    repro: "Запусти test-author (режим «баг») для создания падающего теста воспроизведения.",
    code: "Запусти implementer по группам задач tasks.md (приёмочные тесты не менять), затем переходи к audit.",
    fix: "Запусти implementer по diagnosing-bugs для минимальной правки, затем переходи к audit.",
    audit: `Запусти test-auditor (коммит тестов: ${state.testsCommit ?? "не указан"}) и запиши вердикт.`,
    archive: `Выполни архив изменения (${state.change ?? "<имя>"}) последним коммитом (openspec archive), затем переходи к pr.`,
    pr: "Пройди раздел «Сдача» sdlc-flow: локальные проверки, оформление PR по шаблону и ожидание `gh pr checks --watch`.",
    done: "Задача завершена.",
  };
  return `[${state.id} · ${state.kind} · фаза: ${state.phase}] ${hints[state.phase] ?? ""}`;
}
