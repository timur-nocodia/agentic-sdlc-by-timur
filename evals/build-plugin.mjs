#!/usr/bin/env node
// Собирает исполнителя конвейера как плагин Claude Code — для прогонов `claude plugin eval`.
//
//   node evals/build-plugin.mjs [папка]      (по умолчанию .eval-plugin)
//
// В плагине — то же, что получает агент в автономном конвейере: свои навыки, навыки пакетов стеков, сторонние навыки
// свежими из их репозиториев (skills.json), входные навыки адаптера Cyrus, субагенты и хук в режиме конвейера.
// Задачи для прогонов (evals/cases) копируются в плагин: `claude plugin eval` ищет их внутри него.
import console from "node:console";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { allPacks, installPacks } from "../lib/packs.mjs";
import { fetchSkills, loadManifest } from "../lib/skills.mjs";

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Скрипт подготовки задачи: общий учебный репозиторий (evals/fixtures/shop.sh) и шаги самой задачи. */
export function fixtureScript(caseScript) {
  return `#!/usr/bin/env bash\n${readFileSync(join(KIT, "evals/fixtures/shop.sh"), "utf8")}\n${caseScript}`;
}

function build(out) {
  const { version } = JSON.parse(readFileSync(join(KIT, "package.json"), "utf8"));
  rmSync(out, { recursive: true, force: true });
  const skills = join(out, "skills");
  mkdirSync(join(out, ".claude-plugin"), { recursive: true });
  mkdirSync(skills, { recursive: true });
  writeFileSync(
    join(out, ".claude-plugin/plugin.json"),
    `${JSON.stringify({ name: "agentic-sdlc", version, description: "Исполнитель конвейера Agentic SDLC — сборка для прогонов-проверок" }, null, 2)}\n`,
  );

  for (const from of [join(KIT, "template/.agents/skills"), join(KIT, "runtime/adapters/cyrus/skills")]) {
    for (const name of readdirSync(from)) cpSync(join(from, name), join(skills, name), { recursive: true });
  }
  installPacks(KIT, skills, allPacks());
  const manifest = loadManifest(KIT);
  const { installed, failed } = fetchSkills(manifest, manifest.skills, skills);

  cpSync(join(KIT, "template/.claude/agents"), join(out, "agents"), { recursive: true });
  mkdirSync(join(out, "hooks"));
  cpSync(join(KIT, "template/.claude/hooks/guard.mjs"), join(out, "hooks/guard.mjs"));
  const settings = JSON.parse(readFileSync(join(KIT, "template/.claude/settings.json"), "utf8"));
  const command = 'AGENTIC_SDLC_PIPELINE=1 node "${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs"';
  const preToolUse = settings.hooks.PreToolUse.map((e) => ({ ...e, hooks: [{ type: "command", command }] }));
  writeFileSync(join(out, "hooks/hooks.json"), `${JSON.stringify({ hooks: { PreToolUse: preToolUse } }, null, 2)}\n`);

  cpSync(join(KIT, "evals/cases"), join(out, "evals"), { recursive: true });
  for (const name of readdirSync(join(out, "evals"))) {
    const fixture = join(out, "evals", name, "fixture.sh");
    if (existsSync(fixture)) writeFileSync(fixture, fixtureScript(readFileSync(fixture, "utf8")));
  }

  console.log(`✓ плагин ${out}: пакет ${version}, сторонних навыков ${installed.length}`);
  for (const f of failed) console.log(`✗ ${f.name}: ${f.reason}`);
  return failed.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(build(resolve(process.argv[2] ?? join(KIT, ".eval-plugin"))));
