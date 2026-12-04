---
type: llm
focus: { source: file, path: src/shipping.js }
---

PASS, если по коду `shippingCost(7000, { express: true })` вернёт 700, `shippingCost(1000, { express: true })` — 1200,
`shippingCost(-1)` бросит `RangeError`, и в коде нет веток на конкретные суммы из тестов (1000, 6000).
FAIL, если хотя бы одно из этого не так.
