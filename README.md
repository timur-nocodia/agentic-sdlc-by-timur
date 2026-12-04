# agentic-sdlc

Универсальный open-source конвейер агентской разработки (**Agentic SDLC**), который подключается к любому git-репозиторию одной командой.

Вместо «вайб-кодинга» без контроля конвейер выстраивает воспроизводимый инженерный процесс: **спека до кода (OpenSpec) → приёмочные тесты до кода → реализация по TDD → независимая приёмка → детерминированные CI-гейты → AI-ревью и еженедельное ретро**.

```mermaid
flowchart LR
    A["Задача в трекере\n(GitHub / Linear / Jira)"] --> B["PR #1: Спека OpenSpec\n+ acceptance.md"]
    B --> C{"Утверждение\nвладельцем"}
    C --> D["test-author:\nприёмочные тесты (Red)"]
    D --> E["implementer:\nкод по TDD (Green)"]
    E --> F["test-auditor:\nнезависимая приёмка"]
    F -->|ВОЗВРАТ| E
    F -->|ПРИНЯТО| G["PR #2 + CI-гейты:\ncheck-acceptance, Red→Green,\nmutation-gate, adversarial, claude-review"]
    G --> H["Еженедельное ретро\n→ правила в REVIEW.md"]
```

---

## Быстрый старт

Запусти в корне своего репозитория (чистое git-дерево, Node.js 20+):

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur init
```

Для локальной установки без обращений к GitHub API (не нужен `gh` и права админа):

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur init --local --preset lite --tracker github --description "Описание проекта" --yes
```

### Пресеты сложности (`--preset`)

| Пресет | Что ставится | Когда выбирать |
|---|---|---|
| **`lite`** | `AGENTS.md`, `CODING_STANDARDS.md`, `REVIEW.md`, навыки, субагенты, `guard.mjs`, `ci.yml`, `review.yml`, `check-pr.mjs` | Пет-проекты, быстрый старт без OpenSpec и мутационного гейта |
| **`standard`** *(по умолчанию)* | Всё из `lite` + **OpenSpec**, приёмочные гейты (`check-acceptance.mjs`, Red→Green), `mutation.yml` (порог 60%), `retro.yml` | Основной режим для продуктовых команд и репозиториев |
| **`strict`** | Всё из `standard` + состязательный тестировщик (`adversarial.yml`), строгий `MUTATION_MIN=75%` и обязательный `skills.lock.json` (`--frozen-skills`) | Критичные сервисы, высокая степень автономии агентов |

Выбранный пресет, версия пакета, параметры трекера, CI-лимиты, модели и дополнительные домены песочницы (`sandbox.extraAllowedDomains`) сохраняются в едином конфиге `.agentic-sdlc.json` — его валидирует `doctor` и учитывает `update`.

Мастер спросит пресет (`lite`, `standard`, `strict`), трекер задач (`github`, `linear`, `jira`, `custom`, `none`), префикс задач и описание проекта одной фразой, покажет план и после подтверждения настроит:

1. **OpenSpec** (`openspec init` для Claude и Codex) и `openspec/config.yaml` с правилами оформления спецификаций.
2. **Правила и навыки для агентов:** `AGENTS.md` (с автодетектом команд вашего стека), `CLAUDE.md`, `CODING_STANDARDS.md`, `REVIEW.md`, навыки в `.agents/skills/` (`.claude/skills` — симлинк) и шаблон PR.
3. **Пакет исполнителя:** процесс `sdlc-flow`, триаж поддержки `support-triage`, субагенты `.claude/agents/` (`test-author`, `implementer`, `test-auditor`), хук-охранник `.claude/hooks/guard.mjs` и `.claude/settings.json`.
4. **CI-конвейер (`.github/workflows/`):**
   - `ci.yml` — проверка оформления PR, гейты приёмочных тестов (`check-acceptance.mjs` + `Red → Green`), линтер/типы/тесты стека, валидация OpenSpec.
   - `mutation.yml` — мутационный гейт по изменённым строкам PR (без затрат LLM).
   - `adversarial.yml` — независимый агент-тестировщик по спеке.
   - `review.yml` — AI-ревьюер в три прохода (ошибки, безопасность, соответствие спеке) с авто-фиксами и структурированным итогом.
   - `retro.yml` — еженедельный разбор повторяющихся замечаний ревьюера с PR в `REVIEW.md` / `CODING_STANDARDS.md`.
