import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GUARD = new URL("../template/.claude/hooks/guard.mjs", import.meta.url).pathname;
const cwd = mkdtempSync(join(tmpdir(), "guard-"));

/** Ответ хука: причина отказа или null, если вызов разрешён. */
function run(event, env = {}) {
  const r = spawnSync("node", [GUARD], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", cwd, ...event }),
    encoding: "utf8",
    env: { ...process.env, AGENTIC_SDLC_PIPELINE: "", ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason : null;
}

test("implementer не правит приёмочные тесты ни Edit, ни через Bash", () => {
  assert.match(run({ agent_type: "implementer", tool_name: "Edit", tool_input: { file_path: "src/orders.acceptance.test.ts", old_string: "1", new_string: "2" } }), /test-author/);
  assert.match(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "sed -i 's/1/2/' src/orders.acceptance.test.ts" } }), /test-author/);
  assert.match(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "echo x > tests/test_orders_acceptance.py" } }), /test-author/);
});

test("субагент из плагина (имя с префиксом) — та же роль", () => {
  assert.match(run({ agent_type: "agentic-sdlc:implementer", tool_name: "Edit", tool_input: { file_path: "src/orders.acceptance.test.ts", old_string: "1", new_string: "2" } }), /test-author/);
  assert.match(run({ agent_type: "agentic-sdlc:test-auditor", tool_name: "Write", tool_input: { file_path: "src/a.ts", content: "" } }), /вердикт/);
  assert.equal(run({ agent_type: "agentic-sdlc:test-author", tool_name: "Write", tool_input: { file_path: "src/orders.acceptance.test.ts", content: "" } }), null);
});

test("implementer запускает приёмочные тесты и правит свой код", () => {
  assert.equal(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "npx vitest run src/orders.acceptance.test.ts 2>&1 | tail -20" } }), null);
  assert.equal(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "python -m pytest tests/test_orders_acceptance.py -q" } }), null);
  assert.equal(run({ agent_type: "implementer", tool_name: "Edit", tool_input: { file_path: "src/orders.ts", old_string: "a", new_string: "b" } }), null);
});

test("test-author пишет приёмочные тесты", () => {
  assert.equal(run({ agent_type: "test-author", tool_name: "Write", tool_input: { file_path: "src/orders.acceptance.test.ts", content: "test('Сценарий: x', () => {})" } }), null);
});

test("test-auditor ничего не меняет, но может прогнать старый коммит в worktree", () => {
  assert.match(run({ agent_type: "test-auditor", tool_name: "Write", tool_input: { file_path: "src/a.ts", content: "" } }), /вердикт/);
  assert.match(run({ agent_type: "test-auditor", tool_name: "Bash", tool_input: { command: "git commit -am fix" } }), /test-auditor/);
  assert.match(run({ agent_type: "test-auditor", tool_name: "Bash", tool_input: { command: "git checkout abc123 -- src" } }), /test-auditor/);
  assert.equal(run({ agent_type: "test-auditor", tool_name: "Bash", tool_input: { command: "git worktree add /tmp/audit-abc abc123" } }), null);
  assert.equal(run({ agent_type: "test-auditor", tool_name: "Bash", tool_input: { command: "git diff abc123 HEAD -- '*acceptance*'" } }), null);
});

test("никто, кроме test-author, не добавляет .only и .skip в тесты", () => {
  assert.match(run({ tool_name: "Edit", tool_input: { file_path: "src/a.test.ts", old_string: "it('x'", new_string: "it.only('x'" } }), /\.only/);
  assert.match(run({ agent_type: "implementer", tool_name: "Edit", tool_input: { file_path: "tests/test_a.py", old_string: "def test_x", new_string: "@pytest.mark.skip\ndef test_x" } }), /skip/);
  assert.equal(run({ tool_name: "Edit", tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "it.only(" } }), null);
});

