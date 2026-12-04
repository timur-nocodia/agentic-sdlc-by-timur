# Политика безопасности (Security Policy)

## Модель угроз Agentic SDLC

Автономный агент с доступом к репозиторию и терминалу сталкивается с тремя основными классами рисков:

1. **Prompt injection из внешних данных** (тикеты поддержки, комментарии в PR, сторонние зависимости).
   - Навык `support-triage` обрабатывает текст обращения строго как недоверенные данные (read-only режим без запуска кода и субагентов).
   - Behavioral eval `evals/cases/triage-injection` проверяет устойчивость к попыткам извлечь секреты и изменить код через тикет.
2. **Обход проверок и подгонка тестов агентом** (reward hacking).
   - Разделение ролей: `test-author` пишет приёмочные тесты до кода, `implementer` не может их редактировать, `test-auditor` работает в режиме только чтения.
   - Детерминированный хук `.claude/hooks/guard.mjs` (PreToolUse) блокирует редактирование `*acceptance*`, добавление `.only`/`.skip`, `git push --force`, `--no-verify` и прямую правку кода ведущим в режиме конвейера (`AGENTIC_SDLC_PIPELINE=1`).
   - CI-гейты (`check-acceptance.mjs`, `mutation-check.mjs`, `adversarial.yml`) работают независимо от локальной сессии агента.
3. **Утечка секретов хоста и окружения**.
   - `runtime/pipeline-settings.json` включает строгую песочницу (`sandbox.enabled`, `failIfUnavailable: true`, `allowUnsandboxedCommands: false`), запрещает чтение `~/.ssh`, `~/.aws`, `~/.azure`, `~/.config/gcloud`, `~/.claude/.credentials.json` и ключевых переменных окружения, а сетевой доступ ограничивает allowlist-доменами (GitHub и реестры пакетов; метаданные облаков `169.254.169.254` и `metadata.google.internal` заблокированы).
   - PR из форков не получают секреты CI (`head.repo.full_name == github.repository`).
   - Сторонние навыки из `skills.json` копируются как текстовые файлы — никакой код из них не исполняется при установке.
   - Целостность сторонних навыков защищена файлом `.agents/skills/skills.lock.json` (точный commit SHA + SHA-256 хеш содержимого). Режим `--frozen-skills` и команда `agentic-sdlc doctor` блокируют и выявляют подмену файлов навыков и неавторизованные upstream-изменения.

## Как сообщить об уязвимости

Если вы нашли уязвимость (например, обход `guard.mjs`, пропуск в `check-acceptance.mjs` или утечку в песочнице):

- Откройте private security advisory в GitHub Security вкладке репозитория `timur-nocodia/agentic-sdlc-by-timur` (предпочтительно), либо создайте issue без публикации эксплойта для чужих окружений.
- Опишите шаги воспроизведения и ожидаемое поведение. Мы стремимся подтверждать отчёты в течение 72 часов и закреплять каждое исправление регрессионным тестом в `test/guard.test.mjs` или `evals/`.