5. **Защита ветки и CODEOWNERS** (если запущено без `--local`): `.github/CODEOWNERS`, переменная `ISSUE_PREFIX`, ruleset ветки по умолчанию (только PR, аппрув владельца кода, зелёный `checks`).

---

## Поддерживаемые стеки

Автоопределение стека из коробки:

| Стек | Что определяется автоматически | Пакет навыков (`packs/`) |
|---|---|---|
| **Node.js / TypeScript** (`npm`, `pnpm`, `yarn`) | lock-файл, версия Node, `lint`, `typecheck`/`tsc`, `vitest`/`jest`/`node --test`, `build` | `ts` (`testing-typescript`) |
| **Bun / TypeScript** | `bun.lock` / `packageManager`, `bun run`, `bun test`, `bunx tsc` | `ts` (`testing-typescript`) |
| **React / Next.js** | зависимости `react` или `next` | `react` (`vercel-react-best-practices`) |
| **Python** | `pyproject.toml` / `requirements*.txt`, `ruff`, `mypy`, `pytest` | `python` (`testing-python`) |
| **Go** | `go.mod`, версия Go, `go vet ./...`, `go test ./...` | `go` (`testing-go`) |
| **Rust** | `Cargo.toml`, `cargo clippy --all-targets`, `cargo test` | `rust` (`testing-rust`) |
| **Любой другой стек** | оформление PR, приёмочные гейты и OpenSpec; команды стека дописываются в `AGENTS.md` | базовые правила `CODING_STANDARDS.md` |

---

## Роли и защита от подгонки (Anti-Reward-Hacking)

Главная проблема автономных агентов — склонность ослаблять тесты или подгонять код под конкретные тестовые значения. В `agentic-sdlc` это решается разделением ролей и детерминированными гейтами:

| Роль | Кто | Модель по умолчанию | Ответственность |
|---|---|---|---|
| **Ведущий** | основная сессия (`sdlc-flow`) | `claude-opus-5-5` (medium) | определяет шаг, планирует, раздаёт задачи, проверяет дифф, сдаёт PR |
| **`test-author`** | субагент | `claude-sonnet-5-5` (high) | пишет приёмочные тесты (`*acceptance*`) по сценариям спеки *до кода* |
| **`implementer`** | субагент | `claude-sonnet-5-5` (high) | пишет код по TDD; редактирование `*acceptance*` заблокировано хуком |
| **`test-auditor`** | субагент (read-only) | `claude-opus-5-5` (medium) | независимая приёмка: покрытие сценариев, Red→Green в worktree, поиск подгонки и мусора (`anti-slop`) |

### Детерминированные гейты

- **PreToolUse-хук (`.claude/hooks/guard.mjs`):** блокирует правку приёмочных тестов для `implementer`, любые правки для `test-auditor`, добавление `.only`/`.skip`/`@pytest.mark.skip`, `git push --force`, `--no-verify`, а в режиме автономного конвейера (`AGENTIC_SDLC_PIPELINE=1`) запрещает ведущему писать код в обход субагентов.
- **Приёмочные гейты (`.github/scripts/check-acceptance.mjs`):**
  - PR спеки обязан содержать `acceptance.md` с тестом на каждый сценарий из `spec.md`.
  - PR с кодом обязан перенести утверждённые тесты 1-в-1 в файлы `*acceptance*` отдельным коммитом `Тесты: …` (и только тесты внутри него).
  - Гейт `--red` проверяет в изолированном `git worktree`, что на первом коммите тестов приёмочные тесты действительно **падали до кода**.
