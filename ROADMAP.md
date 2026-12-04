# Roadmap и ресерч-анализ улучшений Agentic SDLC

Этот документ — системный аудит текущего конвейера `agentic-sdlc` на основе современных исследований и индустриальных практик Agentic SDLC / Agent Harness Engineering (Anthropic *Building Effective Agents* & *Harness Design*, Spec-Driven Development, Eval-Driven Development, Multi-Agent Verification Loops) и приоритизированный план развития.

---

## 1. Что уже сделано на уровне best-in-class

Текущий конвейер закрывает большинство системных провалов «vibe coding» за счёт **инженерного харнесса**, а не одних промптов:

- **Spec-Driven Development (OpenSpec):** спека и приёмочные тесты (`acceptance.md`) утверждаются человеком до написания кода.
- **Разделение ролей (Separation of Duties):** ведущий (`sdlc-flow`) → `test-author` (тесты до кода) → `implementer` (код по TDD) → `test-auditor` (независимая read-only приёмка).
- **Детерминированные гейты против reward hacking:**
  - `guard.mjs` (PreToolUse) жёстко блокирует подмену приёмочных тестов, `.skip`/`.only` и `--force`.
  - `check-acceptance.mjs` в CI проверяет совпадение тестов с утверждённым `acceptance.md`, чистоту коммитов «Тесты: …» и гейт **Red → Green** в отдельном `git worktree`.
  - `mutation-check.mjs` ловит «тесты, которые не могут упасть», без затрат LLM-токенов.
  - `adversarial.yml` запускает независимого агента-тестировщика без контекста автора.
- **Самообучающийся контур ревью (`review.yml` + `retro.yml`):** структурированные findings (`/tmp/review-findings.json`) агрегируются раз в неделю и превращаются в PR-обновления `REVIEW.md` и `CODING_STANDARDS.md`.
- **Behavioral Evals (`evals/`):** регрессионные прогоны самого харнесса на реальных моделях (включая prompt-injection тест).

---

## 2. Выявленные пробелы и архитектурные риски (по ресерчам Agentic SDLC)

Оценка проведена по 5 измерениям харнесс-инжиниринга: **архитектура, безопасность, состояние и устойчивость, контекст/память/оценки, наблюдаемость и экономика**.

### P0 — Безопасность, цепочка поставок и стоимость (High Leverage)

1. **Пиннинг сторонних навыков (Supply-Chain Security)** ✅ *(реализовано в v1.2)*
   - При установке и обновлении формируется `.agents/skills/skills.lock.json` с точным commit SHA и SHA-256 хешем всех файлов каждого стороннего навыка.
   - В режиме `--frozen-skills` (включён по умолчанию в пресете `strict`) скачивание идёт строго на зафиксированный коммит, а при несовпадении SHA-256 установка блокируется без перезаписи локальной копии.
   - Добавлена команда `agentic-sdlc skills-upgrade [--dry-run]` и проверка целостности `skills.lock.json` в `doctor`.

2. **Контроль бюджета токенов, циклов и Circuit Breakers** ✅ *(реализовано в v1.1)*
   - Добавлены лимиты стоимости `--max-cost-usd` во все AI-workflows (`REVIEW_MAX_COST_USD`, `ADVERSARIAL_MAX_COST_USD`, `RETRO_MAX_COST_USD`, `EVALS_MAX_COST_USD`).
   - В `review.yml` встроен circuit breaker (`REVIEW_MAX_ROUNDS`, по умолчанию 5): при достижении лимита раундов на ветке авто-ревью останавливается с эскалацией владельцу (перезапуск возможен вручную через `workflow_dispatch`).

3. **Конфигурируемый единый файл политики (`.agentic-sdlc.json`)** ✅ *(реализовано в v1.1–v1.2)*
   - Единая схема `.agentic-sdlc.json` (`preset`, `tracker`, `prefix`, `auth`, `skills.frozen`, `ci`, `models`, `sandbox.extraAllowedDomains`) с валидацией `validateConfig` в `doctor` и синхронизацией `extraAllowedDomains` в `.claude/settings.json` при `update`.

---

### P1 — Состояние, возобновляемость и качество контекста (State, Context & Verification)

4. **Явная машина состояний и возобновляемость (Durable Workflow State)** ✅ *(реализовано в v2.0)*
   - Добавлен модуль `lib/state.mjs` и CLI `agentic-sdlc state <init|show|set|audit|list>`: чекпоинты хранятся в `.agentic-sdlc/state/<id>.json` с детерминированным `resumeHint` и авто-эскалацией после 3 кругов возврата с приёмки.

5. **Контекстная инженерия и «карта радиуса поражения» (Blast-Radius & Repo Map)** *(v2.1+)*
   - *Идея на будущее:* добавить опциональную генерацию графа зависимостей модулей (или LSP/MCP-интеграцию — TypeScript/Pyright/Gopls) для крупных монореп.

