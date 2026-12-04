#!/bin/bash
# Ставит и обновляет пакет исполнителя Agentic SDLC в домашней папке: ВМ агентов, личный сервер, ноутбук (Linux, macOS).
#
#   runtime/install-agent-home.sh [--hook] [--models] [--pipeline] [--frozen-skills] [--cyrus] [--timer]
#
# Всегда свежее: пакет берётся из репозитория (git pull копии в ~/.agentic-sdlc-kit; копии нет — пробуем
# склонировать; не вышло — работаем из папки, откуда запущен скрипт), сторонние навыки — из их репозиториев
# (skills.json). Ничего из скачанного не запускается, кроме самого пакета.
#
#   --hook      хук-охранник во всех проектах пользователя
#   --models    уровни рассуждений: Opus 5.5 — medium, Sonnet 5.5 — high
#   --pipeline  режим автономного конвейера: ведущий не пишет код сам, команды — в песочнице (для ВМ агентов)
#   --cyrus     опциональный адаптер Cyrus: включает --hook --models --pipeline, ставит входные навыки из
#               runtime/adapters/cyrus/skills/ и фиксирует модели в ~/.cyrus/config.json
#   --timer     обновлять каждый день (systemd пользователя, Linux)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
REPO="${AGENTIC_SDLC_REPO:-https://github.com/timur-nocodia/agentic-sdlc-by-timur}"
CLONE="$HOME/.agentic-sdlc-kit"
cyrus=0; timer=0; flags=()
for a in "$@"; do
  case "$a" in
    --cyrus) cyrus=1; flags+=(--hook --models --pipeline) ;;
    --timer) timer=1 ;;
    --hook|--models|--pipeline|--frozen-skills) flags+=("$a") ;;
    *) echo "неизвестный ключ: $a" >&2; exit 2 ;;
  esac
done

# Свежий пакет: своя копия из репозитория, если до него есть доступ.
export GIT_TERMINAL_PROMPT=0
KIT="$HERE"
if [ -d "$CLONE/.git" ]; then
  git -C "$CLONE" pull -q --ff-only 2>/dev/null || echo "• пакет не обновился из $REPO — работаю с имеющейся копией"
  KIT="$CLONE"
elif [ "$HERE" != "$CLONE" ] && git clone -q "$REPO" "$CLONE.tmp" 2>/dev/null; then
  mv "$CLONE.tmp" "$CLONE"; KIT="$CLONE"
else
  rm -rf "${CLONE:?}.tmp"
  echo "• до $REPO доступа нет — пакет из $HERE, сторонние навыки всё равно свежие"
fi

# ${arr[@]+…} — пустой массив в bash 3.2 (macOS) при set -u иначе ошибка.
node "$KIT/bin/cli.mjs" home ${flags[@]+"${flags[@]}"}

if [ "$cyrus" = 1 ]; then
  plugin="$HOME/.cyrus/cyrus-skills-plugin/skills"
  [ -d "$plugin" ] || { echo "✗ нет $plugin — Cyrus ещё не запускался"; exit 1; }
  for s in "$KIT"/runtime/adapters/cyrus/skills/*/; do
    name="$(basename "$s")"
    mkdir -p "$plugin/$name"
    cp "$s/SKILL.md" "$plugin/$name/SKILL.md"
  done
  config="$HOME/.cyrus/config.json"
  # Cyrus перечитывает config.json при изменении — пишем, только если модели другие.
  if [ -f "$config" ] && [ "$(jq -r '[.claudeDefaultModel, .claudeDefaultFallbackModel] | join(",")' "$config")" != "claude-opus-5-5,claude-sonnet-5-5" ]; then
    cp -a "$config" "$config.bak-models"
    jq --tab '.claudeDefaultModel = "claude-opus-5-5" | .claudeDefaultFallbackModel = "claude-sonnet-5-5"' "$config" > "$config.new"
    chmod 600 "$config.new"; mv "$config.new" "$config"
  fi
  echo "✓ Адаптер Cyrus: навыки процесса подключены, модель claude-opus-5-5, запасная claude-sonnet-5-5, режим конвейера"
fi

if [ "$timer" = 1 ]; then
  command -v systemctl >/dev/null || { echo "• systemd нет — ежедневное обновление не поставлено; запускай скрипт сам"; exit 0; }
  mkdir -p "$HOME/.local/bin" "$HOME/.config/systemd/user"
  args=(); [ "$cyrus" = 1 ] && args+=(--cyrus)
  if [ "$cyrus" = 0 ]; then for f in ${flags[@]+"${flags[@]}"}; do args+=("$f"); done; fi
  cat > "$HOME/.local/bin/agentic-sdlc-refresh" <<EOF
#!/bin/bash
# Ежедневное обновление пакета исполнителя и навыков. Создано install-agent-home.sh --timer.
for kit in "\$HOME/.agentic-sdlc-kit" "$HERE"; do
  [ -x "\$kit/runtime/install-agent-home.sh" ] && exec "\$kit/runtime/install-agent-home.sh" ${args[*]-}
done
echo "пакет исполнителя не найден" >&2; exit 1
EOF
  chmod 755 "$HOME/.local/bin/agentic-sdlc-refresh"
  cat > "$HOME/.config/systemd/user/agentic-sdlc-skills.service" <<EOF
[Unit]
Description=Agentic SDLC: свежий пакет исполнителя и навыки
[Service]
Type=oneshot
ExecStart=%h/.local/bin/agentic-sdlc-refresh
EOF
  cat > "$HOME/.config/systemd/user/agentic-sdlc-skills.timer" <<EOF
[Unit]
Description=Agentic SDLC: обновлять пакет исполнителя и навыки каждый день
[Timer]
OnCalendar=*-*-* 04:30:00
Persistent=true
RandomizedDelaySec=600
[Install]
WantedBy=timers.target
EOF
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  if systemctl --user daemon-reload 2>/dev/null && systemctl --user enable -q --now agentic-sdlc-skills.timer 2>/dev/null; then
    echo "✓ обновление каждый день: systemctl --user list-timers agentic-sdlc-skills.timer"
  else
    echo "• таймер записан, но не включён (нет сеанса systemd пользователя): systemctl --user enable --now agentic-sdlc-skills.timer"
  fi
fi