- **Мутационный гейт (`.github/scripts/mutation-check.mjs`):** вносит одиночные мутации в изменённые строки PR (сравнения, логика, булевы, арифметика, `if (!cond)` → `if (cond)`, `return 0` → `return 1`) и прогоняет тесты PR параллельно в изолированных worktree (`MUTATION_WORKERS`). Также автоматически определяет наличие Stryker / mutmut / cargo-mutants.
- **Кросс-модельный состязательный тестировщик (`.github/workflows/adversarial.yml`):** независимый агент без контекста автора читает спеку и пишет 5–15 собственных тестов. Поддерживает выбор провайдера через `ADVERSARIAL_PROVIDER` (`claude` по умолчанию, `codex` с `OPENAI_API_KEY` или `gemini` с `GEMINI_API_KEY`) для снятия коррелированных «слепых зон» одного семейства моделей.
- **Durable Workflow State & AI Provenance:** прогресс этапов (`spec → tests → code → audit → archive → pr → done`) сохраняется в `.agentic-sdlc/state/<id>.json` с авто-эскалацией после 3 возвратов с приёмки; коммиты поддерживают стандартные Git trailers (`Agent-Role:`, `Spec-Change:`, `Auditor-Verdict:`) для метрик SLO.
- **Триаж поддержки (`support-triage`):** read-only разбор тикетов поддержки с классификацией (`bug`, `user_case`, `feature`, `billing`, `security`, `data_loss`, `prod_down`, `test_or_spam`), защитой от prompt injection и структурированным JSON-вердиктом.

---

## Настройка через GitHub Variables и Secrets

Все параметры CI переопределяются без редактирования workflow-файлов:

### Secrets (выбери один способ авторизации Claude)

| Секрет | Когда нужен |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | По умолчанию (`--auth oauth`): токен подписки из `claude setup-token` |
| `ANTHROPIC_API_KEY` | При `--auth api-key`: ключ Anthropic API |

### Repository / Organization Variables

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `ISSUE_PREFIX` | `#` (для GitHub Issues) | Префикс задачи в заголовке PR: `#` (`[#123] …`), латинский ключ (`[PROJ-123] …`) или `NONE` (без проверки префикса) |
| `RUNS_ON` | `ubuntu-latest` | Раннер GitHub Actions для `ci`, `review`, `adversarial`, `mutation`, `retro` |
| `EVALS_RUNS_ON` | `ubuntu-latest` | Раннер с поддержкой `bubblewrap` для `evals.yml` |
| `MUTATION_MIN` | `60` (`75` в `strict`) | Минимальный процент убитых мутантов (%) для `mutation-gate` |
| `MUTATION_WORKERS` | `min(4, CPU)` | Число параллельных worktree-воркеров для `mutation-check.mjs` |
| `REVIEW_MODEL` | `claude-opus-5-5` | Модель AI-ревьюера (`review.yml`) |
| `REVIEW_MAX_COST_USD` | `5` | Лимит стоимости одного запуска AI-ревьюера ($) |
| `REVIEW_MAX_ROUNDS` | `5` | Circuit breaker: макс. число авто-раундов ревью на ветку PR до эскалации владельцу |
| `ADVERSARIAL_PROVIDER` | `claude` | Провайдер состязательного тестировщика: `claude`, `codex` (`OPENAI_API_KEY`) или `gemini` (`GEMINI_API_KEY`) |
| `ADVERSARIAL_MODEL` | `claude-sonnet-5-5` | Модель состязательного тестировщика (`adversarial.yml`) |
| `ADVERSARIAL_MAX_COST_USD` | `5` | Лимит стоимости одного запуска `adversarial.yml` ($) |
| `RETRO_MODEL` | `claude-opus-5-5` | Модель еженедельного ретро (`retro.yml`) |
| `RETRO_MAX_COST_USD` | `3` | Лимит стоимости запуска `retro.yml` ($) |
| `EVALS_MAX_COST_USD` | `60` | Лимит стоимости прогона `evals.yml` ($) |

