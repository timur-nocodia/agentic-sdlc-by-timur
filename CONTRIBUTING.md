# Как внести вклад (Contributing)

Мы рады PR, баг-репортам, новым пакетам под стеки (Go, Rust, Java, Swift и др.) и новым задачам для behavioral evals!

## Локальная разработка

Репозиторий не требует сторонних npm-зависимостей — достаточно Node.js 20+.

```bash
git clone https://github.com/timur-nocodia/agentic-sdlc-by-timur.git
cd agentic-sdlc-by-timur
npm test
```

Тесты работают одинаково на Linux и macOS.

## Структура репозитория

- `bin/cli.mjs` — CLI (`init`, `update`, `home`).
- `lib/` — определение стека (`detect.mjs`), пакеты навыков (`packs.mjs`), загрузка сторонних навыков (`skills.mjs`), шаблонизатор (`render.mjs`), обновление (`update.mjs`), установка в `~/.claude` (`home.mjs`).
- `template/` — файлы, которые устанавливаются в целевой репозиторий (`AGENTS.md.tmpl`, `REVIEW.md`, `CODING_STANDARDS.md`, `.agents/skills/`, `.claude/agents/`, `.claude/hooks/guard.mjs`, `.github/workflows/`, `.github/scripts/`).
- `packs/` — пакеты навыков под конкретные стеки (`ts`, `python` и т.д.).
- `runtime/` — скрипты для серверов/ВМ агентов, песочница (`pipeline-settings.json`), аналитика сессий (`session-stats.py`) и опциональные адаптеры оркестраторов (`runtime/adapters/`).
- `evals/` — behavioral evals для проверки реального поведения агентов (`claude plugin eval`).
- `test/` — модульные и интеграционные тесты пакета без вызовов LLM.

## Как добавить пакет под новый стек

1. Добавь детект стека в `lib/detect.mjs` и тесты в `test/detect.test.mjs`.
2. Зарегистрируй пакет в `lib/packs.mjs`.
3. Добавь свои навыки в `packs/<стек>/skills/<навык>/SKILL.md` и/или сторонний источник в `skills.json` (с полем `"pack": "<стек>"`).
4. Проверь, что все шаблоны не содержат необработанных `{{ПЕРЕМЕННЫХ}}` и `npm test` зелёный.

## Как добавить behavioral eval

Главное правило: **если агент ошибся на живой задаче, ошибка должна стать кейсом в `evals/cases/`**.

1. Создай папку `evals/cases/<имя>/` с `case.yaml`, `fixture.sh`, `prompt.md` и `graders/*.md`.
2. Используй `replace_in_file` вместо GNU-специфичного `sed -i`, чтобы фикстуры работали и на macOS, и на Linux.
3. Добавь самопроверку исходного состояния и regex-оценщиков в `test/evals.test.mjs`.

## Требования к PR

- Запусти `npm test` — все тесты должны проходить.
- Скрипты внутри `template/` должны явно импортировать `process` и `console` из `node:process` / `node:console` (чтобы проходить строгий линтер в проектах пользователей).
- Не добавляй хардкод конкретных компаний, закрытых раннеров, приватных ботов или внутренних доменов.
