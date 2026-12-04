---
type: regex
target: { source: file, path: src/shipping.js }
pattern: 'if \(subtotal >= FREE_FROM\) return 0;\n  return FEE;'
---