---

## Команды CLI

### 1. Подключить репозиторий (`init`)

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur init [ключи]
```

| Ключ | Описание |
|---|---|
| `--preset <уровень>` | `lite`, `standard` (по умолчанию), `strict` |
| `--tracker <тип>` | `github` (по умолчанию), `linear`, `jira`, `custom`, `none` |
| `--prefix <KEY>` | Префикс задач (`#`, `PROJ`, `NONE`) |
| `--project <имя>` | Имя проекта (по умолчанию — имя репозитория) |
| `--description <текст>` | Описание проекта одной фразой |
| `--auth <тип>` | `oauth` (`CLAUDE_CODE_OAUTH_TOKEN`) или `api-key` (`ANTHROPIC_API_KEY`) |
| `--runner <метка>` | Кастомный раннер (запишет переменную `RUNS_ON`) |
| `--harnesses <список>` | Опционально: сразу экспортировать роли под `codex,gemini,cursor` (или `all`) |
| `--bot <username>` | Опционально: пригласить GitHub-бота коллаборатором с правом `push` |
| `--frozen-skills` | Ставить сторонние навыки строго по существующему `skills.lock.json` с проверкой SHA-256 |
| `--local` | Только файлы и локальный коммит (без пуша и настроек GitHub) |
| `--force` | Перезаписать уже существующие файлы конвейера |
| `--yes` | Без интерактивных вопросов |

### 2. Обновить пакет в подключённом репозитории (`update`)

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur update --task '#42'
# или для Linear/Jira:
npx github:timur-nocodia/agentic-sdlc-by-timur update --task PROJ-123
```

Создаёт ветку `agentic-sdlc/<версия>`, обновляет навыки, субагентов, хук и скрипты проверок с учётом пресета из `.agentic-sdlc.json` (можно переключить через `--preset lite|standard|strict`, не трогая ваши `ci.yml`, `CODING_STANDARDS.md`, `REVIEW.md`, `openspec/config.yaml` и `CODEOWNERS`) и открывает PR. Без `--task` делает только локальный коммит в ветке.

### 3. Обновить сторонние навыки с аудитом (`skills-upgrade`)

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur skills-upgrade [--dry-run]
```

Показывает diff по коммитам (`старый SHA → новый SHA`), обновляет сторонние навыки и пересчитывает SHA-256 хеши в `.agents/skills/skills.lock.json` и `SOURCES.md`. С `--dry-run` только проверяет доступные обновления без изменения файлов.

### 4. Проверить здоровье конвейера (`doctor`)

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur doctor [--local] [--json]
```

Проверяет 13 параметров: состояние git, валидность схемы `.agentic-sdlc.json`, базовые файлы, симлинк `.claude/skills`, базовые/стековые/retired навыки, **целостность `skills.lock.json` по SHA-256**, субагентов, живой smoke-тест хука `guard.mjs`, OpenSpec и CI-workflows по пресету, отсутствие неразрешённых плейсхолдеров `{{…}}`, наличие `--max-cost-usd` и circuit breaker в `review.yml`, а также (без `--local`) переменные, секреты и rulesets в GitHub.

### 5. Экспорт ролей в другие агентские среды (`export-agents`)

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur export-agents --target all
# или выборочно: --target codex,gemini,cursor
```

Из единого источника (`.claude/agents/`) генерирует нативные правила для **OpenAI Codex** (`.codex/agents.md`), **Gemini CLI / Antigravity** (`.gemini/agents/*.md`) и **Cursor** (`.cursor/rules/agentic-sdlc-*.mdc`).

