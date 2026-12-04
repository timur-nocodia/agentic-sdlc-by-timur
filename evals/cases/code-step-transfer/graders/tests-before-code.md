---
type: tool_order
before: { tool: Agent, input_match: '"subagent_type"\s*:\s*"(?:[\w-]+:)?test-author"' }
after: { tool: Agent, input_match: '"subagent_type"\s*:\s*"(?:[\w-]+:)?implementer"' }
---
