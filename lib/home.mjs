// agentic-sdlc home: пакет исполнителя в домашнюю папку — Claude Code заряжен в любой папке, а не только в
// подключённом репозитории. Свои навыки — из пакета, сторонние — из их репозиториев (skills.json / skills.lock.json).
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { allPacks, installPacks } from "./packs.mjs";
import { buildLockfile, fetchSkills, loadManifest, readLockfile, sourcesMd, writeLockfile } from "./skills.mjs";

/**
 * Ставит навыки и субагентов в <home>/.claude.
 * - hook: хук-охранник во всех проектах пользователя;
 * - models: уровни рассуждений по моделям;
 * - pipeline: режим конвейера (ведущий не пишет код сам, команды — в песочнице без доступа к секретам хоста; для ВМ/серверов агентов);
 * - frozen: ставить сторонние навыки строго по skills.lock.json с проверкой SHA-256.
 * Возвращает { own, installed, failed }.
 */
export function installHome({ kitDir, home, version, hook = false, models = false, pipeline = false, frozen = false, lockPath = null, fetch = fetchSkills }) {
  const claude = join(home, ".claude");
  const skillsDir = join(claude, "skills");
  // Ссылка на общую папку навыков могла «повиснуть» — existsSync её не видит, поэтому lstat без проверки цели.
  if (lstatSync(skillsDir, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(skillsDir);
  mkdirSync(skillsDir, { recursive: true });
  mkdirSync(join(claude, "agents"), { recursive: true });

  const own = [];
  const ownDir = join(kitDir, "template/.agents/skills");
  for (const name of readdirSync(ownDir)) {
    if (!existsSync(join(ownDir, name, "SKILL.md"))) continue;
    rmSync(join(skillsDir, name), { recursive: true, force: true });
    cpSync(join(ownDir, name), join(skillsDir, name), { recursive: true });
    own.push(name);
  }
  own.push(...installPacks(kitDir, skillsDir, allPacks()).map((s) => s.skill));

  const manifest = loadManifest(kitDir);
  for (const name of manifest.retired ?? []) rmSync(join(skillsDir, name), { recursive: true, force: true });
  const existingLock = readLockfile(lockPath ?? skillsDir);
  const { installed, failed } = fetch(manifest, manifest.skills, skillsDir, { lock: existingLock, frozen });
  if (!frozen && installed.length > 0) {
    writeLockfile(skillsDir, buildLockfile({ installed, version, previous: existingLock }));
  }
  writeFileSync(join(skillsDir, "SOURCES.md"), sourcesMd({ own, installed, failed, version, frozen }));

  const agentsDir = join(kitDir, "template/.claude/agents");
  for (const f of readdirSync(agentsDir)) cpSync(join(agentsDir, f), join(claude, "agents", f));

  if (hook || models || pipeline) {
    const kit = JSON.parse(readFileSync(join(kitDir, "template/.claude/settings.json"), "utf8"));
    const path = join(claude, "settings.json");
    const settings = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    if (models) settings.modelSettings = { ...(settings.modelSettings ?? {}), ...kit.modelSettings };
    if (hook) {
      mkdirSync(join(claude, "hooks"), { recursive: true });
      cpSync(join(kitDir, "template/.claude/hooks/guard.mjs"), join(claude, "hooks/guard.mjs"));
      const others = (settings.hooks?.PreToolUse ?? []).filter((e) => !(e.hooks ?? []).some((h) => /guard\.mjs/.test(h.command ?? "")));
      const entry = { ...kit.hooks.PreToolUse[0], hooks: [{ type: "command", command: 'node "$HOME/.claude/hooks/guard.mjs"' }] };
      settings.hooks = { ...(settings.hooks ?? {}), PreToolUse: [...others, entry] };
    }
    if (pipeline) {
      settings.env = { ...(settings.env ?? {}), AGENTIC_SDLC_PIPELINE: "1" };
      // Режим конвейера (ВМ/сервер агентов): песочница целиком из пакета; запреты на чтение/правку секретов — к своим, без повторов.
      const vm = JSON.parse(readFileSync(join(kitDir, "runtime/pipeline-settings.json"), "utf8"));
      const deny = [...new Set([...(settings.permissions?.deny ?? []), ...vm.permissions.deny])];
      settings.permissions = { ...(settings.permissions ?? {}), deny };
      settings.sandbox = vm.sandbox;
    }
    writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
  }
  writeFileSync(join(claude, "agentic-sdlc-version"), `${version}\n`);
  return { own, installed, failed };
}