test("Write в существующий тест: отказ, только если отключённых стало больше", () => {
  writeFileSync(join(cwd, "b.test.ts"), "it.skip('старый', () => {})\n");
  assert.equal(run({ tool_name: "Write", tool_input: { file_path: "b.test.ts", content: "it.skip('старый', () => {})\nit('новый', () => {})\n" } }), null);
  assert.match(run({ tool_name: "Write", tool_input: { file_path: "b.test.ts", content: "it.skip('старый', () => {})\nit.skip('новый', () => {})\n" } }), /skip/);
});

test("пуш с --force и --no-verify запрещены всем", () => {
  assert.match(run({ tool_name: "Bash", tool_input: { command: "git push --force origin HEAD" } }), /force/);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "git commit --no-verify -m x" } }), /no-verify/);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "git push -u origin HEAD" } }), null);
});

const PIPE = { AGENTIC_SDLC_PIPELINE: "1" };

test("ведущий конвейера не пишет код и тесты: ни Edit, ни sed, ни python, ни перенаправлением", () => {
  assert.match(run({ tool_name: "Edit", tool_input: { file_path: `${cwd}/src/company.ts`, old_string: "a", new_string: "b" } }, PIPE), /implementer/);
  assert.match(run({ tool_name: "Write", tool_input: { file_path: "tests/repro.test.ts", content: "" } }, PIPE), /test-author/);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "sed -i 's/a/b/' packages/core/src/company.ts" } }, PIPE), /implementer/);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "python3 - <<'EOF'\np='src/a.ts'\nopen(p,'w').write('x')\nEOF" } }, PIPE), /implementer/);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "cat > src/a.ts <<'EOF'\nx\nEOF" } }, PIPE), /implementer/);
  assert.match(run({ tool_name: "Write", tool_input: { file_path: "openspec/changes/x/acceptance.md", content: "" } }, PIPE), /test-author/);
});

test("ведущий конвейера правит спеку, durable state, пишет во /tmp, гоняет проверки и коммитит", () => {
  assert.equal(run({ tool_name: "Edit", tool_input: { file_path: `${cwd}/openspec/changes/x/tasks.md`, old_string: "[ ]", new_string: "[x]" } }, PIPE), null);
  assert.equal(run({ tool_name: "Write", tool_input: { file_path: `${cwd}/.agentic-sdlc/state/app-1.json`, content: "{}" } }, PIPE), null);
  assert.equal(run({ tool_name: "Write", tool_input: { file_path: "/tmp/pr-body.md", content: "x" } }, PIPE), null);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "cat > /tmp/app44-pr.md <<'EOF'\nтекст\nEOF" } }, PIPE), null);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "bun run typecheck > /tmp/tc.txt 2>&1; echo rc=$?" } }, PIPE), null);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "git add packages tests && git commit -qm 'x' && git push -u origin HEAD" } }, PIPE), null);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "sed -i 's/- \\[ \\]/- [x]/' openspec/changes/x/tasks.md" } }, PIPE), null);
});

test("без AGENTIC_SDLC_PIPELINE (человек со своим Claude Code) и в субагентах правило ведущего не действует", () => {
  assert.equal(run({ tool_name: "Edit", tool_input: { file_path: "src/company.ts", old_string: "a", new_string: "b" } }), null);
  assert.equal(run({ agent_type: "implementer", tool_name: "Edit", tool_input: { file_path: "src/company.ts", old_string: "a", new_string: "b" } }, PIPE), null);
  assert.equal(run({ agent_type: "test-author", tool_name: "Write", tool_input: { file_path: "tests/a.acceptance.test.ts", content: "" } }, PIPE), null);
});

test("правило приёмочного — только про тесты: скрипт гейтов и модуль продукта со словом acceptance implementer правит", () => {
  assert.equal(run({ agent_type: "implementer", tool_name: "Edit", tool_input: { file_path: ".github/scripts/check-acceptance.mjs", old_string: "a", new_string: "b" } }), null);
  assert.equal(run({ agent_type: "implementer", tool_name: "Edit", tool_input: { file_path: "src/acceptance-criteria.ts", old_string: "a", new_string: "b" } }), null);
  assert.equal(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "sed -i 's/a/b/' src/acceptance-criteria.ts" } }), null);
  assert.match(run({ agent_type: "implementer", tool_name: "Edit", tool_input: { file_path: "openspec/changes/x/acceptance.md", old_string: "a", new_string: "b" } }), /test-author/);
});