6. **Кросс-модельное состязательное ревью (Cross-Model Verification)** ✅ *(реализовано в v2.0)*
   - В `adversarial.yml` добавлена переменная `ADVERSARIAL_PROVIDER` (`claude` по умолчанию, `codex` с `OPENAI_API_KEY`, `gemini` с `GEMINI_API_KEY`) с единым промптом и единым детерминированным контрактом отчёта `adversarial-tests/result.json`.

7. **Расширение `mutation-check.mjs` до граничных мутаций и многопоточного прогона** ✅ *(реализовано в v2.0)*
   - Добавлены граничные и контрольные мутации (`if (!cond)` → `if (cond)`, `return 0` → `return 1`), параллельный пул worktree-воркеров (`MUTATION_WORKERS`) и автодетект нативных инструментов (`Stryker`, `mutmut`, `cargo-mutants`).

---

### P2 — Мульти-агентность, платформы и наблюдаемость (DX & Observability)

8. **Адаптеры под разные агентские среды (Multi-Harness Portability)** ✅ *(реализовано в v2.0)*
   - Модуль `lib/harnesses.mjs` и команда `agentic-sdlc export-agents --target codex,gemini,cursor|all` (и ключ `--harnesses` в `init`) генерируют нативные конфиги для OpenAI Codex, Gemini CLI / Antigravity и Cursor из единого источника ролей.

9. **Наблюдаемость и метрики SLO агентов** ✅ *(реализовано в v2.0)*
   - Модуль `lib/metrics.mjs` и команда `agentic-sdlc metrics [--since ...] [--json]` считают First-Pass Acceptance Rate, среднее число кругов `test-auditor`, долю авто-фиксов ревьюера, ретро-обновлений и покрытие provenance trailers; в `runtime/session-stats.py` добавлен `--json`.

10. **AI Provenance и аудит-трейл (Compliance)** ✅ *(реализовано в v2.0)*
    - В `sdlc-flow`, `test-author`, `implementer` и `lib/metrics.mjs` внедрены стандартные Git trailers (`Agent-Role:`, `Spec-Change:`, `Auditor-Verdict:`, `Model:`).

11. **Команда `agentic-sdlc doctor` и пресеты сложности (`lite` / `standard` / `strict`)** ✅ *(реализовано в v1.1)*
    - **`--preset lite`:** `AGENTS.md`, навыки, субагенты, `ci.yml`, `review.yml`, `guard.mjs`.
    - **`--preset standard` (по умолчанию):** полный OpenSpec + приёмочные гейты + `mutation.yml` (60%) + `review.yml` + `retro.yml`.
    - **`--preset strict`:** + `adversarial.yml`, строгий `MUTATION_MIN=75%` и обязательный `skills.lock.json`.
    - **`agentic-sdlc doctor`:** 13 проверок, включая SHA-256 целостность `skills.lock.json`, живой smoke-тест `guard.mjs`, поиск неразрешённых `{{…}}`, проверку лимитов `review.yml` и удалённых настроек GitHub (`--json` для CI).

12. **Расширение экосистемы стеков и E2E / UI-приёмки** *(стеки Go/Rust ✅ в v2.0; UI-гейт — v2.1+)*
    - *Сделано в v2.0:* добавлены пакеты навыков `packs/go` (`testing-go`) и `packs/rust` (`testing-rust`).
    - *Дальше (v2.1+):* пакет `packs/java` и опциональный браузерный гейт визуальной приёмки (Playwright / Chrome DevTools MCP) для фронтенд-проектов.

---

## 3. Статус фаз развития

| Фаза | Фокус | Ключевые задачи | Статус |
|---|---|---|---|
| **v1.0** ✅ | Open-Source база | Очистка хардкода, мульти-трекер (`github`/`linear`/`jira`/`custom`/`none`), `ubuntu-latest`, автодетект Node/Bun/Python/Go/Rust | Реализовано |
| **v1.1** ✅ | Надёжность и DX | `agentic-sdlc doctor`, пресеты (`lite`/`standard`/`strict`), `.agentic-sdlc.json`, лимиты стоимости (`--max-cost-usd`) и circuit breaker в `review.yml` | Реализовано |
| **v1.2** ✅ | Безопасность и единый конфиг | `skills.lock.json` с SHA-пиннингом и SHA-256 проверкой, `--frozen-skills`, `skills-upgrade`, расширенная схема `.agentic-sdlc.json` | Реализовано |
| **v1.3 / v2.0** ✅ | Durability, мульти-харнесс и SLO | `agentic-sdlc state`, параллельный `mutation-check.mjs` + граничные мутации, `packs/go` и `packs/rust`, `export-agents` (Codex/Gemini/Cursor), кросс-модельный `adversarial.yml`, `agentic-sdlc metrics` и Git provenance trailers | Реализовано |
| **v2.1+** | Следующий горизонт | LSP/AST-карта радиуса поражения для монореп, браузерный Playwright/MCP гейт для UI-сценариев, пакет `packs/java` | В бэклоге |
