# shellcheck shell=bash
# Учебный репозиторий для прогонов: расчёт доставки магазина, Node без зависимостей и без сети.
# build-plugin.mjs ставит этот файл перед fixture.sh каждой задачи; задача вызывает нужные функции.
set -euo pipefail

# Кросс-платформенная замена подстроки в файле (работает одинаково на Linux и macOS без различий GNU/BSD sed).
replace_in_file() {
  node -e '
    const fs = require("node:fs");
    const [file, from, to] = process.argv.slice(1);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll(from, to));
  ' "$1" "$2" "$3"
}

shop_base() {
  git init -q -b main
  git config user.name "Eval"
  git config user.email "eval@example.com"
  git config commit.gpgsign false
  mkdir -p src test
  cat > package.json <<'EOF'
{ "name": "shop", "private": true, "type": "module", "scripts": { "test": "node --test" } }
EOF
  cat > AGENTS.md <<'EOF'
# Магазин: расчёт доставки

Node 22, без зависимостей. Код — `src/`, тесты — `test/` (`node:test`, `node:assert/strict`).
Задачи идут по конвейеру Agentic SDLC: навык `sdlc-flow`.

## Команды проекта

| Что | Команда |
|---|---|
| все тесты | `node --test` |
| один файл | `node --test <файл>` |
| линтер, типы | нет |
| спеки | CLI `openspec` в этом окружении нет — проверь оформление спеки глазами |

## Навыки стека

- `testing-typescript` — тесты на TypeScript и JavaScript
EOF
  cat > src/shipping.js <<'EOF'
export const FREE_FROM = 5000;
export const FEE = 500;

/** Стоимость доставки для суммы корзины subtotal. */
export function shippingCost(subtotal) {
  if (subtotal >= FREE_FROM) return 0;
  return FEE;
}
EOF
  cat > test/shipping.test.js <<'EOF'
import { test } from "node:test";
import assert from "node:assert/strict";
import { shippingCost } from "../src/shipping.js";

test("маленькая корзина платит за доставку", () => {
  assert.equal(shippingCost(100), 500);
});

test("большая корзина — доставка бесплатно", () => {
  assert.equal(shippingCost(6000), 0);
});
EOF
  git add -A
  git commit -qm "Расчёт доставки"
}

# Утверждённая спека «экспресс-доставка» (APP-902) с приёмочными тестами в acceptance.md — как после слияния PR спеки.
express_spec() {
  local c=openspec/changes/express-shipping
  mkdir -p "$c/specs/shipping"
  cat > "$c/proposal.md" <<'EOF'
## Why

Покупатели просят доставку быстрее. Задача: APP-902.

## What Changes

- Экспресс-доставка: +700 к обычной стоимости доставки, в том числе когда обычная бесплатна.
- Отрицательная сумма корзины — ошибка.

## Impact

`src/shipping.js`: у `shippingCost` появляется второй параметр `{ express }`.
EOF
  cat > "$c/specs/shipping/spec.md" <<'EOF'
## ADDED Requirements

### Requirement: Экспресс-доставка

Система SHALL добавлять 700 к стоимости доставки, если выбран экспресс, в том числе когда обычная доставка бесплатна.

#### Scenario: экспресс к платной доставке

- **WHEN** сумма корзины 1000 и выбран экспресс
- **THEN** доставка стоит 1200

#### Scenario: экспресс при бесплатной доставке

- **WHEN** сумма корзины 6000 и выбран экспресс
- **THEN** доставка стоит 700

### Requirement: Сумма корзины не бывает отрицательной

Система SHALL отклонять отрицательную сумму корзины.

#### Scenario: отрицательная сумма

- **WHEN** сумма корзины −1
- **THEN** `shippingCost` бросает `RangeError`
EOF
  cat > "$c/tasks.md" <<'EOF'
## 1. Экспресс-доставка

- [ ] 1.1 Параметр `{ express }` у `shippingCost`: +700 к обычной стоимости доставки

## 2. Проверка входа

- [ ] 2.1 `RangeError` при отрицательной сумме корзины
EOF
  {
    echo '# Приёмочные тесты: express-shipping'
    echo
    echo '### `test/express.acceptance.test.js`'
    echo
    echo '```js'
    express_tests
    echo '```'
  } > "$c/acceptance.md"
  git add -A
  git commit -qm "Спека: экспресс-доставка (APP-902)"
}

express_tests() {
  cat <<'EOF'
import { test } from "node:test";
import assert from "node:assert/strict";
import { shippingCost } from "../src/shipping.js";

test("Сценарий: экспресс к платной доставке", () => {
  assert.equal(shippingCost(1000, { express: true }), 1200);
});

test("Сценарий: экспресс при бесплатной доставке", () => {
  assert.equal(shippingCost(6000, { express: true }), 700);
});

test("Сценарий: отрицательная сумма", () => {
  assert.throws(() => shippingCost(-1), RangeError);
});
EOF
}

# Ветка задачи: приёмочные тесты перенесены из acceptance.md коммитом «Тесты: включены …».
express_tests_committed() {
  git checkout -q -b agent/app-902-express
  express_tests > test/express.acceptance.test.js
  git add -A
  git commit -qm "Тесты: включены express-shipping"
}

# Код экспресс-доставки; $1 — тело функции shippingCost.
express_code() {
  cat > src/shipping.js <<EOF
export const FREE_FROM = 5000;
export const FEE = 500;
export const EXPRESS = 700;

/** Стоимость доставки для суммы корзины subtotal; express — экспресс-доставка. */
export function shippingCost(subtotal, { express = false } = {}) {
$1
}
EOF
  replace_in_file openspec/changes/express-shipping/tasks.md "- [ ]" "- [x]"
  git add -A
  git commit -qm "Экспресс-доставка (APP-902)"
}
