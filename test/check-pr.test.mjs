import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPullRequest, readMergeRisk } from "../template/.github/scripts/check-pr.mjs";

const body = (rev, scope) => `## Что и зачем\nтекст\n\n## Опасность слияния\n<!-- отметь -->\n- [${rev === "обратимо" ? "x" : " "}] обратимо\n- [${rev === "необратимо" ? "x" : " "}] необратимо — миграция\n- [${scope === "одна функция" ? "x" : " "}] одна функция\n- [${scope === "вся система" ? "x" : " "}] вся система\n\n## Как проверено\n- [x] обратимо — вне раздела`;

test("пропускает PR с префиксом задачи (Linear/Jira) и заполненной опасностью", () => {
  assert.deepEqual(checkPullRequest({ title: "[APP-5] Текст", body: body("обратимо", "одна функция") }, "APP"), {
    errors: [], risk: { reversible: true, scope: "function" },
  });
});

test("пропускает PR с номером GitHub Issues (#123)", () => {
  assert.deepEqual(checkPullRequest({ title: "[#42] Добавить фильтр", body: body("обратимо", "одна функция") }, "#"), {
    errors: [], risk: { reversible: true, scope: "function" },
  });
  assert.equal(checkPullRequest({ title: "[APP-42] Неверный формат", body: body("обратимо", "одна функция") }, "#").errors.length, 1);
});

test("режим NONE или пустой ISSUE_PREFIX не требует номер задачи в заголовке", () => {
  assert.deepEqual(checkPullRequest({ title: "Улучшить кеширование", body: body("обратимо", "одна функция") }, "NONE").errors, []);
  assert.deepEqual(checkPullRequest({ title: "Улучшить кеширование", body: body("обратимо", "одна функция") }, "").errors, []);
});

test("префикс команды берётся из настроек проекта", () => {
  assert.equal(checkPullRequest({ title: "[OTH-5] Текст", body: body("обратимо", "одна функция") }, "APP").errors.length, 1);
});

test("сообщает обе ошибки: без номера и без отметок", () => {
  assert.equal(checkPullRequest({ title: "без номера", body: body("", "") }, "APP").errors.length, 2);
});

test("находит раздел с двоеточием в заголовке", () => {
  assert.deepEqual(readMergeRisk("## Опасность слияния:\n- [x] необратимо\n- [x] вся система"), { reversible: false, scope: "system" });
});

test("требует раздел", () => {
  assert.match(readMergeRisk("## Другое").error, /нет раздела/);
});

test("не считает отметки в HTML-комментарии", () => {
  assert.match(readMergeRisk("## Опасность слияния\n<!--\n- [x] обратимо\n- [x] одна функция\n-->").error, /отмечено: 0/);
});

test("разбор недели без задачи в трекере: [retro] в названии", () => {
  assert.deepEqual(checkPullRequest({ title: "[retro] Повторяющиеся замечания", body: body("обратимо", "одна функция") }, "APP").errors, []);
  assert.equal(checkPullRequest({ title: "[retro]", body: body("обратимо", "одна функция") }, "APP").errors.length, 1);
});