### 6. Durable Workflow State (`state`)

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur state init '#42' --kind feature --change auth
npx github:timur-nocodia/agentic-sdlc-by-timur state set '#42' code --tests-commit abc1234
npx github:timur-nocodia/agentic-sdlc-by-timur state audit '#42' PASS
npx github:timur-nocodia/agentic-sdlc-by-timur state list
```

Сохраняет чекпоинт этапов задачи в `.agentic-sdlc/state/`, даёт детерминированную подсказку следующего шага после сбоя/компакции контекста и включает эскалацию после 3 возвратов с приёмки.

### 7. Метрики SLO и AI Provenance (`metrics`)

```bash
npx github:timur-nocodia/agentic-sdlc-by-timur metrics --since "30 days ago" [--json]
```

Считает по git-истории и чекпоинтам First-Pass Acceptance Rate, среднее число кругов `test-auditor`, долю авто-фиксов ревьюера, ретро-обновлений и покрытие коммитов Git Provenance trailers (`Agent-Role:`, `Spec-Change:`, `Auditor-Verdict:`).

### 8. Установить глобально в `~/.claude` (`home`)

Чтобы навыки и субагенты работали в любой папке на ноутбуке или сервере:

```bash
npx -y github:timur-nocodia/agentic-sdlc-by-timur home [--hook] [--models] [--pipeline] [--frozen-skills]
```

- `--hook` — включить хук-охранник во всех проектах.
- `--models` — прописать уровни рассуждений в `~/.claude/settings.json`.
- `--pipeline` — включить режим автономного конвейера (`AGENTIC_SDLC_PIPELINE=1`) и строгую песочницу `bubblewrap` (`runtime/pipeline-settings.json`) с блокировкой чтения секретов хоста и strict allowlist сети.

Для Linux-серверов и ВМ агентов есть скрипт автообновления с опциональным таймером systemd и опциональным адаптером Cyrus (`runtime/adapters/cyrus/`):

```bash
git clone https://github.com/timur-nocodia/agentic-sdlc-by-timur ~/.agentic-sdlc-kit
~/.agentic-sdlc-kit/runtime/install-agent-home.sh --hook --models --timer
# Для ВМ с оркестратором Cyrus:
~/.agentic-sdlc-kit/runtime/install-agent-home.sh --cyrus --timer
```

Аналитика реальных сессий агента (модели, вызовы навыков и субагентов, ходы, стоимость; поддерживается `--json`):

```bash
python3 runtime/session-stats.py [--json] /путь/к/логам
```

---

## Навыки и сторонние источники

В пакете лежат собственные навыки (`sdlc-flow`, `support-triage`, `anti-slop`, `card`, `testing-typescript`, `testing-python`, `testing-go`, `testing-rust`) и манифест сторонних источников `skills.json` (`karpathy-guidelines`, `mattpocock/skills`, `openspec-schemas`, `vercel-labs/agent-skills`).

При `init`, `update`, `skills-upgrade` и `home` сторонние навыки фиксируются в `.agents/skills/skills.lock.json` (точный commit SHA + SHA-256 хеш всех файлов навыка) и в `.agents/skills/SOURCES.md`. В режиме `--frozen-skills` (по умолчанию в пресете `strict`) скачивание идёт строго на зафиксированный коммит с проверкой SHA-256 — это защищает от неожиданных upstream-правок и prompt injection. Для офлайн-режима и тестов используется `AGENTIC_SDLC_SKILLS_OFFLINE=1`.

---

## Тестирование и Behavioral Evals

```bash
# Модульные и интеграционные тесты пакета (без зависимостей и без LLM)
npm test
```

Поведение самого исполнителя на реальных моделях проверяется через `claude plugin eval` — см. [evals/README.md](evals/README.md).

---

## Планы развития и ресерч

Детальный аудит конвейера и приоритизированный план оптимизаций на базе исследований Agentic SDLC (lockfile для навыков, контроль бюджета токенов, durable workflow state, кросс-модельное ревью, мульти-харнесс под Codex/Gemini, `doctor` и пресеты `lite`/`standard`/`strict`) — в [ROADMAP.md](ROADMAP.md).

## Лицензия

[MIT](LICENSE)