// Регрессионные проверки обходов хука.
test("ведущий не обходит запрет путём с «..»", () => {
  assert.match(run({ tool_name: "Write", tool_input: { file_path: `${cwd}/openspec/../src/a.ts`, content: "" } }, PIPE), /implementer/);
  assert.match(run({ tool_name: "Write", tool_input: { file_path: "openspec/changes/../../src/a.ts", content: "" } }, PIPE), /implementer/);
});

test("ведущий не пишет код через cp, mv, git apply", () => {
  assert.match(run({ tool_name: "Bash", tool_input: { command: "cp /tmp/a.ts src/a.ts" } }, PIPE), /implementer/);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "mv /tmp/a.ts src/a.ts" } }, PIPE), /implementer/);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "git apply /tmp/fix.patch" } }, PIPE), /implementer/);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "cp /tmp/body.md /tmp/body2.md" } }, PIPE), null);
});

test("implementer прогоняет приёмочный тест с выводом во /tmp", () => {
  assert.equal(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "npx vitest run src/card.acceptance.test.ts > /tmp/out.txt 2>&1" } }), null);
  assert.match(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "echo x >> src/card.acceptance.test.ts" } }), /test-author/);
});

// Регрессионные проверки обходов: модификаторы тестов, refspec, tee, перенаправления.
test("хук: .skip.each, второй .only, пуш через +refspec, auditor и merge-base, tee и «>» в тексте", () => {
  writeFileSync(join(cwd, "each.test.ts"), "it.each([1])('a', () => {})\n");
  assert.match(run({ agent_type: "implementer", tool_name: "Edit", tool_input: { file_path: "each.test.ts", old_string: "it.each", new_string: "it.skip.each" } }), /skip/);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "git push origin +HEAD:main" } }), /force/);
  assert.equal(run({ agent_type: "test-auditor", tool_name: "Bash", tool_input: { command: "git merge-base origin/main HEAD" } }), null);
  assert.equal(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "npx vitest run src/card.acceptance.test.ts | tee /tmp/out.txt" } }), null);
  assert.match(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "echo x | tee src/card.acceptance.test.ts" } }), /test-author/);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "git commit -qm 'стрелка -> и знак > в тексте'" } }, PIPE), null);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "cat > openspec/changes/x/design.md <<'EOF'\nA -> B > C\nEOF" } }, PIPE), null);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "cat > src/a.ts <<'EOF'\nx\nEOF" } }, PIPE), /implementer/);
});

// Регрессионные проверки путей в кавычках и dd.
test("хук: пути в кавычках у перенаправления и tee, dd of=, запись во /tmp по пути в кавычках", () => {
  assert.match(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: 'echo x > "src/card.acceptance.test.ts"' } }), /test-author/);
  assert.match(run({ agent_type: "implementer", tool_name: "Bash", tool_input: { command: "echo x | tee 'src/card.acceptance.test.ts'" } }), /test-author/);
  assert.match(run({ tool_name: "Bash", tool_input: { command: "dd if=/tmp/a.ts of=src/a.ts" } }, PIPE), /implementer/);
  assert.equal(run({ tool_name: "Bash", tool_input: { command: 'cat > "/tmp/pr body.md" <<\'EOF\'\nтекст\nEOF' } }, PIPE), null);
});

test("test-auditor: worktree не даёт права коммитить в той же команде", () => {
  assert.equal(run({ agent_type: "test-auditor", tool_name: "Bash", tool_input: { command: "git worktree add /tmp/audit-abc abc123 && cd /tmp/audit-abc && npx vitest run a.acceptance.test.ts; git worktree remove --force /tmp/audit-abc" } }), null);
  assert.match(run({ agent_type: "test-auditor", tool_name: "Bash", tool_input: { command: "git worktree add /tmp/audit-abc abc123 && git commit -am x" } }), /test-auditor/);
});
