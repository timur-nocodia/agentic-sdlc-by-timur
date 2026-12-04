import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportHarnesses, loadAgentRoles, parseAgentFile } from "../lib/harnesses.mjs";

const AGENTS_DIR = new URL("../template/.claude/agents", import.meta.url).pathname;

test("parseAgentFile и loadAgentRoles корректно разбирают все роли пакета", () => {
  const parsed = parseAgentFile("---\nname: demo\nskills:\n  - a\n  - b\n---\nТело\n");
  assert.equal(parsed.meta.name, "demo");
  assert.deepEqual(parsed.meta.skills, ["a", "b"]);
  assert.equal(parsed.body, "Тело");

  const roles = loadAgentRoles(AGENTS_DIR);
  assert.deepEqual(roles.map((r) => r.name), ["implementer", "test-auditor", "test-author"]);
});

test("exportHarnesses генерирует конфиги под codex, gemini и cursor из единого источника", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  const files = exportHarnesses({ agentsDir: AGENTS_DIR, repoDir: dir, targets: ["all"] });
  assert.equal(files.length, 7); // 1 codex + 3 gemini + 3 cursor
  assert.ok(existsSync(join(dir, ".codex/agents.md")));
  assert.ok(existsSync(join(dir, ".gemini/agents/test-auditor.md")));
  assert.ok(existsSync(join(dir, ".cursor/rules/agentic-sdlc-implementer.mdc")));

  assert.match(readFileSync(join(dir, ".codex/agents.md"), "utf8"), /Роль: `test-author`/);
  assert.match(readFileSync(join(dir, ".gemini/agents/test-auditor.md"), "utf8"), /mode: read-only/);
  assert.match(readFileSync(join(dir, ".gemini/agents/implementer.md"), "utf8"), /mode: write/);
  assert.match(readFileSync(join(dir, ".cursor/rules/agentic-sdlc-implementer.mdc"), "utf8"), /alwaysApply: false/);

  assert.throws(() => exportHarnesses({ agentsDir: AGENTS_DIR, repoDir: dir, targets: ["unknown"] }), /Неизвестная среда/);
});
