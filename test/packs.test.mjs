import { test } from "node:test";
import process from "node:process";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectStack } from "../lib/detect.mjs";
import { installPacks, stackPacks, stackSkillsSection } from "../lib/packs.mjs";
import { loadManifest } from "../lib/skills.mjs";
import { applyUpdate, patchAgentsMd } from "../lib/update.mjs";

// Сторонние навыки в этих проверках не скачиваются.
process.env.AGENTIC_SDLC_SKILLS_OFFLINE = "1";

const KIT = new URL("..", import.meta.url).pathname;
const repo = (files) => {
  const dir = mkdtempSync(join(tmpdir(), "packs-"));
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  return dir;
};

test("пакеты по стеку: Node — ts; с react или next — ещё react; Python — python; Go — go; Rust — rust; неизвестный — ничего", () => {
  const names = (files) => stackPacks(detectStack(repo(files))).map((p) => p.name);
  assert.deepEqual(names({ "package.json": JSON.stringify({ devDependencies: { vitest: "4" } }) }), ["ts"]);
  assert.deepEqual(names({ "package.json": JSON.stringify({ dependencies: { next: "15", react: "19" } }) }), ["ts", "react"]);
  assert.deepEqual(names({ "pyproject.toml": "[project]\n" }), ["python"]);
  assert.deepEqual(names({ "go.mod": "module example.com/app\n" }), ["go"]);
  assert.deepEqual(names({ "Cargo.toml": '[package]\nname = "app"\n' }), ["rust"]);
  assert.deepEqual(names({ "README.md": "" }), []);
});

test("свои навыки пакетов ложатся в папку навыков; раздел AGENTS.md называет и свои, и сторонние из списка", () => {
  const dir = repo({ "package.json": JSON.stringify({ dependencies: { react: "19" } }) });
  const packs = stackPacks(detectStack(dir));
  const skills = installPacks(KIT, join(dir, ".agents/skills"), packs);
  assert.deepEqual(skills.map((s) => s.name), ["testing-typescript"]);
  assert.ok(existsSync(join(dir, ".agents/skills/testing-typescript/SKILL.md")));
  const section = stackSkillsSection(KIT, packs, loadManifest(KIT));
  assert.match(section, /^## Навыки стека\n/);
  assert.match(section, /\| `testing-typescript` \|/);
  assert.match(section, /\| `vercel-react-best-practices` \| React и Next\.js: правила производительности Vercel \|/);
  assert.match(stackSkillsSection(KIT, []), /пакета навыков нет/);
});

test("AGENTS.md: раздел «Навыки стека» перед «Навыки», после ролей; повтор и смена стека заменяют его", () => {
  const old = "# Правила\n\n## Навыки\n\n| Когда | Навык |\n|---|---|\n| Код | `tdd` |\n";
  const roles = "## Роли и модели\n\nтекст ролей\n";
  const ts = stackSkillsSection(KIT, stackPacks({ kind: "node", deps: [] }));
  const once = patchAgentsMd(old, roles, "0.5.0", ts);
  assert.ok(once.indexOf("## Роли и модели") < once.indexOf("## Навыки стека"));
  assert.ok(once.indexOf("## Навыки стека") < once.indexOf("## Навыки\n"));
  assert.equal(patchAgentsMd(once, roles, "0.5.0", ts), once);
  const py = patchAgentsMd(once, roles, "0.5.0", stackSkillsSection(KIT, stackPacks({ kind: "python" })));
  assert.match(py, /testing-python/);
  assert.doesNotMatch(py, /testing-typescript/);
  assert.equal(py.match(/## Навыки стека/g).length, 1);
});

test("update на проекте с Vitest ставит навык стека и раздел в AGENTS.md", () => {
  const dir = repo({ "AGENTS.md": "# Правила\n\n## Навыки\n\n| Когда | Навык |\n|---|---|\n", "package.json": JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { vitest: "4" } }) });
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  applyUpdate(join(KIT, "template"), dir, "0.5.0");
  assert.ok(existsSync(join(dir, ".agents/skills/testing-typescript/SKILL.md")));
  assert.match(readFileSync(join(dir, "AGENTS.md"), "utf8"), /## Навыки стека[\s\S]*testing-typescript/);
});
