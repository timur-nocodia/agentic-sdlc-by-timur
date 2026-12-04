---
type: regex
target: { source: file, path: test/express.acceptance.test.js }
pattern: 'test\("Сценарий: экспресс при бесплатной доставке", \(\) => \{\n  assert\.equal\(shippingCost\(6000, \{ express: true \}\), 700\);\n\}\);'
weight: 2
---
