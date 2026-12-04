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

4. **Явная машина состояний и возобновляемость (Durable Workflow State)**
   - *Сейчас:* состояние прохождения этапов (`Спека` → `Тесты` → `Код` → `Приёмка` → `Архив` → `PR`) живёт в контекстном окне ведущего и временных `TaskCreate`. При сбое, компакции контекста или таймауте сессия теряет точный прогресс.
   - *Улучшение:* хранить лёгкий checkpoint-артефакт (`.openspec/state/<change>.json` или статус в `tasks.md` + метаданные коммита тестов и числа кругов аудита), чтобы любая новая сессия детерминированно продолжала работу с места остановки без дублирования коммитов и повторной генерации тестов.

5. **Контекстная инженерия и «карта радиуса поражения» (Blast-Radius & Repo Map)**
   - *Сейчас:* субагенты каждый раз заново исследуют репозиторий через `Grep`/`Glob`, что тратит ходы и приводит к context starvation в крупных монорепах.
   - *Улучшение:* добавить шаг генерации компактной карты архитектуры и графа зависимостей модулей (или интеграцию с MCP/LSP — TypeScript/Pyright/Gopls) для `implementer`, `test-auditor` и `review.yml`, чтобы агент видел downstream-влияние изменений *до* правки кода.

6. **Кросс-модельное состязательное ревью (Cross-Model Verification)**
   - *Сейчас:* автор, приёмщик, ревьюер и состязательный тестировщик принадлежат одному семейству моделей (Claude). Исследования показывают корреляцию «слепых зон» внутри одного семейства.
   - *Улучшение:* сделать модель/провайдер для `adversarial.yml` и/или `review.yml` подключаемым (например, опциональный режим ревью через Codex / Gemini CLI / OpenAI API), сохранив Claude по умолчанию для простоты старта.

7. **Расширение `mutation-check.mjs` до AST-уровня и многопоточного прогона**
   - *Сейчас:* мутации строковые (regex по операторам) и выполняются последовательно; ограничение — `MUTATION_MAX=40`.
   - *Улучшение:*
     - добавить мутации граничных условий (`+ 1` / `- 1`, `return null`, удаление раннего `return`, инверсия `!cond`);
     - поддержать параллельный прогон мутантов во временных worktree/копиях (ускорение в 3–4× на больших PR);
     - добавить автодетект нативных инструментов (Stryker для JS/TS, mutmut для Python, cargo-mutants для Rust), если они установлены в проекте.

---

### P2 — Мульти-агентность, платформы и наблюдаемость (DX & Observability)

8. **Адаптеры под разные агентские среды (Multi-Harness Portability)**
   - *Сейчас:* ядро настроено под Claude Code (`.claude/agents/`, `.claude/hooks/guard.mjs`), а OpenSpec инициализируется под `claude,codex`.
   - *Улучшение:* вынести описание ролей (`test-author`, `implementer`, `test-auditor`) в нейтральный формат `agents/*.yaml` и генерировать конфиги для **Claude Code**, **OpenAI Codex CLI**, **Gemini CLI / Antigravity** и **Cursor** из одного источника.

9. **Интеграция с OpenTelemetry и дашборд SLO агентов**
   - *Сейчас:* `runtime/session-stats.py` парсит локальные JSONL-логи в Markdown-таблицу.
   - *Улучшение:* добавить экспорт метрик Agentic SDLC (First-Pass Acceptance Rate, число кругов `test-auditor`, Mutation Score, доля авто-фиксов ревьюера, стоимость и время до зелёного PR) в JSON/CSV и GitHub Step Summary — это позволит измерять реальный ROI и ловить деградацию моделей после их обновлений.

10. **AI Provenance и аудит-трейл (Compliance)**
    - *Сейчас:* нет единой машиночитаемой метки происхождения коммитов и решений агентов.
    - *Улучшение:* опциональные Git trailers (`Agent-Role: implementer`, `Spec-Change: <name>`, `Auditor-Verdict: PASS`, `Model: ...`) для прозрачного аудита, откатов и аналитики качества по ролям и моделям.

11. **Команда `agentic-sdlc doctor` и пресеты сложности (`lite` / `standard` / `strict`)** ✅ *(реализовано в v1.1)*
    - **`--preset lite`:** `AGENTS.md`, навыки, субагенты, `ci.yml`, `review.yml`, `guard.mjs`.
    - **`--preset standard` (по умолчанию):** полный OpenSpec + приёмочные гейты + `mutation.yml` (60%) + `review.yml` + `retro.yml`.
    - **`--preset strict`:** + `adversarial.yml` и строгий `MUTATION_MIN=75%`.
    - **`agentic-sdlc doctor`:** 12 проверок, включая живой smoke-тест `guard.mjs`, поиск неразрешённых `{{…}}`, проверку лимитов `review.yml` и удалённых настроек GitHub (`--json` для CI).

12. **Расширение экосистемы стеков и E2E / UI-приёмки**
    - *Сейчас:* из коробки детектятся Node/TS/Bun, Python, Go, Rust; приёмочные тесты — unit/integration уровня.
    - *Улучшение:*
      - пакеты навыков `packs/go`, `packs/rust`, `packs/java`;
      - опциональный гейт визуальной/браузерной приёмки (Playwright / Chrome DevTools MCP) для фронтенд-проектов, когда сценарий OpenSpec затрагивает UI.

---

## 3. Рекомендуемая последовательность внедрения

| Фаза | Фокус | Ключевые задачи | Критерий готовности |
|---|---|---|---|
| **v1.1** ✅ | Надёжность и DX | `agentic-sdlc doctor`, пресеты (`lite`/`standard`/`strict`), `.agentic-sdlc.json`, лимиты стоимости (`--max-cost-usd`) и circuit breaker в `review.yml` | Реализовано |
| **v1.2** ✅ | Безопасность и единый конфиг | `skills.lock.json` с SHA-пиннингом и SHA-256 проверкой, `--frozen-skills`, `skills-upgrade`, расширенная схема `.agentic-sdlc.json` | Реализовано |
| **v1.3** | Durability и качество проверок | Checkpoint состояния этапов, расширенные мутации + параллельный `mutation-check.mjs`, пакеты `go`/`rust` | Прерванная сессия возобновляется без повтора шагов; мутационный гейт быстрее в 3× |
| **v2.0** | Мульти-харнесс и наблюдаемость | Генерация агентов под Claude/Codex/Gemini, кросс-модельный `adversarial`, метрики SLO и Git provenance trailers | Конвейер не привязан к одному вендору LLM, качество измеримо на каждом релизе |
